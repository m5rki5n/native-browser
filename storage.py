"""What fills the drives: Steam's Proton prefixes and shader caches with the games they belong to, and the largest folders."""

import os
from pathlib import Path
import re
import shutil
import subprocess

from files import FileError

# What every prefix has, and so says nothing about its game
PLAIN = {"common files", "internet explorer", "windows media player", "windows nt", "windows photo viewer", "windowsapps", "windows mail", "windows defender", "microsoft",
         "microsoft shared", "temp", "steam", "programs", "microsoft.net", "msbuild", "reference assemblies", "vulkanrt", "packages", "crashdumps", "d3dscache", "virtualstore",
         "nvidia", "nvidia corporation", "unity", "cef", "publishers", "comms", "history", "application data", "temporary internet files", "openxr", "wine", "wine mono", "protondb"}
SKIP = re.compile(r"unins|redist|vcredist|vc_redist|dxsetup|directx|dotnet|crash|report|helper|updat|patch|config|settings|setup|install|easyanticheat|battleye|beservice|benchmark|dedicated|server|"
                  r"cefprocess|subprocess|webhelper|notification|7z|ffmpeg|editor|tool|quicksfv|python|oalinst|physx|activation", re.I)


def disk_usage(path, depth=0):
    """Bytes on disk, for the folder and what is directly in it. Never goes to another drive or through links."""
    done = subprocess.run(["du", "-x", "-0", "-B1", f"--max-depth={depth}", *(["-a"] if depth else []), "--", str(path)], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=900,
                          env={"PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8"})
    found = {}
    for line in done.stdout.split(b"\0"):
        size, _, name = line.partition(b"\t")
        if size.isdigit():
            found[os.fsdecode(name)] = int(size)
    return found


