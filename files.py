"""The file manager's view of the user's own files. Everything outside the home folder and drives is off limits."""

import datetime
import mimetypes
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tarfile
import urllib.parse
import zipfile

ARCHIVES = (".zip", ".tar", ".tar.gz", ".tgz", ".tar.xz", ".txz", ".tar.bz2", ".tbz2", ".tar.zst", ".7z", ".rar")
# What the browser itself can show
VIEWABLE = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".svg", ".ico", ".mp4", ".webm", ".m4v", ".mov", ".mp3", ".ogg",
            ".opus", ".flac", ".wav", ".m4a", ".pdf", ".txt", ".log", ".md", ".json", ".xml", ".csv", ".ini", ".cfg", ".conf", ".html", ".htm"}
AS_TEXT = {".log", ".md", ".ini", ".cfg", ".conf", ".csv", ".txt", ".xml", ".json"}


class FileError(Exception):
    pass


class Files:
    def __init__(self, home, environment=None):
        self.home = Path(home).resolve()
        self.trash = self.home / ".local/share/Trash"
        self.environment = environment
        self.shared = {}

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
                                    "opens": Path(item.name).suffix.lower() in VIEWABLE, "archive": item.name.lower().endswith(ARCHIVES)})
                except OSError:
                    entries.append({"name": item.name, "folder": False, "size": 0, "changed": 0, "opens": False, "archive": False})
        top = real == self.home or real in self.drives()
        return {"path": str(real), "parent": None if top else str(real.parent), "entries": entries, "free": shutil.disk_usage(real).free,
                "places": [{"name": "Downloads", "path": str(self.home / "Downloads")}, {"name": "Home", "path": str(self.home)},
                           *({"name": drive.name, "path": str(drive)} for drive in self.drives())]}

    def create(self, path, name):
        target = self.folder(path) / self.name(name)
        if os.path.lexists(target):
            raise FileError("Something with that name is already there")
        target.mkdir()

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
        done = subprocess.run(command, capture_output=True, env={**self.environment, "LC_ALL": "C.UTF-8"}, timeout=3600)
        if done.returncode == unavailable:
            return False
        if done.returncode:
            raise FileError(done.stderr.decode(errors="replace").strip()[-200:] or "The archive is damaged")
        return True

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
        return self.run([python, "-I", str(script), str(target), *map(str, self.parts(source))], unavailable=3)

    def extract(self, path):
        source = self.existing(path)
        suffix = next((end for end in ARCHIVES if source.name.lower().endswith(end)), None)
        if not suffix:
            raise FileError("This is not an archive")
        name = re.sub(r"\.part\d+$", "", source.name[:-len(suffix)], flags=re.I)
        target = self.free_name(source.parent, name or "Archive")
        target.mkdir()
        try:
            if suffix == ".zip":
                with zipfile.ZipFile(source) as archive:
                    archive.extractall(target)
            elif suffix.startswith((".tar", ".t")) and suffix != ".tar.zst" and hasattr(tarfile, "data_filter"):
                with tarfile.open(source) as archive:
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
