"""Keeps a short record of memory and load that survives a freeze, and finds out afterwards what the system said about it."""

import asyncio
import json
import os
from pathlib import Path
import re
import shutil
import time

TROUBLE = re.compile(r"out of memory|oom[-_ ]?kill|killed process|systemd-oomd|earlyoom|page allocation failure|hangcheck|gpu.{0,40}(fault|hang|reset|recover|timeout)|adreno|\bgmu\b|"
                     r"msm_dpu.*(error|timeout)|vblank.*tim|device.lost|lockup|hung.task|blocked for more than|watchdog|kernel panic|\boops\b|call trace|thermal.*(critical|shutdown)|"
                     r"(gamescope|steam).*(segfault|core dump|dumped core|abort)", re.I)


def read(path):
    try:
        return Path(path).read_text(errors="replace")
    except OSError:
        return ""


def memory():
    values = {name: int(value) // 1024 for name, value in re.findall(r"^(\w+):\s+(\d+) kB", read("/proc/meminfo"), re.M)}
    return {name: values.get(key, 0) for name, key in (("total", "MemTotal"), ("free", "MemAvailable"), ("swap", "SwapTotal"), ("swapfree", "SwapFree"))}


def pressure(kind):
    """Share of the last 10 seconds in which every program had to wait."""
    match = re.search(r"^full avg10=([\d.]+)", read(f"/proc/pressure/{kind}"), re.M)
    return float(match[1]) if match else 0.0


def biggest(count=6):
    """The programs that hold the most memory, in MB. Names only, never what they were started with."""
    page = os.sysconf("SC_PAGE_SIZE")
    found = []
    for folder in Path("/proc").iterdir():
        if folder.name.isdigit():
            resident = read(folder / "statm").split()
            if len(resident) > 1:
                found.append((int(resident[1]) * page >> 20, read(folder / "comm").strip(), int(folder.name)))
    return [f"{name}[{number}] {size}" for size, name, number in sorted(found, reverse=True)[:count]]


class Watch:
    def __init__(self, folder, environment, on_low=None):
        self.folder = Path(folder)
        self.environment = environment
        self.on_low = on_low
        self.current, self.before = self.folder / "record.jsonl", self.folder / "record-before.jsonl"
        self.shown = False
        self.standing = False
        self.app = ""
        self.froze = False
        self.low = 0
        self.last_help = 0.0

    def begin(self):
        """Puts the previous record aside. It has no last line if the system went down with the browser on screen."""
        self.folder.mkdir(parents=True, exist_ok=True)
        lines = read(self.current).splitlines()
        if lines:
            try:
                first, last = json.loads(lines[0]), json.loads(lines[-1])
            except ValueError:
                # A line cut off half way is itself a sign
                first, last = {}, {"shown": True}
            if first.get("boot") != self.boot() and (last.get("shown") or last.get("app")) and not last.get("end"):
                self.froze = True
            if self.froze or not self.before.exists():
                os.replace(self.current, self.before)
        self.current.write_text("")
        self.write({"boot": self.boot(), "time": time.strftime("%F %T")})

    @staticmethod
    def boot():
        return read("/proc/sys/kernel/random/boot_id").strip()

    def write(self, line):
        if self.current.exists() and self.current.stat().st_size > 400_000:
            lines = read(self.current).splitlines()
            self.current.write_text("\n".join([lines[0], *lines[-800:]]) + "\n")
        with self.current.open("a") as file:
            file.write(json.dumps(line) + "\n")
            file.flush()
            # Otherwise a freeze would take the last and most telling lines with it
            os.fsync(file.fileno())

    def sample(self):
        now = memory()
        line = {"time": time.strftime("%T"), "shown": self.shown, "app": self.app, "check": self.standing, "free": now["free"], "swapfree": now["swapfree"],
                "wait": [pressure(kind) for kind in ("memory", "cpu", "io")], "load": read("/proc/loadavg").split(" ")[0], "big": biggest()}
        return now, line

    async def run(self):
        loop = asyncio.get_running_loop()
        await loop.run_in_executor(None, self.begin)
        while True:
            try:
                now, line = await loop.run_in_executor(None, self.sample)
                if self.shown or self.app:
                    await loop.run_in_executor(None, self.write, line)
                await self.judge(now, line["wait"][0])
            except OSError:
                pass
            await asyncio.sleep(5 if self.app else 10 if self.shown else 60)

    async def judge(self, now, waiting):
        """When memory is really gone, closing the page is better than a system that no longer answers."""
        gone = now["free"] < max(250, now["total"] * 0.05) and (waiting > 10 or now["swapfree"] < 100)
        self.low = self.low + 1 if gone and self.shown else 0
        if self.low >= 2 and self.on_low and time.monotonic() - self.last_help > 60:
            self.last_help = time.monotonic()
            self.write({"time": time.strftime("%T"), "note": "memory was gone, closing the page"})
            await self.on_low()

    def set_shown(self, shown):
        if shown != self.shown:
            self.shown = shown
            try:
                self.write({"time": time.strftime("%T"), "shown": shown, "app": self.app})
            except OSError:
                pass

    def set_app(self, name, running):
        """An app this plugin started. A freeze right after that says a lot."""
        self.app = str(name)[:80] if running else ""
        try:
            self.write({"time": time.strftime("%T"), "shown": self.shown, "app": self.app, "note": f"{str(name)[:80]} {'starts' if running else 'closed'}"})
        except OSError:
            pass

    def end(self):
        try:
            self.write({"time": time.strftime("%T"), "end": True})
        except OSError:
            pass

    async def journal(self, *arguments):
        """Plugins run without the user's groups, which the journal asks for. The user's own services have them."""
        journal = ["journalctl", "--no-pager", "-q", "-o", "short-iso", *arguments]
        best = ""
        for command in (journal, ["systemd-run", "--user", "--pipe", "--quiet", "--collect", *journal]):
            if not shutil.which(command[0]):
                continue
            process = None
            try:
                process = await asyncio.create_subprocess_exec(*command, env=self.environment, stdin=asyncio.subprocess.DEVNULL,
                                                               stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
                output, _ = await asyncio.wait_for(process.communicate(), 40)
                if len(output) > len(best):
                    best = output.decode(errors="replace")
                # Without the right groups only the user's own lines show, and no kernel ones
                if " kernel: " in best:
                    break
            except (OSError, asyncio.TimeoutError):
                if process and process.returncode is None:
                    process.kill()
        return best

    async def report(self, target, version):
        parts = [f"Native Browser {version}, {time.strftime('%F %T')}", read("/etc/os-release").split("\n")[0], os.uname().release,
                 f"memory {memory()}", f"froze last time: {self.froze}", ""]
        for title, path in (("Record from before the last restart", self.before), ("Record since", self.current)):
            lines = read(path).splitlines()
            parts += [f"== {title}", *(lines[:1] + lines[-150:] if len(lines) > 151 else lines), ""]
        for boot in range(-1, -6, -1):
            kernel = (await self.journal("-k", "-b", str(boot))).splitlines()
            if not kernel:
                parts += [f"== Start {boot}: no system log", ""]
                continue
            everything = (await self.journal("-b", str(boot), "-p", "warning", "-n", "3000")).splitlines()
            trouble = [line for line in dict.fromkeys(kernel + everything) if TROUBLE.search(line)]
            parts += [f"== Start {boot}: signs of trouble ({len(trouble)})", *trouble[-60:], "-- last kernel lines", *kernel[-25:], ""]
        target = Path(target)
        await asyncio.get_running_loop().run_in_executor(None, target.write_text, "\n".join(parts))
        return str(target)
