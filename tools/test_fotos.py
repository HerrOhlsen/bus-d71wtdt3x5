import io
import subprocess
import tempfile
import unittest
import urllib.error

from pathlib import Path

import fotos

API_ANSWER = {"query": {"pages": {"123": {"title": "File:Nelson.jpg", "imageinfo": [{
    "thumburl": "https://upload.wikimedia.org/thumb/Nelson.jpg/960px-Nelson.jpg",
    "descriptionurl": "https://commons.wikimedia.org/wiki/File:Nelson.jpg",
    "extmetadata": {
        "Artist": {"value": '<a href="//commons.wikimedia.org/wiki/User:X" title="User:X">Max &amp; Moritz  Muster</a>'},
        "LicenseShortName": {"value": "CC BY-SA 4.0"},
    },
}]}}}}


class Credit(unittest.TestCase):
    def test_clean_artist_drops_the_note_about_the_first_uploader(self):
        self.assertEqual(fotos.clean_artist("The original uploader was Jamie101 at English Wikipedia."), "Jamie101")

    def test_clean_artist_drops_the_user_prefix_and_stray_spaces(self):
        self.assertEqual(fotos.clean_artist("user: Sokkk y"), "Sokkk y")
        self.assertEqual(fotos.clean_artist("Loco Steve from Bromley , UK"), "Loco Steve from Bromley, UK")

    def test_clean_artist(self):
        self.assertEqual(fotos.clean_artist('<a href="//x">Max Muster</a>'), "Max Muster")

    def test_clean_artist_entities_and_spaces(self):
        self.assertEqual(fotos.clean_artist(" <span>Max &amp; Moritz\n  Muster</span> "), "Max & Moritz Muster")

    def test_license(self):
        for ok in ["CC BY-SA 4.0", "CC BY 2.0", "CC0", "Public domain", "CC BY-SA 3.0 de", "CC0 1.0"]:
            self.assertTrue(fotos.license_ok(ok), ok)
        for bad in ["Fair use", "", "CC BY-NC 2.0", "CC BY-ND 2.0", "CC BY-NC-SA 4.0", "Copyrighted free use"]:
            self.assertFalse(fotos.license_ok(bad), bad)

    def test_credit_from_the_api_answer(self):
        self.assertEqual(fotos.credit(API_ANSWER), {
            "author": "Max & Moritz Muster", "license": "CC BY-SA 4.0",
            "url": "https://commons.wikimedia.org/wiki/File:Nelson.jpg",
            "download": "https://upload.wikimedia.org/thumb/Nelson.jpg/960px-Nelson.jpg",
        })

    def test_missing_file_is_an_error(self):
        with self.assertRaises(fotos.PhotoError):
            fotos.credit({"query": {"pages": {"-1": {"title": "File:Nix.jpg", "missing": ""}}}})

    def test_missing_author_only_passes_without_attribution_duty(self):
        def answer(license_name):
            return {"query": {"pages": {"1": {"imageinfo": [{
                "thumburl": "https://x/y.jpg", "descriptionurl": "https://x/File:y.jpg",
                "extmetadata": {"LicenseShortName": {"value": license_name}}}]}}}}
        self.assertEqual(fotos.credit(answer("Public domain"))["author"], "Unbekannt")
        with self.assertRaises(fotos.PhotoError):
            fotos.credit(answer("CC BY 4.0"))

    def test_forbidden_license_is_an_error(self):
        answer = {"query": {"pages": {"1": {"imageinfo": [{
            "thumburl": "https://x/y.jpg", "descriptionurl": "https://x/File:y.jpg",
            "extmetadata": {"Artist": {"value": "A"}, "LicenseShortName": {"value": "CC BY-NC 2.0"}}}]}}}}
        with self.assertRaises(fotos.PhotoError):
            fotos.credit(answer)


