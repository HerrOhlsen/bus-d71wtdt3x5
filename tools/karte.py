"""Draws up the data for the route map: bus lines, walks, the river and the parks.

Usage: python3 tools/karte.py

Writes inhalt/karte.json. The bus lines come from the TfL route geometry (as in seiten.py), water and parks
from OpenStreetMap through the Overpass API. Both answers are kept in tools/cache/, so a second run needs no
network. Map data: (c) OpenStreetMap contributors, ODbL; the app names them on its credits page.
"""
import json
import math
import sys
import urllib.parse
import urllib.request
from pathlib import Path

import seiten

ROOT = Path(__file__).resolve().parent.parent
OVERPASS = "https://overpass-api.de/api/interpreter"
USER_AGENT = "busguide-build/1.0"
MARGIN = (0.006, 0.010)        # degrees of latitude and longitude around all places, roughly 670 m each
MIN_PARK, MIN_WATER, MIN_NAMED = 15_000, 10_000, 150_000  # square metres
LINE_TOLERANCE, SHAPE_TOLERANCE = 4, 6                    # metres

Point = tuple[float, float]  # (lat, lon)


def _xy(point: Point, origin: Point) -> Point:
    return seiten._to_metres(point, origin)


def simplify(line: list[Point], tolerance: float) -> list[Point]:
    """Douglas-Peucker: drops every point that lies closer than tolerance (metres) to the simplified line."""
    if len(line) < 3:
        return list(line)
    origin = line[0]
    ax, ay = _xy(line[0], origin)
    bx, by = _xy(line[-1], origin)
    dx, dy = bx - ax, by - ay
    length = math.hypot(dx, dy)
    far, at = 0.0, 0
    for i in range(1, len(line) - 1):
        px, py = _xy(line[i], origin)
        off = abs(dx * (py - ay) - dy * (px - ax)) / length if length else math.hypot(px - ax, py - ay)
        if off > far:
            far, at = off, i
    if far <= tolerance:
        return [line[0], line[-1]]
    return simplify(line[:at + 1], tolerance)[:-1] + simplify(line[at:], tolerance)


def join_rings(pieces: list[list[Point]]) -> list[list[Point]]:
    """Joins the ways of an OSM multipolygon, given in any order and direction, into closed rings."""
    left = [list(piece) for piece in pieces if len(piece) > 1]
    rings = []
    while left:
        ring = left.pop(0)
        while ring[0] != ring[-1]:
            for i, piece in enumerate(left):
                if piece[0] == ring[-1]:
                    ring += piece[1:]
                elif piece[-1] == ring[-1]:
                    ring += piece[-2::-1]
                else:
                    continue
                del left[i]
                break
            else:
                break  # a loose end: nothing continues this ring
        if ring[0] == ring[-1] and len(ring) > 3:
            rings.append(ring)
    return rings


def clip(ring: list[Point], box: tuple[float, float, float, float]) -> list[Point]:
    """Cuts a closed ring down to the box (south, west, north, east). Sutherland-Hodgman."""
    south, west, north, east = box
    edges = ((0, south, 1), (0, north, -1), (1, west, 1), (1, east, -1))  # axis, limit, sign of "inside"
    points = ring[:-1] if ring and ring[0] == ring[-1] else list(ring)
    for axis, limit, sign in edges:
        out = []
        for i, cur in enumerate(points):
            prev = points[i - 1]
            cur_in, prev_in = (cur[axis] - limit) * sign >= 0, (prev[axis] - limit) * sign >= 0
            if cur_in != prev_in:
                t = (limit - prev[axis]) / (cur[axis] - prev[axis])
                cross = [prev[0] + t * (cur[0] - prev[0]), prev[1] + t * (cur[1] - prev[1])]
                cross[axis] = limit
                out.append(tuple(cross))
            if cur_in:
                out.append(cur)
        points = out
        if not points:
            return []
    return points + [points[0]]


def _shoelace(ring: list[Point]) -> tuple[float, float, float]:
    """Signed area in square metres and the centre in metres, both relative to the first point."""
    pts = [_xy(point, ring[0]) for point in ring]
    twice = cx = cy = 0.0
    for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
        cross = x1 * y2 - x2 * y1
        twice += cross
        cx += (x1 + x2) * cross
        cy += (y1 + y2) * cross
    return twice / 2, cx, cy


def area(ring: list[Point]) -> float:
    return abs(_shoelace(ring)[0])


def centre(ring: list[Point]) -> Point:
    """The centre of gravity of a closed ring."""
    signed, cx, cy = _shoelace(ring)
    x, y = cx / (6 * signed), cy / (6 * signed)
    lat0, lon0 = ring[0]
    return (lat0 + y / seiten.METRES_PER_DEGREE,
            lon0 + x / (seiten.METRES_PER_DEGREE * math.cos(math.radians(lat0))))


def _rounded(line: list[Point]) -> list[list[float]]:
    out: list[list[float]] = []
    for lat, lon in line:
        point = [round(lat, 5), round(lon, 5)]
        if not out or out[-1] != point:
            out.append(point)
    return out


