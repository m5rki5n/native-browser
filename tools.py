"""Local pages that run in a browser tab: a text editor and a terminal. Each has a secret address of its own."""

import asyncio
import codecs
import fcntl
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import signal
import struct
import tempfile
import time

import aiohttp
import aiohttp.web

# TIOCSWINSZ. Decky's own Python has no termios module
SET_SIZE = 0x5414
LARGEST = 4 * 1024 * 1024
ASSETS = {"xterm.js": "text/javascript", "xterm.css": "text/css", "addon-fit.js": "text/javascript"}
folder = Path(__file__).resolve().parent / "pages"


class ToolError(Exception):
    pass


class Text:
    """One text file. It is saved the way it was found: same encoding, same line ends, same permissions."""

    def __init__(self, path):
        self.path = Path(path)
        self.draft = None

    def load(self):
        info = self.path.stat()
        if info.st_size > LARGEST:
            raise ToolError("This file is too large to edit")
        data = self.path.read_bytes()
        self.changed = info.st_mtime_ns
        if data.startswith(codecs.BOM_UTF8):
            self.encoding = "utf-8-sig"
        elif data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
            self.encoding = "utf-16"
        elif b"\0" in data[:65536]:
            raise ToolError("This is not a text file")
        else:
            self.encoding = "utf-8"
        try:
            text = data.decode(self.encoding)
        except UnicodeDecodeError:
            self.encoding = "latin-1"
            text = data.decode(self.encoding)
        self.windows = text.count("\r\n") * 2 > text.count("\n")
        self.pure = not re.search(r"\r(?!\n)", text)
        return {"text": text.replace("\r\n", "\n"), "name": self.path.name, "encoding": self.encoding, "windows": self.windows, "draft": self.draft,
                "writable": os.access(self.path, os.W_OK)}

    def save(self, text, force=False):
        real = self.path.resolve()
        try:
            info = real.stat()
        except FileNotFoundError:
            info = None
        if not force and (info is None or info.st_mtime_ns != self.changed):
            return {"conflict": "Another program changed this file" if info else "This file was deleted"}
        plain = text.replace("\r\n", "\n")
        data = plain.replace("\n", "\r\n") if self.windows else plain
        note = ""
        try:
            data = data.encode(self.encoding)
        except UnicodeEncodeError:
            self.encoding, note = "utf-8", "Saved as UTF-8, because of new characters"
            data = data.encode(self.encoding)
        if info and not os.access(real, os.W_OK):
            raise ToolError("This file is read-only")
        # A new file takes the old one's place in one step, so a crash cannot leave half a file
        handle, temporary = tempfile.mkstemp(prefix=".", suffix=".saving", dir=real.parent)
        try:
            with os.fdopen(handle, "wb") as file:
                file.write(data)
                file.flush()
                os.fsync(file.fileno())
            try:
                os.chmod(temporary, info.st_mode & 0o7777 if info else 0o644)
            except OSError:
                pass
            os.replace(temporary, real)
        except BaseException:
            Path(temporary).unlink(missing_ok=True)
            raise
        self.changed = real.stat().st_mtime_ns
        self.draft = None
        return {"saved": True, "note": note}


class Terminal:
    """A shell that goes on when its page is reloaded, and ends some minutes after the page is gone."""

    def __init__(self, start, environment):
        self.start = start
        self.environment = environment
        self.process = None
        self.master = None
        self.recent = bytearray()
        self.socket = None
        self.ended = None
        self.left = time.monotonic()

    async def run(self):
        user = pwd.getpwuid(os.getuid())
        shell = user.pw_shell if os.access(user.pw_shell, os.X_OK) and "nologin" not in user.pw_shell else "/bin/bash"
        environment = {key: value for key, value in self.environment.items() if not key.startswith(("DECKY", "PYTHON", "_"))}
        environment.update(TERM="xterm-256color", COLORTERM="truecolor", HOME=user.pw_dir, USER=user.pw_name, LOGNAME=user.pw_name, SHELL=shell)
        runtime = f"/run/user/{os.getuid()}"
        if os.path.isdir(runtime):
            environment.setdefault("XDG_RUNTIME_DIR", runtime)
            if os.path.exists(f"{runtime}/bus"):
                environment.setdefault("DBUS_SESSION_BUS_ADDRESS", f"unix:path={runtime}/bus")
        environment.setdefault("LANG", "C.UTF-8")
        environment.setdefault("PATH", "/usr/local/bin:/usr/bin:/bin:/usr/sbin")
        self.master, slave = os.openpty()
        try:
            # setsid gives the shell this terminal, for Ctrl+C and job control
            self.process = await asyncio.create_subprocess_exec("setsid", "--ctty", "--wait", shell, "-l", stdin=slave, stdout=slave, stderr=slave,
                                                                cwd=self.start, env=environment)
        finally:
            os.close(slave)
        os.set_blocking(self.master, False)
        asyncio.get_running_loop().add_reader(self.master, self.readable)

    def readable(self):
        loop = asyncio.get_running_loop()
        try:
            data = os.read(self.master, 65536)
        except BlockingIOError:
            return
        except OSError:
            data = b""
        loop.remove_reader(self.master)
        loop.create_task(self.show(data))

    async def show(self, data):
        if data:
            self.recent += data
            del self.recent[:-200_000]
            await self.send(data)
            # Reads on only now, so a program that prints without end cannot fill the memory
            if self.master is not None:
                asyncio.get_running_loop().add_reader(self.master, self.readable)
            return
        self.ended = await self.process.wait()
        self.close_master()
        if self.socket:
            await self.socket.send_str(json.dumps({"ended": self.ended}))

    async def send(self, data):
        socket = self.socket
        if socket and not socket.closed:
            try:
                await asyncio.wait_for(socket.send_bytes(data), 30)
            except (ConnectionError, RuntimeError, asyncio.TimeoutError):
                self.socket = None

    def close_master(self):
        if self.master is not None:
            asyncio.get_running_loop().remove_reader(self.master)
            os.close(self.master)
            self.master = None

    async def serve(self, request):
        socket = aiohttp.web.WebSocketResponse(heartbeat=30, max_msg_size=1 << 22)
        await socket.prepare(request)
        if self.socket and not self.socket.closed:
            await self.socket.close()
        if self.process is None:
            await self.run()
        elif self.recent:
            await socket.send_bytes(bytes(self.recent))
        self.socket = socket
        if self.ended is not None:
            await socket.send_str(json.dumps({"ended": self.ended}))
        async for message in socket:
            if message.type == aiohttp.WSMsgType.BINARY and self.master is not None:
                await self.type(message.data)
            elif message.type == aiohttp.WSMsgType.TEXT and self.master is not None:
                size = json.loads(message.data)
                rows, columns = (max(2, min(500, int(size.get(key, 24)))) for key in ("rows", "columns"))
                fcntl.ioctl(self.master, SET_SIZE, struct.pack("HHHH", rows, columns, 0, 0))
        if self.socket is socket:
            self.socket = None
            self.left = time.monotonic()
        return socket

    async def type(self, data):
        while data and self.master is not None:
            try:
                data = data[os.write(self.master, data):]
            except BlockingIOError:
                await asyncio.sleep(0.02)
            except OSError:
                return

    def end(self):
        self.close_master()
        if self.process and self.process.returncode is None:
            try:
                self.process.send_signal(signal.SIGHUP)
                self.process.terminate()
            except ProcessLookupError:
                pass


