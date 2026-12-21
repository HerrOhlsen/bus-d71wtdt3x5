import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "tests"))

import build  # noqa: E402
import make_fixture  # noqa: E402

FIXTURE = ROOT / "tests" / "fixture" / "inhalt"
APP = ROOT / "tests" / "fixture" / "app"


class TempCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)

    def copy_fixture(self) -> Path:
        target = self.tmp / "inhalt"
        shutil.copytree(FIXTURE, target)
        return target


class LoadContentTest(TempCase):
    def test_fixture_loads(self):
        places, tours = build.load_content(FIXTURE)
        self.assertEqual([p["id"] for p in places], ["a", "b", "c", "d"])
        self.assertEqual([t["id"] for t in tours], ["eins", "zwei"])

    def test_text_is_attached_to_place(self):
        places, _ = build.load_content(FIXTURE)
        self.assertTrue(places[0]["text"].startswith("Ort A."))

    def test_collects_all_problems(self):
        broken = self.copy_fixture()
        tours = json.loads((broken / "touren.json").read_text(encoding="utf-8"))
        tours[0]["items"][0]["place"] = "zzz"
        tours[0]["items"][1]["side"] = "oben"
        (broken / "touren.json").write_text(json.dumps(tours), encoding="utf-8")
        places = json.loads((broken / "orte.json").read_text(encoding="utf-8"))
        places.append(dict(places[2]))  # duplicate id "c"
        (broken / "orte.json").write_text(json.dumps(places), encoding="utf-8")
        a = broken / "texte" / "a.txt"
        a.write_text(a.read_text(encoding="utf-8") + " Schau nach links.", encoding="utf-8")
        (broken / "texte" / "b.txt").write_text("Ort B. " + "Wort " * 18, encoding="utf-8")
        with self.assertRaises(build.ContentError) as ctx:
            build.load_content(broken)
        text = "\n".join(ctx.exception.problems)
        for needle in ["zzz", "oben", "a.txt", "b.txt", "doppelt"]:
            self.assertIn(needle, text)

    def test_compound_words_with_links_are_allowed(self):
        content = self.copy_fixture()
        a = content / "texte" / "a.txt"
        a.write_text(a.read_text(encoding="utf-8") + " Hier gilt Linksverkehr.", encoding="utf-8")
        build.load_content(content)  # must not raise

    def test_dash_in_text_is_a_problem(self):
        for dash in ["—", "–"]:
            content = self.tmp / ("dash" + str(ord(dash)))
            shutil.copytree(FIXTURE, content)
            c = content / "texte" / "c.txt"
            c.write_text(c.read_text(encoding="utf-8") + f" Ein Satz {dash} mit Strich.", encoding="utf-8")
            with self.assertRaises(build.ContentError) as ctx:
                build.load_content(content)
            self.assertIn("c.txt", "\n".join(ctx.exception.problems))

    def test_missing_text_file_is_a_problem(self):
        content = self.copy_fixture()
        (content / "texte" / "d.txt").unlink()
        with self.assertRaises(build.ContentError) as ctx:
            build.load_content(content)
        self.assertIn("d.txt", "\n".join(ctx.exception.problems))

    def test_unknown_voice_is_a_problem(self):
        content = self.copy_fixture()
        places = json.loads((content / "orte.json").read_text(encoding="utf-8"))
        places[0]["voice"] = "Puck"
        (content / "orte.json").write_text(json.dumps(places), encoding="utf-8")
        with self.assertRaises(build.ContentError) as ctx:
            build.load_content(content)
        self.assertIn("Puck", "\n".join(ctx.exception.problems))


