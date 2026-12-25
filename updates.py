"""Looks for a newer version on GitHub. Decky itself downloads and installs it, after checking its fingerprint."""

import json
from pathlib import Path
import re
import ssl

import aiohttp


def numbers(version):
    match = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", str(version).strip())
    return tuple(int(part) for part in match.groups()) if match else None


def certificates():
    """Decky's Python often cannot find the system's certificates, so also use the ones Decky brings along, like Decky does."""
    context = ssl.create_default_context()
    places = ["/etc/ssl/certs/ca-certificates.crt", "/etc/pki/tls/certs/ca-bundle.crt", "/etc/ssl/cert.pem"]
    try:
        import certifi
        places.insert(0, certifi.where())
    except ImportError:
        pass
    for path in places:
        try:
            context.load_verify_locations(cafile=path)
        except OSError:
            pass
    return context


class Updates:
    def __init__(self, folder, api="https://api.github.com"):
        about = json.loads((Path(folder) / "package.json").read_text())
        self.version = about["version"]
        repository = about.get("updates", "")
        self.repository = repository if re.fullmatch(r"[A-Za-z0-9-]+/[A-Za-z0-9._-]+", repository) else ""
        self.api = api

    async def check(self):
        state = {"version": self.version, "repository": self.repository, "update": None}
        if not self.repository:
            return state
        async with aiohttp.ClientSession(trust_env=True, timeout=aiohttp.ClientTimeout(total=20)) as session:
            async with session.get(f"{self.api}/repos/{self.repository}/releases/latest", ssl=certificates(), headers={"Accept": "application/vnd.github+json", "User-Agent": "native-browser"}) as answer:
                if answer.status == 404:
                    return state
                if answer.status != 200:
                    raise RuntimeError(f"GitHub answered {answer.status}")
                release = await answer.json()
        newest, current = numbers(release.get("tag_name")), numbers(self.version)
        if not newest or not current or newest <= current:
            return state
        prefix = f"https://github.com/{self.repository}/releases/download/"
        for asset in release.get("assets", []):
            digest = re.fullmatch(r"sha256:([0-9a-f]{64})", asset.get("digest") or "")
            if re.fullmatch(r"Native-Browser[\w.-]*\.zip", asset.get("name", "")) and digest and asset.get("browser_download_url", "").lower().startswith(prefix.lower()):
                state["update"] = {"version": ".".join(map(str, newest)), "url": asset["browser_download_url"], "hash": digest[1], "notes": (release.get("body") or "")[:1500]}
                break
        return state
