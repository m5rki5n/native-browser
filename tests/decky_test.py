"""Calls the plugin through Decky the way its interface does. See decky.sh."""

import asyncio
import gzip
import json
import os
from pathlib import Path
import shutil
import sys
import tarfile
import zipfile

import aiohttp

failed = 0


def check(name, good, detail=""):
    global failed
    failed += not good
    print("PASS" if good else "FAIL", name, "" if good else str(detail)[:600], flush=True)


async def main():
    async with aiohttp.ClientSession() as session:
        for _ in range(60):
            try:
                async with session.get("http://127.0.0.1:1337/auth/token") as answer:
                    token = await answer.text()
                    break
            except aiohttp.ClientError:
                await asyncio.sleep(1)
        socket = await session.ws_connect(f"http://127.0.0.1:1337/ws?auth={token}", max_msg_size=1 << 26)
        number = 0

        async def call(method, **arguments):
            nonlocal number
            number += 1
            await socket.send_json({"type": 0, "id": number, "route": "loader/call_legacy_plugin_method", "args": ["Native Browser", method, arguments]})
            while True:
                message = json.loads((await socket.receive(timeout=90)).data)
                if message.get("id") == number and message["type"] in (-1, 1, 2):
                    await socket.send_json({"type": 3, "id": number})
                    outer = message.get("result")
                    return outer.get("result") if isinstance(outer, dict) and outer.get("success") else {"failed": message}

        for _ in range(30):
            connection = await call("connection")
            if isinstance(connection, dict) and connection.get("port"):
                break
            await asyncio.sleep(1)
        check("starts", isinstance(connection, dict) and connection.get("port"), connection)
        if failed:
            return
        await call("save_setting", key="test", value=[1])
        check("settings", (await call("load", manager="settings")).get("test") == [1])

        # The home folder Decky gives the plugin
        home = Path((await call("files", action="list", arguments={"path": "~"}))["result"]["path"])
        work = home / "native-browser-test"
        shutil.rmtree(work, ignore_errors=True)
        answer = await call("files", action="create", arguments={"path": str(home), "name": work.name})
        check("files", "error" not in answer, answer)
        (work / "a.txt").write_text("hello\n")
        with zipfile.ZipFile(work / "z.zip", "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("in/x", "1" * 9999)
        for kind in ("gz", "xz", "bz2"):
            with tarfile.open(work / f"t{kind}.tar.{kind}", f"w:{kind}") as archive:
                archive.add(work / "a.txt", "a.txt")
        for name in ("z.zip", "tgz.tar.gz", "txz.tar.xz", "tbz2.tar.bz2"):
            answer = await call("files", action="extract", arguments={"path": str(work / name)})
            check(f"unpacks {name}", answer.get("result"), answer)
        answer = await call("files", action="compress", arguments={"paths": [str(work / "a.txt")], "name": "zip"})
        check("packs a zip", answer.get("result") == "zip.zip", answer)
        answer = await call("files", action="compress", arguments={"paths": [str(work / "a.txt")], "name": "locked", "password": "secret"})
        check("packs with a password", answer.get("result") == "locked.7z", answer)
        answer = await call("files", action="extract", arguments={"path": str(work / "locked.7z")})
        check("asks for the password", "password" in answer.get("error", ""), answer)
        answer = await call("files", action="extract", arguments={"path": str(work / "locked.7z"), "password": "secret"})
        check("unpacks with it", answer.get("result") == "locked", answer)
        (work / "game.exe").write_bytes(b"MZ")
        answer = await call("files", action="launch", arguments={"path": str(work / "game.exe")})
        check("describes a game", answer.get("result", {}).get("windows"), answer)
        for action, arguments in (("overview", {}), ("inside", {"path": str(work)}), ("size", {"path": str(work)}), ("programs", {"path": str(work)})):
            answer = await call("storage", action=action, arguments=arguments)
            check(f"storage {action}", "result" in answer, answer)
        for action, arguments in (("all", {}), ("choices", {"target": "magnet:?xt=1"})):
            answer = await call("apps", action=action, arguments=arguments)
            check(f"apps {action}", "result" in answer, answer)
        catalog = Path.home() / ".local/share/flatpak/appstream/flathub" / os.uname().machine / "active"
        catalog.mkdir(parents=True, exist_ok=True)
        with gzip.open(catalog / "appstream.xml.gz", "wt") as file:
            file.write('<components><component type="desktop-application"><id>org.test.Paint</id><name>Paint</name><summary>Draws</summary>'
                       '<description><p>Hello</p></description><bundle type="flatpak">app/org.test.Paint/x/stable</bundle></component></components>')
        answer = await call("store", action="browse", arguments={"query": "paint"})
        check("store search", [app["id"] for app in answer.get("result", {}).get("apps", [])] == ["org.test.Paint"], answer)
        answer = await call("store", action="detail", arguments={"app_id": "org.test.Paint"})
        check("store details", answer.get("result", {}).get("text") == ["Hello"], answer)
        answer = await call("store", action="icons", arguments={"app_ids": ["org.test.Paint"]})
        check("store icons", answer.get("result") == {"org.test.Paint": None}, answer)
        if Path("/usr/local/bin/flatpak").is_file():
            answer = await call("store", action="start", arguments={"action": "install", "app_id": "org.test.Paint"})
            for _ in range(20):
                await asyncio.sleep(0.5)
                answer = await call("store", action="progress", arguments={})
                if (answer.get("result") or {}).get("done"):
                    break
            check("store install", (answer.get("result") or {}).get("done") and not answer["result"]["error"] and answer["result"]["percent"] == 50, answer)
        answer = await call("apps", action="icons", arguments={"app_ids": ["none.desktop"]})
        check("app icons", "result" in answer, answer)
        check("suggestions", isinstance(await call("suggest", query="weather", engine=0), dict))
        answer = await call("updates")
        check("looks for updates", "result" in answer or "RuntimeError" in answer.get("error", ""), answer)
        answer = await call("problem", save=True)
        check("problem report", "saved" in answer, answer)

        answer = await call("tool", kind="edit", path=str(work / "a.txt"))
        address = answer.get("result", "")
        async with session.get(address + "text") as page:
            check("text editor", (await page.json())["text"] == "hello\n")
        async with session.post(address + "text", data=json.dumps({"text": "bye\n"})) as page:
            check("saves", (await page.json()).get("saved") and (work / "a.txt").read_text() == "bye\n")
        address = (await call("tool", kind="terminal")).get("result", "")
        terminal = await session.ws_connect(address + "socket")
        await terminal.send_str('{"rows":31,"columns":99}')
        await asyncio.sleep(1)
        await terminal.send_bytes(b"stty size; echo $((6*7))x\n")
        seen = b""
        try:
            while b"42x" not in seen or b"31 99" not in seen:
                seen += (await terminal.receive(timeout=10)).data
        except (asyncio.TimeoutError, TypeError):
            pass
        check("terminal", b"42x" in seen and b"31 99" in seen, seen)


asyncio.run(main())
sys.exit(bool(failed))
