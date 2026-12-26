"""Settings storage, and the link between the plugin's interface and its page helper."""

import asyncio
import hmac
import json
import os
import re
from pathlib import Path
import secrets
import subprocess
import sys
import time

import aiohttp
import aiohttp.web
import decky_plugin

sys.path.insert(0, decky_plugin.DECKY_PLUGIN_DIR)
from apps import AppError, Apps  # noqa: E402
from files import FileError, Files  # noqa: E402
from mouse import Mouse  # noqa: E402
from storage import Storage  # noqa: E402
from tools import ToolError, Tools  # noqa: E402
from store import Store, StoreError  # noqa: E402
from suggestions import Suggestions  # noqa: E402
from updates import Updates  # noqa: E402
from watch import Watch  # noqa: E402

# Decky only exposes its modules under their short names if it loaded them before this plugin.
try:
    from settings import SettingsManager
except ImportError:
    from decky_loader.settings import SettingsManager

plugin_directory = Path(decky_plugin.DECKY_PLUGIN_DIR)
runtime_directory = Path(getattr(decky_plugin, "DECKY_PLUGIN_RUNTIME_DIR", None) or os.environ["DECKY_PLUGIN_RUNTIME_DIR"])
settings_directory = os.environ["DECKY_PLUGIN_SETTINGS_DIR"]
managers = {name: SettingsManager(name=name, settings_directory=settings_directory)
            for name in ("settings", "favorites", "history")}
logger = decky_plugin.logger


environments = []


def complete_environments():
    """Decky can start before the user's own services do, so what they need is added once they are there."""
    runtime = f"/run/user/{os.getuid()}"
    if not os.path.exists(f"{runtime}/bus"):
        return False
    for environment in environments:
        environment.update(XDG_RUNTIME_DIR=runtime, DBUS_SESSION_BUS_ADDRESS=f"unix:path={runtime}/bus")
    return True


async def wait_for_session():
    while not complete_environments():
        await asyncio.sleep(2)


def clean_environment():
    """Drop the library paths Decky's bundled Python leaks into host programs."""
    environment = {key: value for key, value in os.environ.items()
                   if key not in {"LD_LIBRARY_PATH", "LD_LIBRARY_PATH_ORIG", "LD_PRELOAD"}}
    environments.append(environment)
    complete_environments()
    return environment


files = Files(getattr(decky_plugin, "DECKY_USER_HOME", None) or Path.home(), clean_environment(), runtime_directory)
storage = Storage(files)

apps = Apps(files.home, clean_environment())
updates = Updates(plugin_directory)
tools = Tools(files, clean_environment())
suggestions = Suggestions()
store = Store(files.home, runtime_directory / "store", clean_environment())
environments.append(store.environment)


