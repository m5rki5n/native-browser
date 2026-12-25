"""The file manager's view of the user's own files. Everything outside the home folder and drives is off limits."""

import configparser
import datetime
import io
import mimetypes
import os
from pathlib import Path
import re
import secrets
import shlex
import shutil
import subprocess
import tarfile
import threading
import time
import urllib.parse
import zipfile

ARCHIVES = (".zip", ".tar", ".tar.gz", ".tgz", ".tar.xz", ".txz", ".tar.bz2", ".tbz2", ".tar.zst", ".7z", ".rar")
# What the browser itself can show
VIEWABLE = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".svg", ".ico", ".mp4", ".webm", ".m4v", ".mov", ".mp3", ".ogg",
            ".opus", ".flac", ".wav", ".m4a", ".pdf", ".txt", ".log", ".md", ".json", ".xml", ".csv", ".ini", ".cfg", ".conf", ".html", ".htm"}
AS_TEXT = {".log", ".md", ".ini", ".cfg", ".conf", ".csv", ".txt", ".xml", ".json"}


EDITS = {".txt", ".md", ".log", ".ini", ".cfg", ".conf", ".config", ".json", ".json5", ".jsonc", ".xml", ".yml", ".yaml", ".toml", ".csv", ".tsv", ".sh", ".bash", ".py", ".lua", ".js", ".ts",
         ".css", ".html", ".htm", ".vdf", ".acf", ".reg", ".bat", ".cmd", ".ps1", ".desktop", ".service", ".properties", ".lst", ".list", ".srt", ".gd", ".cs", ".c", ".cpp", ".h",
         ".java", ".rs", ".env", ".tex", ".sql", ".ahk", ".rpy", ".settings", ".prefs", ".opt", ".layout", ".gitignore"}
RUNS = {".exe", ".sh", ".appimage", ".desktop", ".x86_64", ".x86", ".aarch64", ".arm64", ".run"}


class Watched(io.BufferedReader):
    """A file that can say how far it was read, and that can be told to stop."""

    def __init__(self, path):
        super().__init__(io.FileIO(path), 1 << 20)
        self.stopped = False

    def read(self, *amount):
        if self.stopped:
            raise FileError("Cancelled")
        return super().read(*amount)


class FileError(Exception):
    pass


