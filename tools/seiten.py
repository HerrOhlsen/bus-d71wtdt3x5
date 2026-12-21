"""Suggests on which side of the bus each place lies, from TfL route geometry.

Usage: python3 tools/seiten.py

Prints, for every place of every tour that has coordinates, the suggested side and the distance to the
route next to the value in inhalt/touren.json. It changes no file: "voraus" and "zufuss" are judgement
calls that stay with the author.
"""
import json
import math
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "tools" / "cache"
METRES_PER_DEGREE = 111_320


def _to_metres(point: tuple[float, float], origin: tuple[float, float]) -> tuple[float, float]:
    """Local flat projection: x east, y north, good enough over a few kilometres."""
    lat, lon = point
    lat0, lon0 = origin
    return ((lon - lon0) * math.cos(math.radians(lat0)) * METRES_PER_DEGREE, (lat - lat0) * METRES_PER_DEGREE)


def side_of(route: list[tuple[float, float]], point: tuple[float, float]) -> tuple[str, float]:
    """Side ("links" or "rechts") of the point seen in travel direction at the nearest route segment,
    and its distance to that segment in metres. Points are (lat, lon)."""
    px, py = _to_metres(point, route[0])
    best: tuple[float, float] | None = None  # (distance, cross product)
    for start, end in zip(route, route[1:]):
        ax, ay = _to_metres(start, route[0])
        bx, by = _to_metres(end, route[0])
        dx, dy = bx - ax, by - ay
        length_sq = dx * dx + dy * dy
        if length_sq == 0:
            continue
        t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / length_sq))
        distance = math.hypot(px - (ax + t * dx), py - (ay + t * dy))
        if best is None or distance < best[0]:
            best = (distance, dx * (py - ay) - dy * (px - ax))
    if best is None:
        raise ValueError("Strecke braucht mindestens zwei verschiedene Punkte")
    return ("links" if best[1] > 0 else "rechts", best[0])


def _norm(name: str) -> str:
    return " ".join(name.split()).lower()


def leg_route(data: dict, from_stop: str, to_stop: str) -> list[tuple[float, float]]:
    """Cuts the TfL line geometry down to the part between two stops. Returns (lat, lon) points."""
    line = [(lat, lon) for lon, lat in json.loads(data["lineStrings"][0])[0]]
    stops = data["stopPointSequences"][0]["stopPoint"]

    def nearest_index(stop_name: str) -> int:
        for stop in stops:
            if _norm(stop["name"]).startswith(_norm(stop_name)):
                here = (stop["lat"], stop["lon"])
                return min(range(len(line)), key=lambda i: math.dist(_to_metres(line[i], here), (0.0, 0.0)))
        raise ValueError(f"Haltestelle nicht in der Linie: {stop_name}")

    first, last = nearest_index(from_stop), nearest_index(to_stop)
    return line[first:last + 1]


def fetch_leg(leg: dict) -> dict:
    CACHE.mkdir(parents=True, exist_ok=True)
    cached = CACHE / f"line_{leg['line']}_{leg['direction']}.json"
    if not cached.exists():
        url = f"https://api.tfl.gov.uk/Line/{leg['line']}/Route/Sequence/{leg['direction']}"
        request = urllib.request.Request(url, headers={"User-Agent": "busguide-build/1.0"})
        cached.write_bytes(urllib.request.urlopen(request, timeout=30).read())
    return json.loads(cached.read_text(encoding="utf-8"))


def main() -> int:
    places = {p["id"]: p for p in json.loads((ROOT / "inhalt" / "orte.json").read_text(encoding="utf-8"))}
    tours = json.loads((ROOT / "inhalt" / "touren.json").read_text(encoding="utf-8"))
    for tour in tours:
        route: list[tuple[float, float]] = []
        for leg in tour.get("legs", []):
            route += leg_route(fetch_leg(leg), leg["fromStop"], leg["toStop"])
        print(f"\n{tour['title']} ({len(route)} Streckenpunkte)")
        if len(route) < 2:
            print("  keine Strecke hinterlegt")
            continue
        for item in tour["items"]:
            place = places.get(item.get("place", ""))
            if not place or place.get("lat") is None:
                continue
            side, distance = side_of(route, (place["lat"], place["lon"]))
            flag = "" if item["side"] in (side, "voraus", "zufuss") else "   <-- weicht ab"
            print(f"  {place['id']:<12} eingetragen: {item['side']:<7} Vorschlag: {side:<6} Abstand: {distance:4.0f} m{flag}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
