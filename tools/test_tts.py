import json
import math
import struct
import subprocess
import tempfile
import unittest
import wave
from pathlib import Path

import tts

LONG = (
    "Schau nach oben! Auf der riesigen Säule steht ein Mann mit Hut. Das ist Admiral Horatio Nelson. "
    "Die Säule ist fast 52 Meter hoch. Unten bewachen ihn Löwen aus Bronze. Dein Suchauftrag: Wie viele Löwen sind es? "
    "Nelson war der berühmteste Seeheld Englands. In früheren Kämpfen hatte er einen Arm verloren, und auf einem Auge "
    "sah er nur noch schlecht. Trotzdem führte er 1805 die britische Flotte in die Seeschlacht von Trafalgar, gegen die "
    "Schiffe von Frankreich und Spanien. Die Briten gewannen. Nelson selbst wurde in der Schlacht getroffen und starb. "
    "Nach diesem Sieg heißt der Platz."
)
LONG_WITHOUT_TWO_SENTENCES = LONG.replace("Unten bewachen ihn Löwen aus Bronze. ", "").replace(
    "Nelson selbst wurde in der Schlacht getroffen und starb. ", "")


def tone(seconds: float, lead: float = 0.0, tail: float = 0.0) -> bytes:
    """Raw PCM like the speech model returns it: 24 kHz, 16 bit, mono. A tone framed by silence."""
    def samples(length: float, loud: bool):
        count = int(length * tts.RATE)
        return (int(9000 * math.sin(2 * math.pi * 300 * i / tts.RATE)) if loud else 0 for i in range(count))
    values = [*samples(lead, False), *samples(seconds, True), *samples(tail, False)]
    return struct.pack(f"<{len(values)}h", *values)


def probe(path: Path) -> dict:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "stream=channels,bit_rate,sample_rate:format=duration", "-of", "json", str(path)],
        check=True, capture_output=True, text=True).stdout
    data = json.loads(out)
    return {**data["streams"][0], "duration": float(data["format"]["duration"])}


class Similarity(unittest.TestCase):
    def test_identical_is_one(self):
        self.assertEqual(tts.similarity("Schau nach oben!", "schau nach oben"), 1.0)

    def test_unit_spelling_passes(self):
        self.assertGreaterEqual(tts.similarity(LONG, LONG.replace("52 Meter", "52 m")), 0.95)

    def test_dropped_sentence_fails(self):
        self.assertLess(tts.similarity(LONG, LONG_WITHOUT_TWO_SENTENCES), 0.95)

    def test_nothing_heard_is_zero(self):
        self.assertEqual(tts.similarity(LONG, ""), 0.0)


class Numbers(unittest.TestCase):
    """A take can match word for word and still say the wrong year: one word in three hundred."""

    def test_a_different_year_is_caught(self):
        self.assertEqual(tts.wrong_numbers("Sie sind seit 1755 hier zu Hause.", "Sie sind seit 1725 hier zu Hause."), ["1755"])

    def test_the_same_numbers_pass(self):
        self.assertEqual(tts.wrong_numbers("Seit 1755, mit 273 Pferden.", "seit 1755 mit 273 Pferden"), [])

    def test_thousands_separator_is_no_difference(self):
        self.assertEqual(tts.wrong_numbers("Mehr als 5000 Zuhörer.", "Mehr als 5.000 Zuhörer."), [])

    def test_a_number_written_out_by_the_listener_passes(self):
        self.assertEqual(tts.wrong_numbers("Mehr als 5000 Zuhörer.", "Mehr als fünftausend Zuhörer."), [])

    def test_clock_times_the_listener_writes_in_digits_pass(self):
        self.assertEqual(tts.wrong_numbers("Um zehn Uhr, seit 1755.", "Um 10:00 Uhr, seit 1755."), [])


class Paragraphs(unittest.TestCase):
    def test_title_and_short_paragraphs_join_their_neighbour(self):
        text = "Der Titel.\n\n" + "eins " * 30 + "\n\nKurz.\n\n" + "zwei " * 30 + "\n\nEnde gut.\n"
        parts = tts.split_paragraphs(text)
        self.assertEqual(len(parts), 2)
        self.assertTrue(parts[0].startswith("Der Titel."))
        self.assertTrue(parts[1].startswith("Kurz."))
        self.assertTrue(parts[1].endswith("Ende gut."))
        self.assertEqual(" ".join(text.split()), " ".join(" ".join(parts).split()))

    def test_one_short_text_stays_whole(self):
        self.assertEqual(tts.split_paragraphs("Titel.\n\nNur ein Satz."), ["Titel.\n\nNur ein Satz."])


class NeedsRun(unittest.TestCase):
    def test_needs_run(self):
        log = {"sha1": tts.text_hash("Text")}
        self.assertTrue(tts.needs_run("Text", log, mp3_exists=False))
        self.assertTrue(tts.needs_run("Text", None, mp3_exists=True))
        self.assertFalse(tts.needs_run("Text", log, mp3_exists=True))
        self.assertTrue(tts.needs_run("Anderer Text", log, mp3_exists=True))


