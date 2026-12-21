import unittest

import karte

# About 111 m per 0.001 degree of latitude; at 51.5 north about 69 m per 0.001 degree of longitude.
BOX = (51.500, -0.130, 51.510, -0.110)  # south, west, north, east


class Simplify(unittest.TestCase):
    def test_points_on_a_straight_line_go(self):
        line = [(51.5, -0.12), (51.5, -0.119), (51.5, -0.118), (51.5, -0.117)]
        self.assertEqual(karte.simplify(line, 5), [(51.5, -0.12), (51.5, -0.117)])

    def test_a_corner_stays(self):
        line = [(51.5, -0.12), (51.5, -0.119), (51.501, -0.119)]
        self.assertEqual(karte.simplify(line, 5), line)

    def test_a_small_wiggle_goes_a_large_one_stays(self):
        small = [(51.5, -0.12), (51.50002, -0.119), (51.5, -0.118)]   # about 2 m off the line
        large = [(51.5, -0.12), (51.5002, -0.119), (51.5, -0.118)]    # about 22 m off the line
        self.assertEqual(len(karte.simplify(small, 5)), 2)
        self.assertEqual(len(karte.simplify(large, 5)), 3)


class Rings(unittest.TestCase):
    def test_pieces_in_any_order_and_direction_make_one_ring(self):
        a, b, c, d = (0.0, 0.0), (0.0, 1.0), (1.0, 1.0), (1.0, 0.0)
        rings = karte.join_rings([[a, b], [d, c], [c, b], [d, a]])
        self.assertEqual(len(rings), 1)
        self.assertEqual(rings[0][0], rings[0][-1])
        self.assertEqual(set(rings[0]), {a, b, c, d})

    def test_closed_piece_is_its_own_ring_and_loose_ends_are_dropped(self):
        square = [(0.0, 0.0), (0.0, 1.0), (1.0, 1.0), (0.0, 0.0)]
        rings = karte.join_rings([square, [(5.0, 5.0), (6.0, 6.0)]])
        self.assertEqual(rings, [square])


class Clip(unittest.TestCase):
    def test_a_shape_inside_stays_as_it_is(self):
        ring = [(51.502, -0.125), (51.502, -0.120), (51.505, -0.120), (51.505, -0.125), (51.502, -0.125)]
        self.assertEqual(karte.clip(ring, BOX), ring)

    def test_a_shape_reaching_out_is_cut_at_the_edge(self):
        ring = [(51.502, -0.125), (51.502, -0.090), (51.505, -0.090), (51.505, -0.125), (51.502, -0.125)]
        cut = karte.clip(ring, BOX)
        self.assertEqual(max(lon for _, lon in cut), -0.110)
        self.assertEqual(cut[0], cut[-1])

    def test_a_shape_outside_disappears(self):
        ring = [(51.6, 0.1), (51.6, 0.2), (51.7, 0.2), (51.6, 0.1)]
        self.assertEqual(karte.clip(ring, BOX), [])


class Measures(unittest.TestCase):
    def test_area_in_square_metres(self):
        ring = [(51.5, -0.12), (51.5, -0.119), (51.501, -0.119), (51.501, -0.12), (51.5, -0.12)]
        self.assertAlmostEqual(karte.area(ring), 111.32 * 69.3, delta=40)

    def test_centre_of_a_rectangle(self):
        ring = [(51.5, -0.12), (51.5, -0.118), (51.502, -0.118), (51.502, -0.12), (51.5, -0.12)]
        lat, lon = karte.centre(ring)
        self.assertAlmostEqual(lat, 51.501, places=5)
        self.assertAlmostEqual(lon, -0.119, places=5)


def way(kind, name, points, **more):
    tags = {"leisure": "park"} if kind == "park" else {"natural": "water", **more}
    if name:
        tags["name"] = name
    return {"type": "way", "tags": tags, "geometry": [{"lat": lat, "lon": lon} for lat, lon in points]}


