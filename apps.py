"""Installed desktop apps: which of them open a link or file, and starting them without a shell ever seeing it."""

import asyncio
import base64
import configparser
import os
from pathlib import Path
import re
import secrets
import shlex
import shutil

# Runs the command stored under a random name. Steam only ever gets that name, never the link itself.
LAUNCHER = """#!/bin/bash
# Written by the Native Browser plugin for Steam. Starts one app with the link or file that was opened.
[[ "$1" =~ ^[0-9a-f]{32}$ ]] || exit 1
job="$(dirname "$(readlink -f "$0")")/jobs/$1"
mapfile -d '' -t command < "$job" || exit 1
env -0 > "$job.env"
[ ${#command[@]} -gt 0 ] && exec "${command[@]}"
"""
# Never handed to apps: these belong to the browser or could do more than open something
OWN_SCHEMES = {"http", "https", "file", "javascript", "data", "blob", "about", "chrome", "devtools", "view-source", "filesystem", "ws", "wss", "ftp", "steam", "steamlink"}
SCHEME = re.compile(r"^([a-zA-Z][a-zA-Z0-9+.-]{1,40}):")
EXTRA_TYPES = {".torrent": "application/x-bittorrent", ".mkv": "video/x-matroska", ".mp4": "video/mp4", ".avi": "video/x-msvideo", ".webm": "video/webm",
               ".mp3": "audio/mpeg", ".flac": "audio/flac", ".pdf": "application/pdf", ".epub": "application/epub+zip", ".txt": "text/plain",
               ".zip": "application/zip", ".7z": "application/x-7z-compressed", ".rar": "application/vnd.rar", ".png": "image/png", ".jpg": "image/jpeg"}


class AppError(Exception):
    pass


