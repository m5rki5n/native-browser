"""Turns the app catalog that Flatpak keeps on this device into something quick to search.

Runs as a program of its own with the system's Python, because reading it takes a lot of memory for a moment.
Usage: catalog.py appstream.xml(.gz) folder
"""

import gzip
import json
import os
from pathlib import Path
import sys
import xml.etree.ElementTree as xml

LANGUAGE = "{http://www.w3.org/XML/1998/namespace}lang"


def plain(element, name):
    for item in element.findall(name):
        if item.get(LANGUAGE) in (None, "en", "en_US") and item.text:
            return " ".join(item.text.split())
    return ""


def paragraphs(element):
    """The description as plain lines. Markup from a catalog never reaches the interface."""
    lines = []
    for item in element if element is not None else ():
        if item.get(LANGUAGE) not in (None, "en"):
            continue
        if item.tag in ("ul", "ol"):
            lines += ["• " + " ".join("".join(point.itertext()).split()) for point in item if point.get(LANGUAGE) in (None, "en")]
        else:
            lines.append(" ".join("".join(item.itertext()).split()))
    return [line for line in lines if line.strip("• ")]


def main(source, folder):
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    opened = gzip.open(source, "rb") if source.endswith(".gz") else open(source, "rb")
    index, place = [], 0
    with opened as file, open(folder / "details.new", "wb") as details:
        for _, app in xml.iterparse(file):
            if app.tag != "component":
                continue
            bundle = app.find("bundle")
            parts = (bundle.text or "").split("/") if bundle is not None else []
            if app.get("type") in ("desktop", "desktop-application", "console-application", "web-application") and len(parts) == 4 and parts[0] == "app":
                releases = app.findall("releases/release")
                shots = []
                for shot in app.findall("screenshots/screenshot"):
                    images = [image for image in shot.findall("image") if (image.text or "").startswith("https://") and image.get(LANGUAGE) in (None, "en")]
                    if images:
                        # Large enough to look at, small enough to come quickly
                        images.sort(key=lambda image: abs(int(image.get("width") or 9999) - 1000))
                        shots.append(images[0].text.strip())
                developer = plain(app, "developer_name") or (plain(app.find("developer"), "name") if app.find("developer") is not None else "")
                detail = {"text": paragraphs(app.find("description")), "shots": shots[:8], "license": plain(app, "project_license"),
                          "version": releases[0].get("version", "") if releases else "", "ref": bundle.text.strip(),
                          "home": next((link.text.strip() for link in app.findall("url") if link.get("type") == "homepage" and (link.text or "").startswith("http")), "")}
                line = json.dumps(detail).encode()
                details.write(line)
                index.append({"id": parts[1], "name": plain(app, "name") or parts[1], "summary": plain(app, "summary"), "developer": developer,
                              "kinds": [kind.text for kind in app.findall("categories/category") if kind.text], "words": " ".join(word.text for word in app.findall("keywords/keyword") if word.text and word.get(LANGUAGE) in (None, "en")),
                              "released": max((int(item.get("timestamp") or 0) for item in releases), default=0), "at": place, "length": len(line)})
                place += len(line)
            app.clear()
    if not index:
        raise SystemExit("The catalog is empty")
    (folder / "index.new").write_text(json.dumps(index))
    os.replace(folder / "details.new", folder / "details")
    os.replace(folder / "index.new", folder / "index")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