class BuildTest(TempCase):
    def test_media_ref_changes_with_content(self):
        site = self.tmp / "site"
        (site / "audio").mkdir(parents=True)
        f = site / "audio" / "x.mp3"
        f.write_bytes(b"one")
        first = build.media_ref(site, "audio/x.mp3")
        f.write_bytes(b"two")
        second = build.media_ref(site, "audio/x.mp3")
        self.assertRegex(first, r"^audio/x\.mp3\?h=[0-9a-f]{8}$")
        self.assertNotEqual(first, second)
        self.assertIsNone(build.media_ref(site, "audio/missing.mp3"))

    def test_build_writes_site(self):
        site = self.tmp / "site"
        make_fixture.make_media(site)
        info = build.build(FIXTURE, APP, site)
        places = json.loads((site / "data" / "places.json").read_text(encoding="utf-8"))
        self.assertRegex(places[0]["audio"], r"^audio/a\.mp3\?h=[0-9a-f]{8}$")
        self.assertRegex(places[0]["image"], r"^img/a\.jpg\?h=[0-9a-f]{8}$")
        self.assertRegex(places[0]["thumb"], r"^img/a_k\.jpg\?h=[0-9a-f]{8}$")
        self.assertEqual(places[0]["seconds"], 12)
        self.assertEqual(places[0]["credit"], {"author": "Anna Beispiel", "license": "CC BY-SA 4.0",
                                               "url": "https://example.org/File:A.jpg"})
        self.assertIsNone(places[3]["audio"])  # place d has no recording yet
        self.assertIsNone(places[3]["image"])
        self.assertIsNone(places[3]["credit"])
        self.assertTrue(places[1]["intro"])
        self.assertEqual(info["places"], 4)
        self.assertEqual(info["withAudio"], 3)
        self.assertEqual(info["withImage"], 2)
        self.assertNotIn("__VERSION__", (site / "sw.js").read_text(encoding="utf-8"))
        self.assertIn(info["version"], (site / "sw.js").read_text(encoding="utf-8"))

    def test_places_carry_position_and_map_name(self):
        site = self.tmp / "site"
        build.build(FIXTURE, APP, site)
        places = json.loads((site / "data" / "places.json").read_text(encoding="utf-8"))
        self.assertEqual((places[0]["lat"], places[0]["lon"]), (51.505, -0.119))
        self.assertEqual(places[0]["short"], "Ort A")   # no short name given: the title
        self.assertEqual(places[2]["short"], "C kurz")
        self.assertIsNone(places[1]["lat"])

    def test_map_is_copied(self):
        site = self.tmp / "site"
        build.build(FIXTURE, APP, site)
        karte = json.loads((site / "data" / "map.json").read_text(encoding="utf-8"))
        self.assertEqual(karte["labels"][0]["text"], "Testfluss")
        self.assertIn("eins", karte["tours"])

    def test_without_a_map_file_the_map_is_empty(self):
        inhalt = self.copy_fixture()
        (inhalt / "karte.json").unlink()
        site = self.tmp / "site"
        build.build(inhalt, APP, site)
        karte = json.loads((site / "data" / "map.json").read_text(encoding="utf-8"))
        self.assertEqual(karte, {"water": [], "parks": [], "labels": [], "tours": {}})

    def test_version_changes_when_the_map_changes(self):
        inhalt = self.copy_fixture()
        before = build.build(inhalt, APP, self.tmp / "one")["version"]
        file = inhalt / "karte.json"
        file.write_text(file.read_text(encoding="utf-8").replace("Testfluss", "Anderer Fluss"), encoding="utf-8")
        after = build.build(inhalt, APP, self.tmp / "two")["version"]
        self.assertNotEqual(before, after)

    def test_tours_keep_items_and_drop_legs(self):
        site = self.tmp / "site"
        build.build(FIXTURE, APP, site)
        tours = json.loads((site / "data" / "tours.json").read_text(encoding="utf-8"))
        self.assertEqual(tours[0]["items"][0], {"place": "a", "side": "links"})
        self.assertIn("noteBack", tours[0]["items"][2])
        self.assertNotIn("legs", tours[0])

    def test_meta_has_version_and_media_bytes(self):
        site = self.tmp / "site"
        make_fixture.make_media(site)
        info = build.build(FIXTURE, APP, site)
        meta = json.loads((site / "data" / "meta.json").read_text(encoding="utf-8"))
        self.assertEqual(meta["version"], info["version"])
        expected = sum(f.stat().st_size for f in list((site / "audio").iterdir()) + list((site / "img").iterdir()))
        self.assertEqual(meta["mediaBytes"], expected)

    def test_version_changes_when_text_changes(self):
        content = self.copy_fixture()
        first = build.build(content, APP, self.tmp / "s1")["version"]
        a = content / "texte" / "a.txt"
        a.write_text(a.read_text(encoding="utf-8") + " Noch ein Satz.", encoding="utf-8")
        second = build.build(content, APP, self.tmp / "s2")["version"]
        self.assertRegex(first, r"^[0-9a-f]{12}$")
        self.assertNotEqual(first, second)

    def test_build_without_sw_does_not_fail(self):
        app = self.tmp / "app"
        app.mkdir()
        (app / "index.html").write_text("<!doctype html>", encoding="utf-8")
        build.build(FIXTURE, app, self.tmp / "site")
        self.assertTrue((self.tmp / "site" / "index.html").exists())


if __name__ == "__main__":
    unittest.main()
