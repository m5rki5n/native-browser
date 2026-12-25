"""The app store: Flathub's catalog as Flatpak keeps it on this device, and installing through Flatpak itself."""

import asyncio
import fcntl
import itertools
import json
import os
from pathlib import Path
import re
import shutil
import struct

import aiohttp

from apps import Apps
from updates import certificates

SET_SIZE = 0x5414
APP_ID = re.compile(r"[A-Za-z_][\w-]*(\.[\w-]+){2,}")
CATEGORIES = {"Game": ("Game",), "Media": ("AudioVideo", "Audio", "Video"), "Graphics": ("Graphics",), "Internet": ("Network",), "Office": ("Office",), "Learning": ("Education", "Science"),
              "Development": ("Development",), "Tools": ("Utility", "System")}
PAGE = 36


class StoreError(Exception):
    pass


class Store:
    def __init__(self, home, folder, environment, api="https://flathub.org/api/v2", system="/var/lib/flatpak"):
        self.home, self.folder, self.environment, self.api = Path(home), Path(folder), {**environment, "LC_ALL": "C.UTF-8", "TERM": "xterm"}, api
        self.roots = [Path(system), self.home / ".local/share/flatpak"]
        self.index, self.stamp, self.source = {}, None, None
        self.lock = asyncio.Lock()
        self.job = None
        self.lists = {}
        self.session = None
        self.count = itertools.count(1)

    # ----- the catalog

    def find(self):
        """The newest catalog on this device."""
        arch = {"arm64": "aarch64"}.get(os.uname().machine, os.uname().machine)
        found = []
        for root in self.roots:
            for name in ("appstream.xml.gz", "appstream.xml"):
                path = root / "appstream/flathub" / arch / "active" / name
                if path.is_file():
                    found.append(path)
                    break
        return max(found, key=lambda path: path.stat().st_mtime, default=None)

    def program(self):
        path = shutil.which("flatpak", path="/usr/bin:/bin:/usr/local/bin")
        if not path:
            raise StoreError("This system has no Flatpak")
        return path

    async def flatpak(self, *arguments, limit=120):
        process = await asyncio.create_subprocess_exec(self.program(), *arguments, env=self.environment, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        try:
            output, problem = await asyncio.wait_for(process.communicate(), limit)
        except asyncio.TimeoutError:
            process.kill()
            raise StoreError("Flatpak did not answer") from None
        return process.returncode, output.decode(errors="replace"), problem.decode(errors="replace").strip()

    async def load(self):
        async with self.lock:
            source = self.find()
            # A week old is still fine to browse, and gets renewed on the side
            if source is None:
                await self.renew()
                source = self.find()
                if source is None:
                    raise StoreError("The list of apps could not be downloaded. Check the connection")
            stamp = f"{source.resolve()} {source.stat().st_mtime_ns}"
            if stamp == self.stamp:
                return
            known = self.folder / "stamp"
            if not (known.is_file() and known.read_text() == stamp and (self.folder / "index").is_file()):
                python = shutil.which("python3", path="/usr/bin:/bin:/usr/local/bin")
                if not python:
                    raise StoreError("This system has no Python to read the list with")
                process = await asyncio.create_subprocess_exec(python, "-I", str(Path(__file__).resolve().parent / "catalog.py"), str(source), str(self.folder), env=self.environment,
                                                               stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE)
                _, problem = await process.communicate()
                if process.returncode:
                    raise StoreError(f"The list of apps could not be read: {problem.decode(errors='replace').strip()[-120:]}")
                known.write_text(stamp)
            loop = asyncio.get_running_loop()
            self.index = {app["id"]: app for app in json.loads(await loop.run_in_executor(None, (self.folder / "index").read_text))}
            for app in self.index.values():
                app["search"] = f"{app['name']} {app['id'].split('.')[-1]} {app['words']} {app['summary']} {app['developer']}".lower()
            self.stamp, self.source, self.lists = stamp, source, {}

    async def renew(self):
        code, _, _ = await self.flatpak("update", "--appstream", "--system", "-y", "flathub", limit=300)
        if code or self.find() is None:
            await self.own_remote()
            await self.flatpak("update", "--appstream", "--user", "-y", "flathub", limit=300)

    async def own_remote(self):
        await self.flatpak("remote-add", "--user", "--if-not-exists", "flathub", "https://dl.flathub.org/repo/flathub.flatpakrepo")

    async def ranking(self, name):
        """The apps most people install, from Flathub. Without a connection, the newest releases."""
        if name not in self.lists:
            try:
                ids = []
                async with aiohttp.ClientSession(trust_env=True, timeout=aiohttp.ClientTimeout(total=8), cookie_jar=aiohttp.DummyCookieJar()) as session:
                    async with session.get(f"{self.api}/collection/{name}?page=1&per_page=150", ssl=certificates(), headers={"User-Agent": "native-browser"}) as answer:
                        if answer.status == 200:
                            ids = [str(hit.get("app_id", "")) for hit in (await answer.json()).get("hits", [])]
                self.lists[name] = [app_id for app_id in ids if app_id in self.index]
            except (aiohttp.ClientError, asyncio.TimeoutError, ValueError, AttributeError):
                return []
        return self.lists[name]

    def brief(self, app, installed):
        return {**{key: app[key] for key in ("id", "name", "summary", "developer")}, "installed": app["id"] in installed}

    async def browse(self, query="", category="", start=0):
        await self.load()
        installed = await self.installed()
        words = query.lower().split()
        if category == "Installed":
            found = [self.index.get(app_id, {"id": app_id, "name": name, "summary": "", "developer": "", "search": name.lower()}) for app_id, name in installed.items()]
            found.sort(key=lambda app: app["name"].lower())
        else:
            kinds = set(CATEGORIES.get(category, ()))
            found = [app for app in self.index.values() if not kinds or kinds & set(app["kinds"])]
        rank = {}
        for place, app_id in enumerate(await self.ranking("popular") if not words else self.lists.get("popular", [])):
            rank.setdefault(app_id, place)
        if words:
            found = [app for app in found if all(word in app["search"] for word in words)]
            whole = " ".join(words)

            def order(app):
                name = app["name"].lower()
                return (name != whole, not name.startswith(whole), whole not in name, rank.get(app["id"], 999), len(name))
            found.sort(key=order)
        elif category != "Installed":
            found.sort(key=lambda app: (rank.get(app["id"], 9999), -app["released"]))
        return {"apps": [self.brief(app, installed) for app in found[start:start + PAGE]], "more": len(found) > start + PAGE, "total": len(found), "categories": list(CATEGORIES)}

    async def detail(self, app_id):
        await self.load()
        app = self.index.get(app_id)
        if not app:
            raise StoreError("Flathub does not have this app for this device")

        def read():
            with open(self.folder / "details", "rb") as file:
                file.seek(app["at"])
                return json.loads(file.read(app["length"]))
        return {**self.brief(app, await self.installed()), **await asyncio.get_running_loop().run_in_executor(None, read)}

    async def icons(self, app_ids):
        await self.load()

        def read():
            found = {}
            for app_id in app_ids[:40]:
                found[app_id] = None
                if APP_ID.fullmatch(app_id):
                    for size in ("128x128", "64x64"):
                        if picture := Apps.picture(self.source.parent / "icons" / size / f"{app_id}.png"):
                            found[app_id] = picture
                            break
            return found
        return await asyncio.get_running_loop().run_in_executor(None, read)

    # ----- what is installed

    async def installed(self):
        code, output, _ = await self.flatpak("list", "--app", "--columns=application,name")
        found = {}
        for line in output.splitlines() if not code else ():
            app_id, _, name = line.partition("\t")
            if APP_ID.fullmatch(app_id.strip()):
                found[app_id.strip()] = name.strip() or app_id
        return found

    async def updates(self):
        found = {}
        for where in ("--system", "--user"):
            code, output, _ = await self.flatpak("remote-ls", where, "--updates", "--app", "--columns=application,name")
            for line in output.splitlines() if not code else ():
                app_id, _, name = line.partition("\t")
                if APP_ID.fullmatch(app_id.strip()):
                    found[app_id.strip()] = name.strip()
        return [{"id": app_id, "name": name} for app_id, name in found.items()]

    # ----- changes

    async def place_of(self, app_id):
        for where in ("--system", "--user"):
            if (await self.flatpak("info", where, "--show-ref", app_id))[0] == 0:
                return where
        return None

    def start(self, action, app_id=""):
        """One thing at a time, the way Flatpak itself wants it."""
        if action not in ("install", "remove", "update") or (action != "update" and not APP_ID.fullmatch(app_id)):
            raise StoreError("Unknown action")
        if self.job and not self.job["done"]:
            raise StoreError("Wait until the other app is done")
        if action == "install" and app_id not in self.index:
            raise StoreError("Flathub does not have this app for this device")
        self.job = {"action": action, "id": app_id, "percent": 0, "done": False, "error": "", "process": None, "unit": "", "cancelled": False}
        self.job["task"] = asyncio.get_running_loop().create_task(self.work(self.job))

    def progress(self):
        job = self.job
        return job and {key: job[key] for key in ("action", "id", "percent", "done", "error", "cancelled")}

    def cancel(self):
        if self.job and not self.job["done"]:
            self.job["cancelled"] = True
            if self.job["process"]:
                if self.job["unit"]:
                    self.job["stopping"] = asyncio.get_running_loop().create_task(self.stop(self.job["unit"]))
                else:
                    self.job["process"].terminate()

    async def stop(self, unit):
        process = await asyncio.create_subprocess_exec("systemctl", "--user", "stop", unit, env=self.environment, stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
        await process.wait()

    async def in_session(self):
        """The system lets people who sit in front of it install apps, but takes a plugin for a service. The user's own manager counts as them."""
        if self.session is None:
            self.session = False
            if shutil.which("systemd-run", path="/usr/bin:/bin"):
                process = await asyncio.create_subprocess_exec("systemd-run", "--user", "--quiet", "--wait", "--collect", "true", env=self.environment,
                                                               stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
                try:
                    self.session = await asyncio.wait_for(process.wait(), 10) == 0
                except asyncio.TimeoutError:
                    process.kill()
        return self.session

    async def work(self, job):
        try:
            app_id = job["id"]
            if job["action"] == "install":
                said = await self.change(job, "install", "--system", "--or-update", "-y", "flathub", app_id)
                # Without the right to change the whole system, it still works for this user alone
                if said and not job["cancelled"] and re.search(r"not allowed|authoriz|permission|polkit|remote .*not found|no remote", said, re.I):
                    job["percent"] = 0
                    await self.own_remote()
                    said = await self.change(job, "install", "--user", "--or-update", "-y", "flathub", app_id)
            elif job["action"] == "remove":
                where = await self.place_of(app_id)
                said = await self.change(job, "uninstall", where, "-y", app_id) if where else "It is not installed"
            else:
                said = await self.change(job, "update", "--system", "-y", *([app_id] if app_id else []))
                other = await self.change(job, "update", "--user", "-y", *([app_id] if app_id else [])) if not job["cancelled"] else ""
                if app_id and re.search("not installed", said):
                    said = other
            job["error"] = "" if job["cancelled"] else said
        except (StoreError, OSError) as error:
            job["error"] = str(error)
        except Exception as error:
            job["error"] = f"{type(error).__name__}: {error}"
        job["done"] = True

    async def change(self, job, *arguments):
        """Runs Flatpak on a terminal of its own, the only way it tells how far it is. Returns what went wrong, if anything."""
        if job["cancelled"]:
            return "Cancelled"
        command = [self.program(), *arguments]
        job["unit"] = ""
        if "--system" in arguments and await self.in_session():
            job["unit"] = f"native-browser-store-{os.getpid()}-{next(self.count)}.service"
            command = ["systemd-run", "--user", "--pty", "--quiet", "--wait", "--collect", f"--unit={job['unit']}", "--setenv=LC_ALL=C.UTF-8", "--setenv=TERM=xterm", *command]
        master, slave = os.openpty()
        fcntl.ioctl(slave, SET_SIZE, struct.pack("HHHH", 24, 100, 0, 0))
        try:
            job["process"] = process = await asyncio.create_subprocess_exec(*command, env=self.environment, stdin=slave, stdout=slave, stderr=slave)
        except OSError:
            os.close(master)
            raise
        finally:
            os.close(slave)
        loop, said = asyncio.get_running_loop(), b""
        os.set_blocking(master, False)
        over = asyncio.Event()
        step = [1, 1]

        def read():
            nonlocal said
            try:
                part = os.read(master, 65536)
            except BlockingIOError:
                return
            except OSError:
                part = b""
            if not part:
                loop.remove_reader(master)
                over.set()
                return
            said = (said + part)[-16384:]
            if steps := re.findall(rb"(?:Installing|Updating|Uninstalling) (\d+)/(\d+)", part):
                step[:] = map(int, steps[-1])
            if percents := re.findall(rb"(\d{1,3})\s*%", part):
                # Every part starts at zero again, so give each an equal share
                share = (step[0] - 1 + min(100, int(percents[-1])) / 100) / max(1, step[1])
                job["percent"] = max(job["percent"], round(share * 100))
        loop.add_reader(master, read)
        code = await process.wait()
        try:
            await asyncio.wait_for(over.wait(), 2)
        except asyncio.TimeoutError:
            loop.remove_reader(master)
        os.close(master)
        job["process"] = None
        lines = [line.strip() for line in re.split(r"[\r\n]+", re.sub(r"\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\x1b[78]", "\n", said.decode(errors="replace"))) if line.strip()]
        if code == 0 or (lines and "already installed" in lines[-1]):
            return ""
        return next((line for line in reversed(lines) if re.search("error|not |fail", line, re.I)), lines[-1] if lines else f"Flatpak ended with {code}")[:300]