class Tools:
    def __init__(self, files, environment):
        self.files = files
        self.environment = environment
        self.open = {}
        self.port = None

    def routes(self, router):
        router.add_get("/tool/{ticket}/", self.page)
        router.add_get("/tool/{ticket}/text", self.text)
        router.add_post("/tool/{ticket}/text", self.save)
        router.add_post("/tool/{ticket}/draft", self.draft)
        router.add_get("/tool/{ticket}/socket", self.socket)
        router.add_get("/tool/{ticket}/{asset}", self.asset)

    def address(self, tool):
        ticket = secrets.token_urlsafe(24)
        self.open[ticket] = tool
        return f"http://127.0.0.1:{self.port}/tool/{ticket}/"

    def edit(self, path):
        real = self.files.existing(path)
        if not real.is_file() or not self.files.allowed(real.resolve()):
            raise ToolError("This is not a text file")
        for ticket, tool in self.open.items():
            if isinstance(tool, Text) and tool.path == real:
                return f"http://127.0.0.1:{self.port}/tool/{ticket}/"
        tool = Text(real)
        tool.load()
        return self.address(tool)

    def terminal(self, path=""):
        start = str(self.files.folder(path)) if path else str(self.files.home)
        return self.address(Terminal(start, self.environment))

    def tool(self, request, kind=None):
        # Another website could reach this port, also under a name of its own. It cannot know the ticket, and may not pretend to be this page.
        here = f"127.0.0.1:{self.port}"
        if request.headers.get("Host") != here or request.headers.get("Origin", f"http://{here}") != f"http://{here}" or \
                (kind and request.headers.get("Sec-Fetch-Site", "none") not in ("none", "same-origin")):
            raise aiohttp.web.HTTPForbidden()
        tool = self.open.get(request.match_info["ticket"])
        if tool is None or (kind and not isinstance(tool, kind)):
            raise aiohttp.web.HTTPNotFound(text="This page is no longer open. Open it again from the file manager.")
        return tool

    async def page(self, request):
        tool = self.tool(request)
        name = "editor" if isinstance(tool, Text) else "terminal"
        nonce = secrets.token_urlsafe(16)
        return aiohttp.web.Response(text=(folder / f"{name}.html").read_text().replace("NONCE", nonce), content_type="text/html", headers={
            "Content-Security-Policy": f"default-src 'none'; script-src 'self' 'nonce-{nonce}'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://127.0.0.1:{self.port}; "
                                       "frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
            "Referrer-Policy": "no-referrer", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})

    async def asset(self, request):
        self.tool(request)
        name = request.match_info["asset"]
        if name not in ASSETS:
            raise aiohttp.web.HTTPNotFound()
        return aiohttp.web.FileResponse(folder / name, headers={"Content-Type": ASSETS[name], "X-Content-Type-Options": "nosniff"})

    async def answer(self, action):
        try:
            return aiohttp.web.json_response(await asyncio.get_running_loop().run_in_executor(None, action))
        except ToolError as error:
            return aiohttp.web.json_response({"error": str(error)})
        except OSError as error:
            return aiohttp.web.json_response({"error": error.strerror or str(error)})

    async def text(self, request):
        return await self.answer(self.tool(request, Text).load)

    async def save(self, request):
        tool = self.tool(request, Text)
        body = await request.json()
        return await self.answer(lambda: tool.save(body["text"], bool(body.get("force"))))

    async def draft(self, request):
        tool = self.tool(request, Text)
        tool.draft = (await request.text()) or None
        return aiohttp.web.Response()

    async def socket(self, request):
        return await self.tool(request, Terminal).serve(request)

    async def tidy(self):
        while True:
            await asyncio.sleep(60)
            for ticket, tool in list(self.open.items()):
                if isinstance(tool, Terminal) and not tool.socket and time.monotonic() - tool.left > 600:
                    tool.end()
                    del self.open[ticket]

    def end(self):
        for tool in self.open.values():
            if isinstance(tool, Terminal):
                tool.end()