class Apps:
    def __init__(self, home, environment):
        self.home = Path(home)
        self.environment = environment
        self.folder = self.home / ".local/share/native-browser"
        extra = [path for path in environment.get("XDG_DATA_DIRS", "").split(":") if path.startswith("/")]
        self.data = [Path(path) for path in dict.fromkeys([
            str(self.home / ".local/share"), str(self.home / ".local/share/flatpak/exports/share"), *extra,
            "/var/lib/flatpak/exports/share", "/usr/local/share", "/usr/share"])]

    def installed(self):
        found = {}
        for base in self.data:
            folder = base / "applications"
            if not folder.is_dir():
                continue
            for path in sorted(folder.rglob("*.desktop")):
                name = "-".join(path.relative_to(folder).parts)
                # The first one wins, also when it only exists to hide a later one
                if name in found:
                    continue
                try:
                    config = configparser.RawConfigParser(strict=False, delimiters=("=",), comment_prefixes=("#",))
                    config.optionxform = str
                    config.read(path, encoding="utf-8")
                    entry = config["Desktop Entry"]
                    command = shlex.split(entry.get("Exec", ""))
                except (OSError, KeyError, ValueError, configparser.Error, UnicodeDecodeError):
                    continue
                yes = lambda key: entry.get(key, "").strip().lower() == "true"  # noqa: E731
                usable = (entry.get("Type") == "Application" and command and entry.get("Name") and not yes("Hidden") and not yes("Terminal")
                          and self.program(command[0]) and (not entry.get("TryExec") or self.program(entry["TryExec"])))
                found[name] = {"id": name, "name": entry.get("Name", ""), "command": command, "path": str(path), "folder": entry.get("Path", ""), "icon": entry.get("Icon", ""), "comment": entry.get("Comment", ""),
                               "kinds": {kind for kind in entry.get("Categories", "").split(";") if kind},
                               "types": {kind.strip().lower() for kind in entry.get("MimeType", "").split(";") if kind.strip()},
                               "listed": not yes("NoDisplay")} if usable else None
        return {name: app for name, app in found.items() if app}

    @staticmethod
    def program(name):
        return shutil.which(name, path="/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin")

    def defaults(self, kind):
        """The user's own choices first, then the system's."""
        places = [self.home / ".config", Path("/etc/xdg"), *(base / "applications" for base in self.data)]
        names = [place / name for place in places for name in ("kde-mimeapps.list", "mimeapps.list") if (place / name).is_file()]
        chosen = []
        for path in names:
            try:
                config = configparser.RawConfigParser(strict=False, delimiters=("=",))
                config.optionxform = str
                config.read(path, encoding="utf-8")
                for section in ("Default Applications", "Added Associations"):
                    if config.has_option(section, kind):
                        chosen += [name.strip() for name in config.get(section, kind).split(";") if name.strip()]
            except (configparser.Error, OSError, UnicodeDecodeError):
                pass
        return list(dict.fromkeys(chosen))

    def type_of(self, path):
        name = path.name.lower()
        best = None
        for base in self.data:
            try:
                for line in (base / "mime/globs2").read_text(errors="replace").splitlines():
                    parts = line.split(":")
                    if len(parts) >= 3 and parts[2].startswith("*.") and name.endswith(parts[2][1:].lower()):
                        rank = (int(parts[0]), len(parts[2]))
                        if best is None or rank > best[0]:
                            best = (rank, parts[1])
            except (OSError, ValueError):
                pass
        return best[1] if best else EXTRA_TYPES.get(path.suffix.lower(), "application/octet-stream")

    def kind(self, target, is_file):
        if is_file:
            return self.type_of(Path(target))
        match = SCHEME.match(target)
        if not match or match[1].lower() in OWN_SCHEMES or len(target) > 65536 or any(ord(char) < 32 or ord(char) == 127 for char in target):
            raise AppError("That link cannot be opened in an app")
        return f"x-scheme-handler/{match[1].lower()}"

    def choices(self, target, is_file=False):
        kind = self.kind(target, is_file)
        apps = self.installed()
        chosen = self.defaults(kind)
        rank = {name: place for place, name in enumerate(chosen)}
        able = [app for name, app in apps.items() if kind in app["types"] or name in rank]
        able.sort(key=lambda app: (rank.get(app["id"], len(rank)), app["name"].lower()))
        others = sorted((app for app in apps.values() if app["listed"] and app not in able), key=lambda app: app["name"].lower()) if is_file else []
        brief = lambda app: {"id": app["id"], "name": app["name"]}  # noqa: E731
        return {"kind": kind, "apps": [brief(app) for app in able], "others": [brief(app) for app in others]}

    def all(self):
        apps = [app for app in self.installed().values() if app["listed"]]
        # Settings pages of the desktop do nothing useful here
        return [{"id": app["id"], "name": app["name"], "comment": app["comment"], "path": app["path"]} for app in sorted(apps, key=lambda app: app["name"].lower())
                if not app["kinds"] & {"Screensaver", "X-KDE-settings-system"}]

    def launch(self, app_id):
        """What Steam needs to keep this app in the library."""
        app = self.installed().get(app_id)
        if not app:
            raise AppError("That app is not installed any more")
        command = [part for part in self.command(app, "", False) if not re.fullmatch(r"@@u?", part)]
        return {"name": app["name"], "exe": f'"{self.program(command[0]) or command[0]}"', "folder": f'"{app["folder"] or self.home}"', "options": shlex.join(command[1:]), "windows": False}

    def icon(self, app_id):
        """The app's picture as a data address, or nothing."""
        app = self.installed().get(app_id)
        name = app and app["icon"]
        if not name:
            return None
        if name.startswith("/"):
            places = [Path(name)]
        elif "/" in name or name.startswith("."):
            return None
        else:
            sizes = ("128x128", "256x256", "96x96", "scalable", "64x64", "72x72", "48x48", "512x512", "32x32")
            themes = [base / "icons/hicolor" / size / "apps" / f"{name}.{kind}" for base in self.data for size in sizes for kind in ("png", "svg")]
            places = [*themes, *(base / "pixmaps" / f"{name}{end}" for base in self.data for end in (".png", ".svg", "")),
                      *(base / "icons" / theme for base in self.data for theme in (f"breeze/apps/48/{name}.svg", f"breeze/apps/64/{name}.svg", f"Adwaita/scalable/apps/{name}.svg"))]
        for place in places:
            kind = {".png": "png", ".svg": "svg+xml"}.get(place.suffix.lower())
            try:
                if kind and place.is_file() and place.stat().st_size < 400_000:
                    return f"data:image/{kind};base64,{base64.b64encode(place.read_bytes()).decode()}"
            except OSError:
                pass
        return None

    def command(self, app, target, is_file):
        result, placed = [], False
        for part in app["command"]:
            if part in ("%u", "%U", "%f", "%F"):
                if target:
                    result.append(target)
                placed = True
            elif part == "%i":
                continue
            elif part == "%c":
                result.append(app["name"])
            elif part == "%k":
                result.append(app["path"])
            else:
                def fill(match):
                    nonlocal placed
                    if match[1] in "uUfF":
                        placed = True
                        return target
                    return "%" if match[1] == "%" else ""
                result.append(re.sub(r"%([a-zA-Z%])", fill, part))
        if not placed and target:
            result.append(target)
        return result

    def prepare(self, app_id, target="", is_file=False):
        """Everything Steam needs for a temporary shortcut. Without a target, the app just starts."""
        if target:
            self.kind(target, is_file)
        app = self.installed().get(app_id)
        if not app:
            raise AppError("That app is not installed any more")
        jobs = self.folder / "jobs"
        jobs.mkdir(parents=True, exist_ok=True)
        jobs.chmod(0o700)
        for old in sorted(jobs.iterdir(), key=lambda path: path.stat().st_mtime)[:-200]:
            old.unlink(missing_ok=True)
        launcher = self.folder / "open-app"
        if not launcher.is_file() or launcher.read_text() != LAUNCHER:
            launcher.write_text(LAUNCHER)
        launcher.chmod(0o755)
        job = secrets.token_hex(16)
        command = self.command(app, target, is_file)
        (jobs / job).write_bytes(b"\0".join(part.encode() for part in command) + b"\0")
        return {"job": job, "name": app["name"], "exe": f'"{launcher}"', "folder": f'"{app["folder"] or self.home}"'}

    async def forward(self, job, running):
        """Gives the link to an app that is already open, by starting it again next to it, the way desktops do."""
        if not all(re.fullmatch(r"[0-9a-f]{32}", name) for name in (job, running)):
            raise AppError("That app is not running")
        jobs = self.folder / "jobs"
        try:
            command = (jobs / job).read_bytes().split(b"\0")[:-1]
            environment = dict(line.split(b"=", 1) for line in (jobs / f"{running}.env").read_bytes().split(b"\0") if b"=" in line)
        except OSError as error:
            raise AppError("That app is not running") from error
        process = await asyncio.create_subprocess_exec(*command, env=environment, cwd=str(self.home), stdin=asyncio.subprocess.DEVNULL,
                                                       stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL, start_new_session=True)
        # Usually over at once. Do not keep the browser waiting if not.
        try:
            await asyncio.wait_for(asyncio.shield(process.wait()), 4)
        except asyncio.TimeoutError:
            pass
