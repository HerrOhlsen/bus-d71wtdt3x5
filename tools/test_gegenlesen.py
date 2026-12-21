import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import build  # noqa: E402
import gegenlesen  # noqa: E402

FIXTURE = ROOT / "tests" / "fixture" / "inhalt"


class RenderTest(unittest.TestCase):
    def setUp(self):
        self.places, self.tours = build.load_content(FIXTURE)
        self.texts = {p["id"]: p["text"] for p in self.places}
        self.html = gegenlesen.render(self.tours[0], self.places, self.texts)

    def test_every_place_once_with_passt_preselected(self):
        self.assertEqual(self.html.count('value="ok" checked'), 3)  # tour eins: a, c, d
        for title in ["Ort A", "Ort C", "Burg D"]:
            self.assertIn(title, self.html)

    def test_no_dashes_and_real_umlauts(self):
        self.assertNotRegex(self.html, "[—–]")
        self.assertIn("Rückmeldung", self.html)

    def test_shows_word_count_duration_and_sources(self):
        self.assertIn("119 Wörter", self.html)
        self.assertIn("etwa 0:56", self.html)  # 119 words at 127 words per minute
        self.assertIn('href="https://example.org/a"', self.html)

    def test_shows_side_and_notes_in_tour_order(self):
        self.assertIn("links schauen", self.html)
        self.assertLess(self.html.index("Ort C"), self.html.index("Haltestelle Mitte: hier aussteigen"))
        self.assertLess(self.html.index("Haltestelle Mitte: hier aussteigen"), self.html.index("Burg D"))

    def test_text_is_split_into_paragraphs_and_escaped(self):
        texts = dict(self.texts, a="Ort A.\n\nErster <b>Absatz</b>.\n\nZweiter Absatz.")
        html = gegenlesen.render(self.tours[0], self.places, texts)
        self.assertIn("<p>Erster &lt;b&gt;Absatz&lt;/b&gt;.</p>", html)
        self.assertIn("<p>Zweiter Absatz.</p>", html)

    def test_places_reviewed_in_an_earlier_tour_get_no_buttons(self):
        html = gegenlesen.render(self.tours[1], self.places, self.texts, skip={"c"})
        self.assertEqual(html.count('value="ok" checked'), 1)  # only b
        self.assertIn("Ort C", html)
        self.assertIn("schon gegengelesen", html)

    def test_earlier_places_lists_places_of_tours_before(self):
        self.assertEqual(gegenlesen.earlier_places(self.tours, "eins"), set())
        self.assertEqual(gegenlesen.earlier_places(self.tours, "zwei"), {"a", "c", "d"})


if __name__ == "__main__":
    unittest.main()
