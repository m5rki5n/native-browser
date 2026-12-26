"""Keeps a short record of memory and load that survives a freeze, and finds out afterwards what the system said about it."""

import asyncio
import json
import os
from pathlib import Path
import re
import shutil
import time

TROUBLE = re.compile(r"fenced register|a[67]xx|gmu_|HPWR_DISABLED failed|scheduling while atomic|ufshcd.*(err|fail|abort|timeout)|\bufs\b.*(err|fail|abort|timeout)|external abort|I/O error|remounted read-only|rcu.*stall|out of memory|oom[-_ ]?kill|killed process|systemd-oomd|earlyoom|page allocation failure|hangcheck|gpu.{0,40}(fault|hang|reset|recover|timeout)|adreno|\bgmu\b|"
                     r"msm_dpu.*(error|timeout)|vblank.*tim|device.lost|lockup|hung.task|blocked for more than|watchdog|kernel panic|\boops\b|call trace|thermal.*(critical|shutdown)|"
                     r"(gamescope|steam).*(segfault|core dump|dumped core|abort)", re.I)
# Said at every start or every time the device sleeps, and means nothing
HARMLESS = re.compile(r"OOM killer (dis|en)abled|sync_state\(\) pending|using dummy regulator|adreno_request_fw|firmware load for qcom/a7|kernel/(nmi_|soft_)?watchdog|Adding to iommu group", re.I)


def shorten(lines):
    """Lines that only repeat an earlier one with another time become one line with a count."""
    result, last, count = [], None, 0
    for line in lines:
        words = line.split(" ", 1)[-1]
        if words == last:
            count += 1
            continue
        if count:
            result.append(f"  ... {count} more like that")
        result.append(line)
        last, count = words, 0
    if count:
        result.append(f"  ... {count} more like that")
    return result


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


