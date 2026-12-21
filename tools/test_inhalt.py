"""Checks the real content in inhalt/: rules that tools/build.py does not enforce for the test fixture."""
import unittest
from pathlib import Path

import build

INHALT = Path(__file__).resolve().parent.parent / "inhalt"
SEARCH_TASK_WITHIN = 60  # words after the spoken title


class RealContent(unittest.TestCase):
    def setUp(self):
        self.places, self.tours = build.load_content(INHALT)

    def test_every_text_starts_with_a_spoken_title_sentence(self):
        for place in self.places:
            lines = place["text"].split("\n")
            with self.subTest(place=place["id"]):
                self.assertTrue(lines[0].endswith("."), lines[0])
                self.assertEqual(lines[1], "", "Leerzeile nach dem Titel fehlt")

    def test_search_task_comes_early(self):
        for place in self.places:
            if place.get("intro"):
                continue
            body = place["text"].split("\n", 1)[1].split()
            with self.subTest(place=place["id"]):
                self.assertIn("Suchauftrag", " ".join(body[:SEARCH_TASK_WITHIN]))

    def test_every_place_names_its_sources(self):
        for place in self.places:
            if place.get("intro"):
                continue
            with self.subTest(place=place["id"]):
                self.assertTrue(place.get("sources"), "keine Quelle")
                for url in place["sources"]:
                    self.assertTrue(url.startswith(("https://", "http://")), url)

    def test_voices_alternate(self):
        for first, second in zip(self.places, self.places[1:]):
            with self.subTest(place=second["id"]):
                self.assertNotEqual(first["voice"], second["voice"])

    def test_every_place_is_on_a_tour(self):
        used = {item["place"] for tour in self.tours for item in tour["items"] if "place" in item}
        self.assertEqual({place["id"] for place in self.places}, used)


if __name__ == "__main__":
    unittest.main()