class Pcm(unittest.TestCase):
    def test_riff_header_is_removed(self):
        raw = tone(0.1)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "x.wav"
            with wave.open(str(path), "wb") as out:
                out.setnchannels(1)
                out.setsampwidth(2)
                out.setframerate(tts.RATE)
                out.writeframes(raw)
            self.assertEqual(tts.raw_pcm(path.read_bytes()), raw)
        self.assertEqual(tts.raw_pcm(raw), raw)


class Trim(unittest.TestCase):
    def test_silence_around_the_speech_is_cut_to_a_breath(self):
        cut = tts.trim(tone(1.0, lead=0.8, tail=0.8))
        self.assertAlmostEqual(len(cut) / 2 / tts.RATE, 1.0 + tts.KEEP_BEFORE + tts.KEEP_AFTER, delta=0.02)

    def test_pure_silence_stays_as_it_is(self):
        quiet = tone(0.0, lead=0.3)
        self.assertEqual(tts.trim(quiet), quiet)


class Targets(unittest.TestCase):
    PLACES = [{"id": "a"}, {"id": "b"}, {"id": "c"}]
    TOURS = [{"id": "eins", "items": [{"place": "a"}, {"note": "x"}, {"place": "c"}]}]

    def test_tour_id_means_its_places(self):
        self.assertEqual(tts.targets(["eins"], self.PLACES, self.TOURS), ["a", "c"])

    def test_place_ids_stay_and_repeat_only_once(self):
        self.assertEqual(tts.targets(["b", "eins", "a"], self.PLACES, self.TOURS), ["b", "a", "c"])

    def test_unknown_name_is_an_error(self):
        with self.assertRaises(SystemExit):
            tts.targets(["nix"], self.PLACES, self.TOURS)


class Produce(unittest.TestCase):
    """The whole pipeline with a stand-in for the speech model and for the transcription."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.site = Path(self.tmp.name) / "site"
        self.saved = (tts.speak, tts.transcribe, tts.CACHE)
        tts.CACHE = Path(self.tmp.name) / "cache"
        self.spoken: list[str] = []
        self.place = {"id": "probe", "voice": "Kore"}
        self.text = "Der Titel.\n\n" + "eins " * 30 + "\n\n" + "zwei " * 30

        def speak(text, voice):
            self.spoken.append(text)
            return tone(2.0, lead=1.0, tail=1.0)
        tts.speak = speak

    def tearDown(self):
        tts.speak, tts.transcribe, tts.CACHE = self.saved
        self.tmp.cleanup()

    def test_good_take_becomes_a_trimmed_mono_mp3_with_a_log(self):
        tts.transcribe = lambda wav: self.text
        log = tts.produce(self.place, self.text, self.site)
        info = probe(self.site / "audio" / "probe.mp3")
        self.assertEqual(info["channels"], 1)
        self.assertAlmostEqual(int(info["bit_rate"]), 64000, delta=4000)
        self.assertLess(info["duration"], 3.0)      # 4 s take, the silence around the tone is cut
        self.assertGreater(info["duration"], 1.9)
        self.assertEqual(self.spoken, [self.text])
        self.assertEqual(log["sha1"], tts.text_hash(self.text))
        self.assertEqual(log["similarity"], 1.0)
        self.assertEqual(log["mode"], "ganz")
        self.assertEqual(json.loads((tts.CACHE / "probe.json").read_text(encoding="utf-8")), log)
        self.assertFalse(tts.needs_run(self.text, log, mp3_exists=True))

    def test_a_take_with_a_wrong_year_is_spoken_again(self):
        text = self.text + "\n\nSeit 1755 steht es hier."
        heard = iter([text.replace("1755", "1725"), text])
        tts.transcribe = lambda wav: next(heard)
        log = tts.produce(self.place, text, self.site)
        self.assertEqual(len(self.spoken), 2)
        self.assertEqual(log["similarity"], 1.0)
        self.assertIn("1755", log["transcript"])

    def test_three_bad_takes_then_paragraph_by_paragraph(self):
        parts = tts.split_paragraphs(self.text)
        heard = iter(["Quatsch"] * 3 + parts)
        tts.transcribe = lambda wav: next(heard)
        log = tts.produce(self.place, self.text, self.site)
        self.assertEqual(self.spoken, [self.text] * 3 + parts)
        self.assertEqual(log["mode"], "absatzweise")
        self.assertGreaterEqual(log["similarity"], 0.95)
        info = probe(self.site / "audio" / "probe.mp3")
        # two tones of 2 s, each cut free of its silence, with a pause of 450 ms between them
        self.assertGreater(info["duration"], 4.6)
        self.assertLess(info["duration"], 5.6)

    def test_a_paragraph_that_never_comes_out_right_stops_the_place(self):
        tts.transcribe = lambda wav: "Quatsch"
        with self.assertRaises(tts.TtsError):
            tts.produce(self.place, self.text, self.site)
        self.assertFalse((self.site / "audio" / "probe.mp3").exists())
        self.assertFalse((tts.CACHE / "probe.json").exists())


if __name__ == "__main__":
    unittest.main()