class Storage:
    def __init__(self, files):
        self.files = files

    def roots(self):
        return list(dict.fromkeys(root.resolve() for root in (self.files.home / ".local/share/Steam", self.files.home / ".steam/steam") if (root / "steamapps").is_dir()))

    def libraries(self):
        found = []
        for root in self.roots():
            found.append(root)
            for name in ("steamapps/libraryfolders.vdf", "config/libraryfolders.vdf"):
                try:
                    for path in re.findall(r'^\s*"path"\s+"((?:[^"\\]|\\.)*)"', (root / name).read_text(errors="replace"), re.M):
                        found.append(Path(re.sub(r"\\(.)", r"\1", path)).resolve())
                except OSError:
                    pass
        return [path for path in dict.fromkeys(found) if (path / "steamapps").is_dir() and self.files.allowed(path)]

    def games(self):
        """The installed games by their number."""
        found = {}
        for library in self.libraries():
            for manifest in (library / "steamapps").glob("appmanifest_*.acf"):
                try:
                    text = manifest.read_text(errors="replace")
                except OSError:
                    continue
                value = lambda key: (re.search(rf'^\s*"{key}"\s+"([^"]*)"', text, re.M | re.I) or [None, ""])[1]  # noqa: B023,E731
                if value("appid").isdigit():
                    found[value("appid")] = {"name": value("name"), "folder": str(library / "steamapps/common" / value("installdir")), "size": int(value("SizeOnDisk") or 0)}
        return found

    def remembered(self, wanted):
        """Steam's own logs still tell what a removed shortcut started."""
        found = {}
        for root in self.roots():
            for log in sorted((root / "logs").glob("*.txt"), key=lambda path: path.stat().st_mtime):
                try:
                    if log.stat().st_size > 60_000_000:
                        continue
                    with log.open(errors="replace") as lines:
                        for line in lines:
                            if "/" not in line and "\\" not in line:
                                continue
                            for number in re.findall(r"(?<!\d)\d{9,10}(?!\d)", line):
                                if number not in wanted:
                                    continue
                                if "native-browser/open-app" in line:
                                    found[number] = "*"
                                elif match := re.search(r"([^\"'/\\]+)[/\\]([^\"'/\\]+)\.(exe|sh|appimage|x86_64|desktop)\b", line, re.I):
                                    folder, program = match[1], match[2]
                                    if program.lower() not in ("proton", "reaper", "steam-launch-wrapper", "conhost", "explorer", "services", "iscriptevaluator", "wineboot", "steam", "start"):
                                        plain = re.fullmatch(r"(?i)(game|launcher|launch|start|run|play|main|setup|bin|app|client)", program)
                                        found.setdefault(number, folder if plain else program)
                except OSError:
                    pass
        return found

    @staticmethod
    def hint(prefix):
        """Names a deleted game left in its prefix."""
        drive = prefix / "pfx/drive_c"
        user = drive / "users/steamuser"
        names = []
        for place in (drive / "Program Files", drive / "Program Files (x86)", drive / "Games", drive / "GOG Games", user / "Documents/My Games", user / "Saved Games", user / "AppData/LocalLow",
                      user / "AppData/Local", user / "AppData/Roaming", user / "Documents"):
            try:
                names += [item.name for item in os.scandir(place) if item.is_dir(follow_symlinks=False) and item.name.lower() not in PLAIN and not item.name.startswith(".")]
            except OSError:
                pass
        return list(dict.fromkeys(names))[:3]

    def overview(self):
        games = self.games()
        items = []
        for library in self.libraries():
            for kind, name in (("prefix", "compatdata"), ("shaders", "shadercache")):
                try:
                    entries = [Path(item.path) for item in os.scandir(library / "steamapps" / name) if item.name.isdigit() and item.name != "0" and item.is_dir(follow_symlinks=False)]
                except OSError:
                    continue
                for path in entries:
                    game = games.get(path.name)
                    items.append({"id": path.name, "kind": kind, "path": str(path), "name": game["name"] if game else "", "installed": bool(game), "changed": int(path.stat().st_mtime),
                                  "hint": [] if game or kind == "shaders" else self.hint(path), "game": game["folder"] if game else ""})
        # Shortcuts have large numbers that Steam makes up, and forgets together with the shortcut
        lost = {item["id"] for item in items if not item["installed"] and int(item["id"]) > 0x7FFFFFFF}
        names = self.remembered(lost) if lost else {}
        for item in items:
            item["shortcut"] = int(item["id"]) > 0x7FFFFFFF
            item["was"] = names.get(item["id"], "")
        used = {str(Path(game["folder"])).lower() for game in games.values()}
        loose = []
        for library in self.libraries():
            try:
                loose += [{"name": item.name, "path": item.path} for item in os.scandir(library / "steamapps/common")
                          if item.is_dir(follow_symlinks=False) and item.path.lower() not in used and not re.match(r"proton|steamlinuxruntime|steamworks|steam controller", item.name, re.I)]
            except OSError:
                pass
        drives = []
        for path, name in ((self.files.home, "Internal"), *((drive, drive.name) for drive in self.files.drives())):
            total, _, free = shutil.disk_usage(path)
            drives.append({"name": name, "path": str(path), "total": total, "free": free})
        return {"items": items, "loose": loose, "drives": drives}

    def size(self, path):
        real = self.files.folder(path)
        return disk_usage(real).get(str(real), 0)

    def inside(self, path):
        """The largest things in a folder."""
        real = self.files.folder(path)
        found = disk_usage(real, 1)
        total = found.pop(str(real), 0)
        largest = sorted(found.items(), key=lambda item: -item[1])[:60]
        return {"path": str(real), "total": total, "parent": None if real == self.files.home or real in self.files.drives() else str(real.parent),
                "entries": [{"name": os.path.basename(name), "path": name, "size": size, "folder": os.path.isdir(name) and not os.path.islink(name)} for name, size in largest]}

    @staticmethod
    def running(prefix):
        for process in Path("/proc").iterdir():
            if process.name.isdigit():
                try:
                    if f"STEAM_COMPAT_DATA_PATH={prefix}".encode() in (process / "environ").read_bytes().split(b"\0"):
                        return True
                except OSError:
                    pass
        return False

    def remove(self, path):
        """Deletes one prefix or shader cache, and nothing else."""
        target = Path(path)
        if not any(target.parent == library / "steamapps" / kind for library in self.libraries() for kind in ("compatdata", "shadercache")) or \
                not re.fullmatch(r"[1-9]\d*", target.name) or target.is_symlink() or not target.is_dir():
            raise FileError("This cannot be deleted from here")
        if self.running(target):
            raise FileError("Its game is still running")
        # Out of Steam's sight in one step, so that nothing can start with half of it
        gone = target.with_name(f".deleting-{target.name}")
        if gone.exists():
            shutil.rmtree(gone, ignore_errors=True)
        target.rename(gone)
        shutil.rmtree(gone, ignore_errors=True)
        if gone.exists():
            raise FileError("Some of it could not be deleted")

    def programs(self, path):
        """Windows and Linux programs below a folder, the likely game first."""
        top = self.files.folder(path)
        found, seen = [], 0
        for folder, folders, names in os.walk(top):
            level = len(Path(folder).relative_to(top).parts)
            folders[:] = [name for name in folders if level < 7 and not name.startswith(".") and not re.fullmatch(r"(?i)_?commonredist|redist(ributables?)?|directx|dotnet.*|__installer|mono|windows", name)]
            for name in names:
                seen += 1
                full = os.path.join(folder, name)
                if not re.search(r"(?i)\.(exe|x86_64|x86|aarch64|arm64|appimage)$", name) or os.path.islink(full):
                    continue
                try:
                    info = os.stat(full)
                except OSError:
                    continue
                found.append((name, full, info.st_size, level))
            if seen > 200_000:
                break
        words = re.sub(r"[^a-z0-9]", "", top.name.lower())

        def rank(item):
            name, _, size, level = item
            stem = re.sub(r"[^a-z0-9]", "", os.path.splitext(name)[0].lower())
            alike = len(stem) > 2 and (stem in words or words in stem)
            return (bool(SKIP.search(name)), not alike, level, -size)

        return [{"path": full, "name": os.path.relpath(full, top), "size": size, "likely": not SKIP.search(name)} for name, full, size, _ in sorted(found, key=rank)[:40]]

    def installed(self, app_id):
        """What an installer put into the prefix of a shortcut."""
        if not re.fullmatch(r"[1-9]\d*", str(app_id)):
            raise FileError("Unknown game")
        for library in self.libraries():
            drive = library / "steamapps/compatdata" / str(app_id) / "pfx/drive_c"
            if not drive.is_dir():
                continue
            found = []
            for top in sorted(drive.iterdir()):
                if not top.is_dir() or top.is_symlink() or top.name.lower() in ("windows", "users", "programdata", "openxr", "vrclient"):
                    continue
                places = [top] if not top.name.lower().startswith("program files") else [item for item in sorted(top.iterdir()) if item.is_dir() and item.name.lower() not in PLAIN]
                for place in places:
                    found += [{**program, "name": f"{place.name}/{program['name']}", "game": place.name} for program in self.programs(str(place))]
            for place in (drive / "users/steamuser/AppData/Local", drive / "users/steamuser/AppData/Local/Programs", drive / "users/steamuser/AppData/Roaming"):
                if place.is_dir():
                    for item in sorted(place.iterdir()):
                        if item.is_dir() and not item.is_symlink() and item.name.lower() not in PLAIN:
                            found += [{**program, "name": f"{item.name}/{program['name']}", "game": item.name} for program in self.programs(str(item))]
            return sorted(found, key=lambda program: not program["likely"])[:40]
        return []