def rect(south, west, north, east):
    return [(south, west), (south, east), (north, east), (north, west), (south, west)]


class Shapes(unittest.TestCase):
    def setUp(self):
        river_pieces = [[(51.503, -0.200), (51.503, -0.050)], [(51.503, -0.050), (51.505, -0.050)],
                        [(51.505, -0.050), (51.505, -0.200)], [(51.505, -0.200), (51.503, -0.200)]]
        river = {"type": "relation", "tags": {"natural": "water", "water": "river"}, "members": [
            {"type": "way", "role": "outer", "geometry": [{"lat": lat, "lon": lon} for lat, lon in piece]}
            for piece in river_pieces]}
        self.osm = {"elements": [
            river,
            way("park", "The Green Park", rect(51.506, -0.128, 51.509, -0.120)),   # about 330 m x 550 m
            way("park", "Pocket Park", rect(51.5010, -0.1290, 51.5012, -0.1287)),   # about 20 m x 20 m
            way("water", "Puddle", rect(51.5015, -0.1290, 51.5016, -0.1289)),
        ]}
        self.shapes = karte.shapes(self.osm, BOX)

    def test_river_is_joined_and_cut_to_the_box(self):
        self.assertEqual(len(self.shapes["water"]), 1)
        lons = [lon for _, lon in self.shapes["water"][0]]
        self.assertEqual((min(lons), max(lons)), (-0.130, -0.110))

    def test_small_parks_and_puddles_are_left_out(self):
        self.assertEqual(len(self.shapes["parks"]), 1)

    def test_labels_name_the_river_in_german_and_the_large_parks(self):
        labels = {label["text"]: label["at"] for label in self.shapes["labels"]}
        self.assertEqual(set(labels), {"Themse", "Green Park"})
        lat, lon = labels["Themse"]
        self.assertTrue(51.503 < lat < 51.505 and -0.130 < lon < -0.110)

    def test_coordinates_are_rounded_to_about_a_metre(self):
        for ring in self.shapes["water"] + self.shapes["parks"]:
            for lat, lon in ring:
                self.assertEqual((lat, lon), (round(lat, 5), round(lon, 5)))


class TourLines(unittest.TestCase):
    def setUp(self):
        self.places = {
            "start": {"id": "start", "intro": True, "lat": None, "lon": None},
            "w1": {"id": "w1", "intro": False, "lat": 51.5010, "lon": -0.1200},
            "w2": {"id": "w2", "intro": False, "lat": 51.5020, "lon": -0.1200},
            "b1": {"id": "b1", "intro": False, "lat": 51.5040, "lon": -0.1190},
            "w3": {"id": "w3", "intro": False, "lat": 51.5060, "lon": -0.1150},
        }
        self.tour = {"id": "t", "legs": [{"line": "1"}, {"line": "2"}], "items": [
            {"place": "start", "side": "zufuss"}, {"place": "w1", "side": "zufuss"}, {"place": "w2", "side": "zufuss"},
            {"note": "Einsteigen"}, {"place": "b1", "side": "links"}, {"note": "Aussteigen"},
            {"place": "w3", "side": "zufuss"}]}
        legs = {"1": [(51.5030, -0.1200), (51.5040, -0.1200), (51.5050, -0.1200)],
                "2": [(51.5050, -0.1200), (51.5050, -0.1180), (51.5050, -0.1160)]}
        self.lines = karte.tour_lines(self.tour, self.places, lambda leg: legs[leg["line"]])

    def test_every_bus_leg_is_one_simplified_line(self):
        self.assertEqual(self.lines["bus"], [[[51.503, -0.12], [51.505, -0.12]], [[51.505, -0.12], [51.505, -0.116]]])

    def test_walks_lead_to_the_first_stop_and_on_from_the_last(self):
        self.assertEqual(self.lines["walk"], [
            [[51.501, -0.12], [51.502, -0.12], [51.503, -0.12]],
            [[51.505, -0.116], [51.506, -0.115]]])


if __name__ == "__main__":
    unittest.main()