class Bridge:
    """Passes messages between one authenticated local connection and the helper process."""

    def __init__(self):
        self.key = secrets.token_urlsafe(32)
        self.port = None
        self.ready = asyncio.Event()
        self.clients = set()
        self.helper = None
        self.status = "starting"
        self.detail = ""
        self.tasks = []
        self.mouse = Mouse()
        # The helper takes memory, so it only runs from the first use of the browser until some time after the last
        self.wanted = asyncio.Event()
        self.watch = Watch(runtime_directory / "watch", clean_environment(), self.relieve)

    async def start(self):
        app = aiohttp.web.Application(client_max_size=1 << 25)
        tools.routes(app.router)
        app.router.add_get("/bridge", self.connect)
        app.router.add_get("/file/{token}/{name}", self.show_file)
        self.runner = aiohttp.web.AppRunner(app, access_log=None)
        await self.runner.setup()
        site = aiohttp.web.TCPSite(self.runner, "127.0.0.1", 0)
        await site.start()
        self.port = tools.port = self.runner.addresses[0][1]
        self.tasks.append(asyncio.create_task(tools.tidy()))
        self.ready.set()
        self.tasks.append(asyncio.create_task(self.run_helper()))
        self.watch.session = asyncio.create_task(wait_for_session())
        self.tasks += [self.watch.session, asyncio.create_task(self.watch.run())]

    async def stop(self):
        for task in self.tasks:
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)
        await self.end_helper()
        self.watch.end()
        tools.end()
        self.mouse.close()
        await self.runner.cleanup()

    async def show_file(self, request):
        path = files.shared.get(request.match_info["token"])
        if path is None or not path.is_file():
            raise aiohttp.web.HTTPNotFound()
        # A saved web page must not be able to do anything here
        headers = {"Content-Type": files.content_type(path), "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store"}
        if path.suffix.lower() in {".html", ".htm", ".svg"}:
            headers["Content-Security-Policy"] = "sandbox"
        return aiohttp.web.FileResponse(path, headers=headers)

    async def set_wanted(self, wanted):
        if wanted == self.wanted.is_set():
            return
        if wanted:
            self.wanted.set()
        else:
            self.wanted.clear()
            self.watch.set_shown(False)
            await self.end_helper()

    async def relieve(self):
        logger.info("Memory is gone, closing the page")
        if self.helper and self.helper.returncode is None:
            self.helper.stdin.write(b'{"t":"relieve"}\n')

    async def open_mouse(self, wanted):
        reason = ""
        if wanted:
            try:
                self.mouse.connect()
                # The compositor needs a moment to notice it
                await asyncio.sleep(0.3)
            except OSError as error:
                reason = error.strerror or str(error)
                logger.info("No virtual mouse: %s", reason)
        else:
            self.mouse.disconnect()
        if self.helper and self.helper.returncode is None:
            line = json.dumps({"t": "mouse-ready", "ok": wanted and not reason, "reason": reason})
            self.helper.stdin.write(line.encode() + b"\n")

    async def end_helper(self):
        helper, self.helper = self.helper, None
        if helper is None or helper.returncode is not None:
            return
        helper.stdin.close()
        try:
            await asyncio.wait_for(helper.wait(), 2)
        except asyncio.TimeoutError:
            helper.kill()

    async def set_status(self, status, detail=""):
        self.status, self.detail = status, detail
        await self.broadcast(json.dumps({"t": "status", "status": status, "detail": detail}))

    async def broadcast(self, line):
        for client in list(self.clients):
            try:
                await client.send_str(line)
            except (ConnectionError, RuntimeError):
                self.clients.discard(client)

    async def connect(self, request):
        # Websites can also reach local ports, so the random key is required.
        if not hmac.compare_digest(request.query.get("key", ""), self.key):
            raise aiohttp.web.HTTPForbidden()
        socket = aiohttp.web.WebSocketResponse(heartbeat=30)
        await socket.prepare(request)
        self.clients.add(socket)
        await socket.send_str(json.dumps({"t": "status", "status": self.status, "detail": self.detail}))
        try:
            async for message in socket:
                if message.type != aiohttp.WSMsgType.TEXT:
                    continue
                if message.data in ('{"t":"wake"}', '{"t":"sleep"}'):
                    await self.set_wanted(message.data == '{"t":"wake"}')
                    continue
                helper = self.helper
                if helper and helper.returncode is None and "\n" not in message.data:
                    try:
                        helper.stdin.write(message.data.encode() + b"\n")
                        await helper.stdin.drain()
                    except (ConnectionError, RuntimeError):
                        pass
        finally:
            self.clients.discard(socket)
        return socket

    async def find_runtime(self):
        process = await asyncio.create_subprocess_exec(
            "/bin/bash", str(plugin_directory / "runtime.sh"), str(runtime_directory),
            env=clean_environment(), stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        output, errors = await process.communicate()
        if process.returncode:
            raise RuntimeError(errors.decode(errors="replace").strip()[-300:] or "Could not prepare the runtime")
        return output.decode().strip()

    async def log_errors(self, stream):
        while line := await stream.readline():
            logger.info("helper: %s", line.decode(errors="replace").rstrip()[:500])

    async def run_helper(self):
        delay = 2
        while True:
            if not self.wanted.is_set():
                await self.set_status("asleep")
                await self.wanted.wait()
                delay = 2
            try:
                await self.set_status("preparing")
                runtime = await self.find_runtime()
                environment = {**clean_environment(), "ELECTRON_RUN_AS_NODE": "1", "BROWSER_DATA": str(runtime_directory)}
                files = ()
                if self.mouse.file is not None:
                    files = (self.mouse.file,)
                    environment["BROWSER_MOUSE_FD"] = str(self.mouse.file)
                self.helper = helper = await asyncio.create_subprocess_exec(
                    runtime, str(plugin_directory / "host" / "host.cjs"), env=environment, limit=16 * 1024 * 1024, pass_fds=files,
                    stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
                errors = asyncio.create_task(self.log_errors(helper.stderr))
                try:
                    while line := await helper.stdout.readline():
                        text = line.decode().rstrip()
                        if text.startswith('{"t":"mouse-open"'):
                            await self.open_mouse(json.loads(text)["open"])
                        elif text.startswith('{"t":"watch"'):
                            state = json.loads(text)
                            self.watch.standing = state["check"]
                            self.watch.set_shown(state["shown"])
                        elif '"t":"hello"' in text:
                            delay = 2
                            await self.set_status("running", text)
                        else:
                            await self.broadcast(text)
                finally:
                    errors.cancel()
                    self.mouse.disconnect()
                code = await helper.wait()
                if not self.wanted.is_set():
                    continue
                await self.set_status("stopped", f"The helper stopped ({code}). Restarting.")
            except asyncio.CancelledError:
                raise
            except Exception as error:
                logger.error("Helper: %s", error)
                await self.set_status("failed", str(error))
            await asyncio.sleep(delay)
            delay = min(delay * 2, 60)


bridge = None


class Plugin:
    async def _main(self):
        global bridge
        bridge = Bridge()
        await bridge.start()
        logger.info("Browser bridge ready")

    async def _unload(self):
        global bridge
        if bridge:
            await bridge.stop()
            bridge = None

    async def load(self, manager):
        managers[manager].read()
        return managers[manager].settings

    async def save_data(self, manager, data):
        managers[manager].settings = data
        managers[manager].commit()

    async def save_setting(self, key: str, value):
        managers["settings"].setSetting(key, value)

    async def note(self, text: str):
        logger.info("interface: %s", str(text)[:1000])
        if bridge:
            # Reports get shared, so no names of websites
            bridge.watch.notes.append(f"{time.strftime('%T')} {re.sub(r'[\w-]+([.][\w-]+)+', '…', str(text)[:100])}")

    async def files(self, action: str, arguments: dict):
        actions = {"list", "create", "rename", "place", "remove", "extract", "share", "progress", "cancel", "launch", "create_text", "compress"}
        if action not in actions:
            return {"error": "Unknown action"}
        try:
            # Copying and unpacking can take a while
            result = await asyncio.get_running_loop().run_in_executor(None, lambda: getattr(files, action)(**arguments))
            if action == "share":
                result = f"http://127.0.0.1:{bridge.port}{result}"
            return {"result": result}
        except FileError as error:
            return {"error": str(error)}
        except PermissionError:
            return {"error": "You do not have permission to do that"}
        except OSError as error:
            return {"error": error.strerror or str(error)}

    async def storage(self, action: str, arguments: dict):
        if action not in {"overview", "size", "inside", "remove", "programs", "installed"}:
            return {"error": "Unknown action"}
        try:
            return {"result": await asyncio.get_running_loop().run_in_executor(None, lambda: getattr(storage, action)(**arguments))}
        except FileError as error:
            return {"error": str(error)}
        except PermissionError:
            return {"error": "You do not have permission to do that"}
        except (OSError, subprocess.TimeoutExpired) as error:
            return {"error": getattr(error, "strerror", None) or str(error)}

    async def apps(self, action: str, arguments: dict):
        try:
            if action == "forward":
                await apps.forward(**arguments)
                return {"result": True}
            if action not in {"choices", "prepare", "all", "icons", "launch"}:
                return {"error": "Unknown action"}
            if arguments.get("is_file"):
                arguments = {**arguments, "target": str(files.existing(arguments["target"]))}
            return {"result": await asyncio.get_running_loop().run_in_executor(None, lambda: getattr(apps, action)(**arguments))}
        except (AppError, FileError) as error:
            return {"error": str(error)}
        except OSError as error:
            return {"error": error.strerror or str(error)}

    async def tool(self, kind: str, path: str = ""):
        try:
            if kind == "terminal":
                return {"result": tools.terminal(path)}
            return {"result": await asyncio.get_running_loop().run_in_executor(None, tools.edit, path)}
        except (ToolError, FileError) as error:
            return {"error": str(error)}
        except OSError as error:
            return {"error": error.strerror or str(error)}

    async def problem(self, save: bool = False):
        if not save:
            return {"froze": bridge.watch.froze}
        try:
            folder = files.home / "Downloads"
            folder.mkdir(exist_ok=True)
            return {"saved": await bridge.watch.report(folder / "Native-Browser-Report.txt", updates.version)}
        except OSError as error:
            return {"error": error.strerror or str(error)}

    async def app_state(self, name: str, running: bool):
        """For the record: an app this plugin started is on screen."""
        if bridge:
            await asyncio.get_running_loop().run_in_executor(None, bridge.watch.set_app, name, running)

    async def store(self, action: str, arguments: dict):
        try:
            if action in ("start", "cancel", "progress"):
                return {"result": getattr(store, action)(**arguments)}
            if action not in ("browse", "detail", "icons", "updates"):
                return {"error": "Unknown action"}
            return {"result": await getattr(store, action)(**arguments)}
        except StoreError as error:
            return {"error": str(error)}
        except OSError as error:
            return {"error": error.strerror or str(error)}

    async def suggest(self, query: str, engine: int):
        try:
            return {"result": await suggestions.find(query, engine)}
        except Exception as error:
            return {"error": type(error).__name__}

    async def updates(self):
        try:
            return {"result": await updates.check()}
        except Exception as error:
            logger.info("Update check: %s", error)
            return {"error": f"Could not check GitHub: {type(error).__name__}"}

    async def connection(self):
        while bridge is None:
            await asyncio.sleep(0.1)
        await bridge.ready.wait()
        return {"port": bridge.port, "key": bridge.key}
