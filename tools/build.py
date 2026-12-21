"""Checks the content in inhalt/ and writes the site data into docs/.

Usage: python3 tools/build.py [--inhalt inhalt] [--app app] [--site docs]

Media files are expected in <site>/audio and <site>/img (written there by tts.py and fotos.py).
A place without a recording or a photo is still built; the app shows it as pending.
"""
import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

SIDES = {"links", "rechts", "voraus", "zufuss"}
VOICES = {"Kore", "Charon"}
# Word limits (min, max) keyed by the intro flag. Speaking rate is about 127 words per minute.
WORD_LIMITS = {False: (110, 270), True: (50, 140)}
DIRECTION_WORD = re.compile(r"\b(links|rechts)\b", re.IGNORECASE)
DASH = re.compile("[—–]")


class ContentError(Exception):
    def __init__(self, problems: list[str]):
        super().__init__("\n".join(problems))
        self.problems = problems


def load_content(inhalt: Path) -> tuple[list[dict], list[dict]]:
    """Reads places and tours, attaches each spoken text as place["text"], reports all problems at once."""
    places = json.loads((inhalt / "orte.json").read_text(encoding="utf-8"))
    tours = json.loads((inhalt / "touren.json").read_text(encoding="utf-8"))
    problems: list[str] = []
    seen: set[str] = set()
    for place in places:
        pid = place["id"]
        if pid in seen:
            problems.append(f"Ort {pid}: ID doppelt")
        seen.add(pid)
        if place.get("voice") not in VOICES:
            problems.append(f"Ort {pid}: unbekannte Stimme {place.get('voice')}")
        name = f"{pid}.txt"
        path = inhalt / "texte" / name
        if not path.exists():
            problems.append(f"{name} fehlt")
            place["text"] = ""
            continue
        text = path.read_text(encoding="utf-8").strip()
        place["text"] = text
        words = len(text.split())
        low, high = WORD_LIMITS[bool(place.get("intro"))]
        if not low <= words <= high:
            problems.append(f"{name}: {words} Wörter, erlaubt sind {low} bis {high}")
        if DIRECTION_WORD.search(text):
            problems.append(f"{name}: Richtungswort links oder rechts im gesprochenen Text")
        if DASH.search(text):
            problems.append(f"{name}: Gedankenstrich im Text")
    for tour in tours:
        for item in tour["items"]:
            if "place" in item:
                if item["place"] not in seen:
                    problems.append(f"Tour {tour['id']}: unbekannter Ort {item['place']}")
                if item.get("side") not in SIDES:
                    problems.append(f"Tour {tour['id']}, Ort {item['place']}: ungültige Seite {item.get('side')}")
            elif "note" not in item:
                problems.append(f"Tour {tour['id']}: Eintrag ohne Ort und ohne Hinweis")
    if problems:
        raise ContentError(problems)
    return places, tours


EMPTY_MAP = {"water": [], "parks": [], "labels": [], "tours": {}}


def media_ref(site: Path, rel: str) -> str | None:
    """Path with a content hash, so a re-recorded file gets a new address. None if the file is missing."""
    path = site / rel
    if not path.exists():
        return None
    return f"{rel}?h={hashlib.sha1(path.read_bytes()).hexdigest()[:8]}"


def mp3_seconds(path: Path) -> int:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
        check=True, capture_output=True, text=True,
    ).stdout
    return round(float(out.strip()))


def build(inhalt: Path, app: Path, site: Path) -> dict:
    places, tours = load_content(inhalt)
    site.mkdir(parents=True, exist_ok=True)
    shutil.copytree(app, site, dirs_exist_ok=True)

    out_places = []
    media_bytes = 0
    for place in places:
        pid = place["id"]
        refs = {
            "audio": media_ref(site, f"audio/{pid}.mp3"),
            "image": media_ref(site, f"img/{pid}.jpg"),
            "thumb": media_ref(site, f"img/{pid}_k.jpg"),
        }
        for ref in refs.values():
            if ref:
                media_bytes += (site / ref.split("?")[0]).stat().st_size
        photo = place.get("photo")
        out_places.append({
            "id": pid,
            "title": place["title"],
            "text": place["text"],
            "intro": bool(place.get("intro")),
            "short": place.get("short") or place["title"],
            "lat": place.get("lat"),
            "lon": place.get("lon"),
            "audio": refs["audio"],
            "seconds": mp3_seconds(site / "audio" / f"{pid}.mp3") if refs["audio"] else None,
            "image": refs["image"],
            "thumb": refs["thumb"],
            "credit": ({"author": photo["author"], "license": photo["license"], "url": photo["url"]}
                       if refs["image"] and photo else None),
        })
    out_tours = [{key: tour[key] for key in ("id", "title", "badge", "from", "to", "minutes", "items")}
                 for tour in tours]

    places_json = json.dumps(out_places, ensure_ascii=False, indent=1)
    tours_json = json.dumps(out_tours, ensure_ascii=False, indent=1)
    map_file = inhalt / "karte.json"  # written by tools/karte.py
    map_json = (map_file.read_text(encoding="utf-8").strip() if map_file.exists()
                else json.dumps(EMPTY_MAP))
    digest = hashlib.sha1()
    for path in sorted(p for p in app.rglob("*") if p.is_file()):
        digest.update(path.relative_to(app).as_posix().encode())
        digest.update(path.read_bytes())
    digest.update(places_json.encode())
    digest.update(tours_json.encode())
    digest.update(map_json.encode())
    version = digest.hexdigest()[:12]

    data = site / "data"
    data.mkdir(exist_ok=True)
    (data / "places.json").write_text(places_json + "\n", encoding="utf-8")
    (data / "tours.json").write_text(tours_json + "\n", encoding="utf-8")
    (data / "map.json").write_text(map_json + "\n", encoding="utf-8")
    (data / "meta.json").write_text(json.dumps({"version": version, "mediaBytes": media_bytes}) + "\n", encoding="utf-8")

    worker = site / "sw.js"
    if worker.exists():
        worker.write_text(worker.read_text(encoding="utf-8").replace("__VERSION__", version), encoding="utf-8")

    return {
        "places": len(out_places),
        "withAudio": sum(1 for p in out_places if p["audio"]),
        "withImage": sum(1 for p in out_places if p["image"]),
        "version": version,
    }


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser()
    parser.add_argument("--inhalt", type=Path, default=root / "inhalt")
    parser.add_argument("--app", type=Path, default=root / "app")
    parser.add_argument("--site", type=Path, default=root / "docs")
    args = parser.parse_args()
    try:
        info = build(args.inhalt, args.app, args.site)
    except ContentError as err:
        print("Der Inhalt hat Fehler:", file=sys.stderr)
        for problem in err.problems:
            print("  " + problem, file=sys.stderr)
        return 1
    print(f"Gebaut nach {args.site}: {info['places']} Orte, {info['withAudio']} mit Aufnahme, "
          f"{info['withImage']} mit Foto, Version {info['version']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