class Files:
    def __init__(self, home, environment=None):
        self.home = Path(home).resolve()
        self.trash = self.home / ".local/share/Trash"
        self.environment = environment
        self.shared = {}
        self.job = None
        self.lock = threading.Lock()

    def drives(self):
        found = []
        for base in (Path("/run/media"), Path("/media"), Path("/mnt")):
            try:
                for path in (*base.glob("*"), *base.glob("*/*")):
                    if path.is_dir() and os.path.ismount(path):
                        found.append(path.resolve())
            except OSError:
                pass
        return list(dict.fromkeys(found))

    def allowed(self, path):
        return any(path == root or root in path.parents for root in (self.home, *self.drives()))

    def existing(self, path):
        """The parent is resolved but the item is not, so that acting on a link never touches what it points to."""
        path = Path(path)
        real = path.parent.resolve() / path.name if path.name not in ("", "..") else path.resolve()
        if not self.allowed(real) or not os.path.lexists(real):
            raise FileError("That item no longer exists")
        return real

    def folder(self, path):
        real = Path(path).resolve()
        if not self.allowed(real) or not real.is_dir():
            raise FileError("That folder is not available")
        return real

    def changeable(self, path):
        real = self.existing(path)
        if real == self.home or real in self.drives() or real in self.home.parents:
            raise FileError("That folder cannot be changed")
        return real

    @staticmethod
    def name(name):
        name = str(name).strip()
        if not name or name in (".", "..") or "/" in name or "\0" in name or len(name.encode()) > 255:
            raise FileError("That name cannot be used")
        return name

    @staticmethod
    def free_name(folder, name):
        """The name itself, or with a number if it is taken."""
        target, count = folder / name, 1
        suffix = next((end for end in ARCHIVES if name.lower().endswith(end)), Path(name).suffix)
        stem = name[:len(name) - len(suffix)] if suffix else name
        while os.path.lexists(target):
            target = folder / f"{stem} ({count}){suffix}"
            count += 1
        return target

    def list(self, path="", hidden=False):
        if path == "~":
            path = self.home
        real = self.folder(path or self.home / "Downloads" if os.path.isdir(path or self.home / "Downloads") else self.home)
        entries = []
        with os.scandir(real) as items:
            for item in items:
                if (item.name.startswith(".") and not hidden) or item.name.endswith(".part"):
                    continue
                try:
                    info = item.stat()
                    entries.append({"name": item.name, "folder": item.is_dir(), "size": info.st_size, "changed": int(info.st_mtime),
                                    "opens": Path(item.name).suffix.lower() in VIEWABLE, "archive": item.name.lower().endswith(ARCHIVES), "runs": self.runs(Path(item.path)), "edits": info.st_size <= 4 << 20 and (Path(item.name).suffix.lower() or item.name.lower() if item.name.startswith(".") else Path(item.name).suffix.lower()) in EDITS})
                except OSError:
                    entries.append({"name": item.name, "folder": False, "size": 0, "changed": 0, "opens": False, "archive": False, "runs": False, "edits": False})
        top = real == self.home or real in self.drives()
        return {"path": str(real), "parent": None if top else str(real.parent), "entries": entries, "free": shutil.disk_usage(real).free,
                "places": [{"name": "Downloads", "path": str(self.home / "Downloads")}, {"name": "Home", "path": str(self.home)},
                           *({"name": drive.name, "path": str(drive)} for drive in self.drives())]}

    def create(self, path, name):
        target = self.folder(path) / self.name(name)
        if os.path.lexists(target):
            raise FileError("Something with that name is already there")
        target.mkdir()

    def create_text(self, path, name):
        target = self.folder(path) / self.name(name)
        try:
            target.open("x").close()
        except FileExistsError as error:
            raise FileError("Something with that name is already there") from error
        return str(target)

    def rename(self, path, name):
        source = self.changeable(path)
        target = source.parent / self.name(name)
        if target != source and os.path.lexists(target):
            raise FileError("Something with that name is already there")
        source.rename(target)

    def place(self, path, folder, copy=False):
        source, folder = self.existing(path) if copy else self.changeable(path), self.folder(folder)
        if source.is_dir() and not source.is_symlink() and (folder == source or source in folder.parents):
            raise FileError("A folder cannot go inside itself")
        if not copy and source.parent == folder:
            return
        target = self.free_name(folder, source.name)
        if not copy:
            shutil.move(str(source), str(target))
        elif source.is_dir() and not source.is_symlink():
            shutil.copytree(source, target, symlinks=True)
        else:
            shutil.copy2(source, target, follow_symlinks=False)

    def remove(self, path, forever=False):
        source = self.changeable(path)
        if forever:
            if source.is_dir() and not source.is_symlink():
                shutil.rmtree(source)
            else:
                source.unlink()
            return
        # Where the system's own file managers look for deleted files
        if os.lstat(source).st_dev != os.stat(self.home).st_dev:
            raise FileError("Drives have no Trash here. Use Delete Permanently.")
        (self.trash / "files").mkdir(parents=True, exist_ok=True)
        (self.trash / "info").mkdir(parents=True, exist_ok=True)
        target = self.free_name(self.trash / "files", source.name)
        info = self.trash / "info" / f"{target.name}.trashinfo"
        info.write_text(f"[Trash Info]\nPath={urllib.parse.quote(str(source))}\nDeletionDate={datetime.datetime.now():%Y-%m-%dT%H:%M:%S}\n")
        try:
            source.rename(target)
        except OSError:
            info.unlink(missing_ok=True)
            raise

    def run(self, command, unavailable=None):
        process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL, env={**(self.environment or os.environ), "LC_ALL": "C.UTF-8"})
        self.job["stop"] = process.kill
        if self.job["stopped"]:
            process.kill()
        problem = []
        listen = threading.Thread(target=lambda: problem.append(process.stderr.read()), daemon=True)
        listen.start()
        for line in process.stdout:
            if line.strip().isdigit():
                self.job["done"] = int(line)
        process.wait()
        listen.join()
        if self.job["stopped"]:
            raise FileError("Cancelled")
        if process.returncode == unavailable:
            return False
        if process.returncode:
            raise FileError(problem[0].decode(errors="replace").strip()[-200:] or "The archive is damaged")
        return True

    def progress(self):
        """How far unpacking is, in bytes of the archive. Nothing if nothing is being unpacked."""
        job = self.job
        if not job:
            return None
        done = job["done"]
        if job["file"]:
            try:
                done = job["file"].tell()
            except ValueError:
                done = job["total"]
        return {"name": job["name"], "done": min(done, job["total"]), "total": job["total"], "seconds": time.monotonic() - job["started"]}

    def cancel(self):
        job = self.job
        if job:
            job["stopped"] = True
            if job["file"]:
                job["file"].stopped = True
            job["stop"]()

    @staticmethod
    def parts(source):
        """All files of an archive that was split, first one first."""
        name = source.name
        siblings = {item.name.lower(): item for item in source.parent.iterdir() if item.is_file()}
        if match := re.fullmatch(r"(.+\.part)(\d+)(\.rar)", name, re.I):
            found = {}
            for other, item in siblings.items():
                if (part := re.fullmatch(re.escape(match[1].lower()) + r"(\d+)\.rar", other)):
                    found[int(part[1])] = item
            for number in range(1, max(found) + 1):
                if number not in found:
                    raise FileError(f"Part {number} of this archive is missing")
            return [found[number] for number in sorted(found) if number]
        parts = [source]
        if name.lower().endswith(".rar"):
            for number in range(1000):
                item = siblings.get(f"{name[:-4].lower()}.{chr(ord('r') + number // 100)}{number % 100:02}") if number < 900 else None
                if not item:
                    break
                parts.append(item)
        return parts

    def unpack(self, source, target):
        python = shutil.which("python3", path="/usr/bin:/bin:/usr/local/bin")
        if not python:
            return False
        script = Path(__file__).resolve().parent / "unpack.py"
        parts = self.parts(source)
        self.job["total"] = sum(part.stat().st_size for part in parts)
        return self.run([python, "-I", str(script), str(target), *map(str, parts)], unavailable=3)

    def extract(self, path):
        if not self.lock.acquire(blocking=False):
            raise FileError("Wait until the other archive is unpacked")
        try:
            source = self.existing(path)
            self.job = {"name": source.name, "done": 0, "total": source.stat().st_size, "file": None, "stop": lambda: None, "stopped": False, "started": time.monotonic()}
            return self.extract_now(source)
        finally:
            if self.job and self.job["file"]:
                self.job["file"].close()
            self.job = None
            self.lock.release()

    def watched(self, source):
        self.job["file"] = Watched(source)
        return self.job["file"]

    def extract_now(self, source):
        suffix = next((end for end in ARCHIVES if source.name.lower().endswith(end)), None)
        if not suffix:
            raise FileError("This is not an archive")
        name = re.sub(r"\.part\d+$", "", source.name[:-len(suffix)], flags=re.I)
        target = self.free_name(source.parent, name or "Archive")
        target.mkdir()
        try:
            if suffix == ".zip":
                with zipfile.ZipFile(self.watched(source)) as archive:
                    archive.extractall(target)
            elif suffix.startswith((".tar", ".t")) and suffix != ".tar.zst" and hasattr(tarfile, "data_filter"):
                with tarfile.open(fileobj=self.watched(source)) as archive:
                    archive.extractall(target, filter="data")
            elif self.unpack(source, target):
                pass
            elif tool := shutil.which("bsdtar", path="/usr/bin:/bin:/usr/local/bin"):
                # Refuses entries that would land outside the folder
                self.run([tool, "-xf", str(source), "-C", str(target)])
            else:
                raise FileError(f"This system cannot unpack {suffix} files")
        except FileError:
            shutil.rmtree(target, ignore_errors=True)
            raise
        except Exception as error:
            shutil.rmtree(target, ignore_errors=True)
            if "password" in str(error):
                raise FileError("It has a password, and the browser cannot unpack those") from error
            raise FileError(f"Could not unpack it: {error}") from error
        return target.name

    @staticmethod
    def runs(path):
        """Whether it looks like a program, without opening it."""
        suffix = path.suffix.lower()
        return path.is_file() and (suffix in RUNS or (not suffix and os.access(path, os.X_OK)))

    def launch(self, path):
        """What Steam needs to know to add this program."""
        source = self.existing(path)
        if '"' in str(source) or "\n" in str(source):
            raise FileError("Steam cannot use a path with quotes in it. Rename it first")
        if not source.is_file():
            raise FileError("This is not a program")
        name = source.stem if source.suffix.lower() in RUNS else source.name
        if re.fullmatch(r"(?i)(game|launcher|launch|start|run|play|main|setup|install|bin|app|client)([-_ ]?(x?64|x?86|win\d*))?", name):
            name = source.parent.name
        name = re.sub(r"[_\s]+", " ", name).strip() or source.name
        if source.suffix.lower() == ".desktop":
            config = configparser.RawConfigParser(strict=False, delimiters=("=",), comment_prefixes=("#",))
            config.optionxform = str
            try:
                config.read(source, encoding="utf-8")
                entry = config["Desktop Entry"]
                command = [part for part in shlex.split(entry["Exec"]) if not re.fullmatch(r"%[a-zA-Z]|@@u?", part)]
                program = shutil.which(command[0], path="/usr/local/bin:/usr/bin:/bin") or command[0]
            except (KeyError, IndexError, ValueError, configparser.Error, UnicodeDecodeError) as error:
                raise FileError("This shortcut is damaged") from error
            return {"name": entry.get("Name", name), "exe": f'"{program}"', "folder": f'"{entry.get("Path") or self.home}"', "options": shlex.join(command[1:]), "windows": False}
        with source.open("rb") as file:
            start = file.read(4)
        windows = start[:2] == b"MZ"
        if not windows and start != b"\x7fELF" and start[:2] != b"#!":
            raise FileError("This is not a program")
        if not windows and not os.access(source, os.X_OK):
            try:
                source.chmod(source.stat().st_mode | 0o100)
            except OSError as error:
                raise FileError("This drive does not allow running it") from error
        return {"name": name, "exe": f'"{source}"', "folder": f'"{source.parent}"', "options": "", "windows": windows}

    def share(self, path):
        """A one-off address under which the browser can show this one file."""
        real = Path(path).resolve()
        if not self.allowed(real) or not real.is_file() or real.suffix.lower() not in VIEWABLE:
            raise FileError("The browser cannot show this kind of file")
        token = next((key for key, value in self.shared.items() if value == real), None) or secrets.token_urlsafe(24)
        self.shared[token] = real
        return f"/file/{token}/{urllib.parse.quote(real.name)}"

    @staticmethod
    def content_type(path):
        if path.suffix.lower() in AS_TEXT:
            return "text/plain; charset=utf-8"
        return mimetypes.guess_type(path.name)[0] or "application/octet-stream"
