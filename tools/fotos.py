"""Fetches the chosen photos from Wikimedia Commons and records who made them.

Usage: python3 tools/fotos.py [ortId ...]

For every place whose "photo" in inhalt/orte.json names a Commons file ("commons": "File:..."), writes
docs/img/<id>.jpg (at most 960 px wide and 1280 px high) and docs/img/<id>_k.jpg (192 x 192, cropped around the middle, or the top or bottom with photo.focus) and
fills in author, license and url. Only freely licensed pictures are accepted.
"""
import argparse
import html
import json
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
API = ("https://commons.wikimedia.org/w/api.php?action=query&prop=imageinfo&iiprop=url|extmetadata"
       "&iiurlwidth=960&format=json&titles=")
USER_AGENT = "busguide-build/1.0"
ATTEMPTS = 5     # per address, when Commons answers "too many requests"
PAUSE = 2.0      # seconds before every request: Commons throttles quick series
NO_AUTHOR_NEEDED = re.compile(r"CC0( 1\.0)?|Public domain")
ATTRIBUTION = re.compile(r"CC BY(-SA)?( \d(\.\d)?)?( [A-Za-z-]+)*")


class PhotoError(Exception):
    pass


def clean_artist(markup: str) -> str:
    """The author's name without the HTML that Commons wraps around it."""
    name = " ".join(html.unescape(re.sub(r"<[^>]+>", "", markup)).split())
    moved = re.fullmatch(r"The original uploader was (.+?) at .+ Wikipedia\.?", name)
    if moved:
        name = moved.group(1)
    name = re.sub(r"^user:\s*", "", name, flags=re.IGNORECASE)
    return re.sub(r"\s+,", ",", name)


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
    """Fetches one address politely: a pause before each request, a longer wait after a 429."""
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    for attempt in range(ATTEMPTS):
        time.sleep(PAUSE)
        try:
            return urllib.request.urlopen(request, timeout=60).read()
        except urllib.error.HTTPError as err:
            if err.code != 429:
                raise
            asked = (err.headers or {}).get("Retry-After", "")
            time.sleep(int(asked) if asked.isdigit() else 40 * (attempt + 1))
    raise PhotoError(f"Commons lässt gerade keine Abrufe zu: {url}")


FOCUS = {None: "", "mitte": "", "oben": ":(iw-192)/2:0", "unten": ":(iw-192)/2:ih-192"}


def thumb_look(focus) -> str:
    """The ffmpeg filter for the 192 x 192 thumbnail. A tower keeps its top with focus "oben"."""
    if focus not in FOCUS:
        raise PhotoError(f"Unbekannter Bildausschnitt: {focus} (erlaubt: oben, mitte, unten)")
    return "scale=192:192:force_original_aspect_ratio=increase,crop=192:192" + FOCUS[focus]


# At most 960 wide and 1280 high, never larger than the original.
BIG_LOOK = "scale=w='min(960,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"


def write_sizes(source: Path, target: Path, pid: str, focus) -> None:
    """Writes <pid>.jpg (the picture in the list) and <pid>_k.jpg (the thumbnail) into target."""
    for name, look in ((f"{pid}.jpg", BIG_LOOK), (f"{pid}_k.jpg", thumb_look(focus))):
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(source), "-vf", look, "-frames:v", "1",
                        "-q:v", "4", str(target / name)], check=True)


def fetch(place: dict, site: Path) -> dict:
    """Downloads the picture of one place, writes both sizes and returns the credit."""
    answer = json.loads(_get(API + urllib.parse.quote(place["photo"]["commons"])))
    found = credit(answer)
    target = site / "img"
    target.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        source = Path(tmp) / "source"
        source.write_bytes(_get(found.pop("download")))
        write_sizes(source, target, place["id"], place["photo"].get("focus"))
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
