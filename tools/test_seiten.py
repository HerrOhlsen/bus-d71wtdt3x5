import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import seiten  # noqa: E402

ROUTE = [(51.50, -0.12), (51.51, -0.12)]  # heading north


def tfl(points, stops):
    """Minimal stand-in for a TfL Route/Sequence answer: points as (lat, lon), stops as (name, lat, lon)."""
    return {
        "lineStrings": [json.dumps([[[lon, lat] for lat, lon in points]])],
        "stopPointSequences": [{"stopPoint": [{"name": n, "lat": lat, "lon": lon} for n, lat, lon in stops]}],
    }


class SideOfTest(unittest.TestCase):
    def test_east_of_northbound_route_is_right(self):
        self.assertEqual(seiten.side_of(ROUTE, (51.505, -0.119))[0], "rechts")

    def test_west_is_left(self):
        self.assertEqual(seiten.side_of(ROUTE, (51.505, -0.121))[0], "links")

    def test_reversed_route_flips(self):
        self.assertEqual(seiten.side_of(ROUTE[::-1], (51.505, -0.119))[0], "links")

    def test_distance_in_metres(self):
        # 0.001 degrees of longitude at 51.5 N is about 69 m
        self.assertAlmostEqual(seiten.side_of(ROUTE, (51.505, -0.119))[1], 69, delta=5)

    def test_uses_the_nearest_segment_on_a_bend(self):
        # north, then east: a point south of the eastbound part is on the right
        bend = [(51.50, -0.12), (51.51, -0.12), (51.51, -0.10)]
        self.assertEqual(seiten.side_of(bend, (51.509, -0.11))[0], "rechts")
        self.assertEqual(seiten.side_of(bend, (51.511, -0.11))[0], "links")


class LegRouteTest(unittest.TestCase):
    def test_cuts_line_between_two_stops(self):
        points = [(51.50 + i * 0.001, -0.12) for i in range(11)]
        data = tfl(points, [("Anfang", 51.500, -0.12), ("Mitte  / Platz", 51.503, -0.12), ("Ende", 51.508, -0.12)])
        route = seiten.leg_route(data, "Mitte / Platz", "Ende")
        self.assertEqual(route[0], (51.503, -0.12))
        self.assertEqual(route[-1], (51.508, -0.12))
        self.assertEqual(len(route), 6)

    def test_unknown_stop_raises_with_name(self):
        data = tfl([(51.5, -0.12), (51.51, -0.12)], [("Anfang", 51.5, -0.12)])
        with self.assertRaisesRegex(ValueError, "Gibtsnicht"):
            seiten.leg_route(data, "Anfang", "Gibtsnicht")


if __name__ == "__main__":
    unittest.main()
