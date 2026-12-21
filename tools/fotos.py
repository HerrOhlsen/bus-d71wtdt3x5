"""Fetches the chosen photos from Wikimedia Commons and records who made them.

Usage: python3 tools/fotos.py [ortId ...]

For every place whose "photo" in inhalt/orte.json names a Commons file ("commons": "File:..."), writes
docs/img/<id>.jpg (960 px wide) and docs/img/<id>_k.jpg (192 x 192, cropped around the middle) and
fills in author, license and url. Only freely licensed pictures are accepted.
"""
import argparse
import html
import json
import re
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
API = ("https://commons.wikimedia.org/w/api.php?action=query&prop=imageinfo&iiprop=url|extmetadata"
       "&iiurlwidth=960&format=json&titles=")
USER_AGENT = "busguide-build/1.0"
NO_AUTHOR_NEEDED = re.compile(r"CC0( 1\.0)?|Public domain")
ATTRIBUTION = re.compile(r"CC BY(-SA)?( \d(\.\d)?)?( [A-Za-z-]+)*")


class PhotoError(Exception):
    pass


def clean_artist(markup: str) -> str:
    """The author's name without the HTML that Commons wraps around it."""
    return " ".join(html.unescape(re.sub(r"<[^>]+>", "", markup)).split())


def license_ok(name: str) -> bool:
    """Allowed: CC0, public domain, CC BY and CC BY-SA in any version. No NC, no ND."""
    name = name.strip()
    return bool(NO_AUTHOR_NEEDED.fullmatch(name) or ATTRIBUTION.fullmatch(name))


def credit(answer: dict) -> dict:
    """Author, license, page address and download address from the answer of the Commons API."""
    page = next(iter(answer["query"]["pages"].values()))
    info = (page.get("imageinfo") or [None])[0]
    if not info:
        raise PhotoError(f"Datei nicht gefunden: {page.get('title', '?')}")
    meta = info.get("extmetadata", {})
    name = meta.get("LicenseShortName", {}).get("value", "").strip()
    if not license_ok(name):
        raise PhotoError(f"Lizenz nicht erlaubt: {name or 'keine Angabe'}")
    author = clean_artist(meta.get("Artist", {}).get("value", ""))
    if not author:
        if not NO_AUTHOR_NEEDED.fullmatch(name):
            raise PhotoError(f"Kein Urheber angegeben, die Lizenz {name} verlangt aber die Nennung")
        author = "Unbekannt"
    return {"author": author, "license": name, "url": info["descriptionurl"], "download": info["thumburl"]}


def _get(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    return urllib.request.urlopen(request, timeout=60).read()


def fetch(place: dict, site: Path) -> dict:
    """Downloads the picture of one place, writes both sizes and returns the credit."""
    answer = json.loads(_get(API + urllib.parse.quote(place["photo"]["commons"])))
    found = credit(answer)
    target = site / "img"
    target.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        source = Path(tmp) / "source"
        source.write_bytes(_get(found.pop("download")))
        for name, look in ((f"{place['id']}.jpg", "scale=960:-2"),
                           (f"{place['id']}_k.jpg", "scale=192:192:force_original_aspect_ratio=increase,crop=192:192")):
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(source), "-vf", look, "-frames:v", "1",
                            "-q:v", "4", str(target / name)], check=True)
    return found


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("ids", nargs="*", help="nur diese Orte")
    parser.add_argument("--inhalt", type=Path, default=ROOT / "inhalt")
    parser.add_argument("--site", type=Path, default=ROOT / "docs")
    args = parser.parse_args()
    file = args.inhalt / "orte.json"
    places = json.loads(file.read_text(encoding="utf-8"))
    failed = []
    for place in places:
        photo = place.get("photo")
        if not photo or not photo.get("commons") or (args.ids and place["id"] not in args.ids):
            continue
        try:
            photo.update(fetch(place, args.site))
        except (PhotoError, OSError, subprocess.CalledProcessError) as err:
            print(f"{place['id']}: FEHLER {err}", file=sys.stderr)
            failed.append(place["id"])
            continue
        print(f"{place['id']}: {photo['author']}, {photo['license']}")
    file.write_text(json.dumps(places, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
