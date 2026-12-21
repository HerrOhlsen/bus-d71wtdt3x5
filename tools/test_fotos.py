import unittest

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


if __name__ == "__main__":
    unittest.main()