class Thumbnail(unittest.TestCase):
    def test_cuts_around_the_middle_by_default(self):
        self.assertEqual(fotos.thumb_look(None),
                         "scale=192:192:force_original_aspect_ratio=increase,crop=192:192")

    def test_focus_top_keeps_the_upper_end_of_a_tall_picture(self):
        self.assertTrue(fotos.thumb_look("oben").endswith("crop=192:192:(iw-192)/2:0"))

    def test_focus_bottom_keeps_the_lower_end(self):
        self.assertTrue(fotos.thumb_look("unten").endswith("crop=192:192:(iw-192)/2:ih-192"))

    def test_unknown_focus_is_an_error(self):
        with self.assertRaises(fotos.PhotoError):
            fotos.thumb_look("links")


class Sizes(unittest.TestCase):
    """Real pictures through real ffmpeg: a tall one, red above and blue below."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.source = self.dir / "source.png"
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=600x900",
                        "-f", "lavfi", "-i", "color=c=blue:s=600x900", "-filter_complex", "vstack",
                        "-frames:v", "1", str(self.source)], check=True)

    def size(self, file):
        out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                              "stream=width,height", "-of", "csv=p=0", str(file)],
                             check=True, capture_output=True, text=True).stdout
        return tuple(int(n) for n in out.strip().split(","))

    def colour(self, file):
        raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(file), "-vf", "scale=1:1", "-f", "rawvideo",
                              "-pix_fmt", "rgb24", "-"], check=True, capture_output=True).stdout
        return "rot" if raw[0] > raw[2] else "blau"

    def test_tall_picture_is_limited_in_height_and_never_enlarged(self):
        fotos.write_sizes(self.source, self.dir, "x", None)
        self.assertEqual(self.size(self.dir / "x.jpg"), (426, 1280))
        self.assertEqual(self.size(self.dir / "x_k.jpg"), (192, 192))

    def test_small_picture_keeps_its_size(self):
        small = self.dir / "small.png"
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=green:s=640x480",
                        "-frames:v", "1", str(small)], check=True)
        fotos.write_sizes(small, self.dir, "y", None)
        self.assertEqual(self.size(self.dir / "y.jpg"), (640, 480))

    def test_thumbnail_follows_the_focus(self):
        fotos.write_sizes(self.source, self.dir, "o", "oben")
        fotos.write_sizes(self.source, self.dir, "u", "unten")
        self.assertEqual(self.colour(self.dir / "o_k.jpg"), "rot")
        self.assertEqual(self.colour(self.dir / "u_k.jpg"), "blau")


class PoliteFetch(unittest.TestCase):
    """Commons answers 429 when asked too fast. The tool waits and tries again."""

    def setUp(self):
        self.saved = (fotos.urllib.request.urlopen, fotos.time.sleep)
        self.waits: list[float] = []
        fotos.time.sleep = self.waits.append

    def tearDown(self):
        fotos.urllib.request.urlopen, fotos.time.sleep = self.saved

    def answers(self, *results):
        queue = list(results)

        def urlopen(request, timeout=None):
            result = queue.pop(0)
            if isinstance(result, Exception):
                raise result
            return io.BytesIO(result)
        fotos.urllib.request.urlopen = urlopen

    @staticmethod
    def too_many(retry_after=None):
        headers = {"Retry-After": retry_after} if retry_after else {}
        return urllib.error.HTTPError("https://x", 429, "Too Many Requests", headers, None)

    def test_waits_as_long_as_the_server_asks_and_tries_again(self):
        self.answers(self.too_many("7"), b"bild")
        self.assertEqual(fotos._get("https://x"), b"bild")
        self.assertIn(7, self.waits)

    def test_gives_up_after_several_refusals(self):
        self.answers(*[self.too_many() for _ in range(fotos.ATTEMPTS)])
        with self.assertRaises(fotos.PhotoError):
            fotos._get("https://x")

    def test_other_errors_are_not_retried(self):
        self.answers(urllib.error.HTTPError("https://x", 404, "Not Found", {}, None), b"nie")
        with self.assertRaises(urllib.error.HTTPError):
            fotos._get("https://x")


if __name__ == "__main__":
    unittest.main()