def _element_rings(element: dict) -> list[list[Point]]:
    def points(geometry):
        return [(g["lat"], g["lon"]) for g in geometry]
    if element["type"] == "way":
        return join_rings([points(element.get("geometry", []))])
    return join_rings([points(m["geometry"]) for m in element.get("members", [])
                       if m.get("type") == "way" and m.get("role") == "outer" and m.get("geometry")])


def _park_name(name: str) -> str:
    return name.removeprefix("The ").replace("St. ", "St ")


def shapes(osm: dict, box: tuple[float, float, float, float]) -> dict:
    """Water, parks and labels inside the box, from an Overpass answer with geometry."""
    south, west, north, east = box
    water, parks, labels = [], [], []
    river_piece: list[Point] = []
    middle = (west + east) / 2
    band = (south, middle - (east - west) / 10, north, middle + (east - west) / 10)
    for element in osm["elements"]:
        tags = element.get("tags", {})
        park = tags.get("leisure") == "park"
        for ring in _element_rings(element):
            cut = clip(ring, box)
            if len(cut) < 4 or area(cut) < (MIN_PARK if park else MIN_WATER):
                continue
            slim = simplify(cut[:-1], SHAPE_TOLERANCE) + [cut[0]]
            (parks if park else water).append(_rounded(slim))
            if park and tags.get("name") and area(cut) >= MIN_NAMED:
                labels.append({"text": _park_name(tags["name"]), "at": _rounded([centre(cut)])[0]})
            if tags.get("water") == "river":
                piece = clip(cut, band)
                if len(piece) > 3 and (not river_piece or area(piece) > area(river_piece)):
                    river_piece = piece
    if river_piece:
        labels.append({"text": "Themse", "at": _rounded([centre(river_piece)])[0]})
    return {"water": water, "parks": parks, "labels": labels}


def tour_lines(tour: dict, places: dict, leg_line) -> dict:
    """The bus legs of a tour as simplified lines, and the walks before the first and after the last stop."""
    bus = [simplify(leg_line(leg), LINE_TOLERANCE) for leg in tour.get("legs", [])]
    bus = [line for line in bus if len(line) > 1]

    def spot(item):
        place = places.get(item.get("place", ""))
        if not place or place.get("intro") or place.get("lat") is None:
            return None
        return (place["lat"], place["lon"])

    riding = [i for i, item in enumerate(tour["items"]) if "place" in item and item.get("side") != "zufuss"]
    first, last = (riding[0], riding[-1]) if riding else (len(tour["items"]), -1)
    before = [p for p in map(spot, tour["items"][:first]) if p]
    after = [p for p in map(spot, tour["items"][last + 1:]) if p]
    walks = [before + bus[0][:1] if bus else before, (bus[-1][-1:] if bus else []) + after]
    return {"bus": [_rounded(line) for line in bus], "walk": [_rounded(line) for line in walks if len(line) > 1]}


def fetch_osm(box: tuple[float, float, float, float]) -> dict:
    cached = seiten.CACHE / "osm.json"
    if not cached.exists():
        b = ",".join(f"{v:.5f}" for v in box)
        query = (f'[out:json][timeout:90];(way["natural"="water"]({b});relation["natural"="water"]({b});'
                 f'way["leisure"="park"]({b});relation["leisure"="park"]({b}););out geom;')
        request = urllib.request.Request(OVERPASS, data=urllib.parse.urlencode({"data": query}).encode(),
                                         headers={"User-Agent": USER_AGENT})
        seiten.CACHE.mkdir(parents=True, exist_ok=True)
        cached.write_bytes(urllib.request.urlopen(request, timeout=120).read())
    return json.loads(cached.read_text(encoding="utf-8"))


def main() -> int:
    inhalt = ROOT / "inhalt"
    places = {p["id"]: p for p in json.loads((inhalt / "orte.json").read_text(encoding="utf-8"))}
    tours = json.loads((inhalt / "touren.json").read_text(encoding="utf-8"))
    spots = [(p["lat"], p["lon"]) for p in places.values() if p.get("lat") is not None]
    box = (min(lat for lat, _ in spots) - MARGIN[0], min(lon for _, lon in spots) - MARGIN[1],
           max(lat for lat, _ in spots) + MARGIN[0], max(lon for _, lon in spots) + MARGIN[1])
    box = tuple(round(v, 5) for v in box)
    out = {"box": list(box), **shapes(fetch_osm(box), box), "tours": {
        tour["id"]: tour_lines(tour, places,
                               lambda leg: seiten.leg_route(seiten.fetch_leg(leg), leg["fromStop"], leg["toStop"]))
        for tour in tours}}
    target = inhalt / "karte.json"
    target.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"{target}: {target.stat().st_size / 1000:.0f} kB, {len(out['water'])} Wasserflächen, "
          f"{len(out['parks'])} Parks, Beschriftung: {', '.join(label['text'] for label in out['labels'])}")
    for tour_id, lines in out["tours"].items():
        print(f"  {tour_id}: {[len(line) for line in lines['bus']]} Buspunkte, {len(lines['walk'])} Fußwege")
    return 0


if __name__ == "__main__":
    sys.exit(main())