class Programs:
    """What the running programs use. Names only, never what they were started with."""

    def __init__(self):
        self.before = {}
        self.time = 0.0

    @staticmethod
    def part(folder, name):
        """Steam's interface has many programs of the same name, each with a job of its own."""
        if "webhelper" not in name:
            return name
        kinds = re.findall(r"--type=([\w-]+)", read(folder / "cmdline")) or ["main"]
        return f"{name}:{next((kind for kind in reversed(kinds) if kind != 'zygote'), 'zygote')}"

    def look(self, count=6):
        page, tick = os.sysconf("SC_PAGE_SIZE"), os.sysconf("SC_CLK_TCK")
        now, times, sizes, stuck = time.monotonic(), {}, [], []
        for folder in Path("/proc").iterdir():
            if not folder.name.isdigit():
                continue
            # The name in the middle may hold anything, even brackets
            name, _, rest = read(folder / "stat").partition(" (")[2].rpartition(") ")
            fields = rest.split()
            if len(fields) < 22:
                continue
            number = int(folder.name)
            times[number] = (int(fields[11]) + int(fields[12])) / tick
            sizes.append((int(fields[21]) * page >> 20, name, number))
            if fields[0] == "D" and number != os.getpid():
                stuck.append(f"{name}[{number}]")
        passed = now - self.time
        used = sorted(((times[number] - self.before[number]) / passed * 100, name, number) for _, name, number in sizes if number in self.before)
        self.before, self.time = times, now
        return {"big": [f"{self.part(Path('/proc') / str(number), name)}[{number}] {size}" for size, name, number in sorted(sizes, reverse=True)[:count]],
                "cpu": [f"{self.part(Path('/proc') / str(number), name)}[{number}] {share:.0f}%" for share, name, number in reversed(used[-4:]) if share >= 3],
                # Programs that wait for the storage or a driver. Normally none for more than a moment.
                "stuck": stuck[:12]}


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
        self.programs = Programs()
        self.why = []
        self.kernel = None
        self.session = None
        # What the interface did lately. Goes into the record together with the next look at the system.
        self.notes = []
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
                "wait": [pressure(kind) for kind in ("memory", "cpu", "io")], "load": read("/proc/loadavg").split(" ")[0], **self.programs.look()}
        if self.notes:
            notes, self.notes = self.notes, []
            line["did"] = notes[-12:] if len(notes) <= 12 else [f"{len(notes)} things", *notes[-12:]]
        return now, line

    async def run(self):
        loop = asyncio.get_running_loop()
        await loop.run_in_executor(None, self.begin)
        self.kernel = loop.create_task(self.follow())
        while True:
            try:
                now, line = await loop.run_in_executor(None, self.sample)
                if self.shown or self.app:
                    await loop.run_in_executor(None, self.write, line)
                await self.judge(now, line["wait"][0])
            except OSError:
                pass
            await asyncio.sleep(5 if self.app or self.shown else 60)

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
        if self.kernel:
            self.kernel.cancel()
        try:
            self.write({"time": time.strftime("%T"), "end": True})
        except OSError:
            pass

    async def follow(self):
        """Keeps what the kernel complains about right now. The system's own log loses its last minutes when the power is cut."""
        if self.session:
            await asyncio.wait({self.session})
        unit = "native-browser-kernel-log.service"
        command = ["systemd-run", "--user", "--pipe", "--wait", "--quiet", "--collect", f"--unit={unit}", "journalctl", "--no-pager", "-q", "-k", "-f", "-n", "0", "-o", "cat"]
        if not shutil.which(command[0]):
            return
        process, written, said = None, 0, {}
        try:
            # One that a killed plugin left behind
            await self.stop_unit(unit)
            process = await asyncio.create_subprocess_exec(*command, env=self.environment, stdin=asyncio.subprocess.DEVNULL,
                                                           stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
            async for line in process.stdout:
                line = line.decode(errors="replace").strip()
                # Some faults repeat endlessly, and the first ones say it all
                if not TROUBLE.search(line) or HARMLESS.search(line) or written >= 400:
                    continue
                now = time.monotonic()
                if now - said.get(line[:60], -9) >= 2:
                    said[line[:60]] = now
                    written += 1
                    await asyncio.get_running_loop().run_in_executor(None, self.write, {"time": time.strftime("%T"), "kernel": line[:300]})
        except (OSError, ValueError):
            pass
        finally:
            if process and process.returncode is None:
                process.terminate()
                await self.stop_unit(unit)

    async def stop_unit(self, unit):
        process = await asyncio.create_subprocess_exec("systemctl", "--user", "stop", unit, env=self.environment, stdin=asyncio.subprocess.DEVNULL,
                                                       stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
        await process.wait()

    async def journal(self, *arguments):
        """Plugins run without the user's groups, which the journal asks for. The user's own services have them."""
        journal = ["journalctl", "--no-pager", "-q", "-o", "short-iso", *arguments]
        best = ""
        for command in (journal, ["systemd-run", "--user", "--pipe", "--wait", "--quiet", "--collect", *journal]):
            if not shutil.which(command[0]):
                continue
            process = None
            try:
                process = await asyncio.create_subprocess_exec(*command, env=self.environment, stdin=asyncio.subprocess.DEVNULL,
                                                               stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
                output, problem = await asyncio.wait_for(process.communicate(), 40)
                reason = f"{command[0]}: {process.returncode} {problem.decode(errors='replace').strip()[-300:]}"
                if (process.returncode or problem) and reason not in self.why:
                    self.why.append(reason)
                if len(output) > len(best):
                    best = output.decode(errors="replace")
                # Without the right groups only the user's own lines show, and no kernel ones
                if " kernel: " in best:
                    break
            except (OSError, asyncio.TimeoutError) as error:
                self.why.append(f"{command[0]}: {type(error).__name__} {error}")
                if process and process.returncode is None:
                    process.kill()
        return best

    def system(self):
        """Settings that matter for freezes, and crash files the system saved."""
        lines = [f"user {os.getuid()}, groups {os.getgroups()}, services at {self.environment.get('XDG_RUNTIME_DIR')} {self.environment.get('DBUS_SESSION_BUS_ADDRESS')}",
                 f"log folders {[path.name for path in Path('/var/log/journal').glob('*')]}"]
        for folder in ("/var/lib/armada/devcoredump", "/sys/fs/pstore", "/var/lib/systemd/pstore"):
            try:
                names = sorted(os.listdir(folder))
                lines.append(f"{folder}: {names[-8:]}")
            except OSError as error:
                lines.append(f"{folder}: {error.strerror}")
        for path in (*(path for name in ("power/control", "clkscale_enable", "rpm_lvl") for path in Path("/sys/bus/platform/drivers").glob(f"ufshcd*/*/{name}")),
                     *Path("/sys/class/devfreq").glob("*/cur_freq")):
            lines.append(f"{path}: {read(path).strip()}")
        return lines[:30]

    async def report(self, target, version):
        parts = [f"Native Browser {version}, {time.strftime('%F %T')}", read("/etc/os-release").split("\n")[0], os.uname().release,
                 f"memory {memory()}", f"froze last time: {self.froze}", ""]
        for title, path in (("Record from before the last restart", self.before), ("Record since", self.current)):
            lines = read(path).splitlines()
            parts += [f"== {title}", *(lines[:1] + lines[-150:] if len(lines) > 151 else lines), ""]
        self.why = []
        parts += ["== System", *await asyncio.get_running_loop().run_in_executor(None, self.system), "starts:", *(await self.journal("--list-boots")).splitlines()[-8:], ""]
        for boot in range(-1, -6, -1):
            kernel = (await self.journal("-k", "-b", str(boot))).splitlines()
            if not kernel:
                parts += [f"== Start {boot}: no system log", ""]
                continue
            everything = (await self.journal("-b", str(boot), "-p", "warning", "-n", "3000")).splitlines()
            trouble = [line for line in dict.fromkeys(kernel + everything) if TROUBLE.search(line) and not HARMLESS.search(line)]
            # The chatter of the vibration motor hides everything else
            useful = shorten(line for line in kernel if "haptics_enable_play" not in line and " audit: " not in line)
            parts += [f"== Start {boot}: signs of trouble ({len(trouble)})", *shorten(trouble)[-60:], "-- last kernel lines", *useful[-25:], ""]
        if self.why:
            parts += ["== Why parts of the system log are missing", *self.why[:12], ""]
        target = Path(target)
        await asyncio.get_running_loop().run_in_executor(None, target.write_text, "\n".join(parts))
        return str(target)
