"""Turns the approved texts into speech and checks every take by transcribing it back.

Usage: python3 tools/tts.py <tourId | ortId ...> [--force]

Writes docs/audio/<id>.mp3 and a log in tools/cache/tts/<id>.json. A place is skipped when its mp3
exists and the log belongs to the current text. Needs GEMINI_API_KEY.
"""
import argparse
import base64
import difflib
import hashlib
import io
import json
import re
import subprocess
import sys
import tempfile
import time
import wave
from array import array
from pathlib import Path

import build

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "tools" / "cache" / "tts"

RATE = 24_000          # the speech model answers with PCM: 24 kHz, 16 bit, mono
THRESHOLD = 0.95       # a take counts once its transcript matches the text this closely
ATTEMPTS = 3
PAUSE_SECONDS = 0.45   # between paragraphs that were spoken one by one
MIN_PART_WORDS = 25    # shorter paragraphs join a neighbour: one misheard word must not sink a take
SILENCE_LEVEL = 150    # sample values below this count as silence (about -47 dB)
KEEP_BEFORE, KEEP_AFTER, TAIL = 0.06, 0.15, 0.25  # seconds of quiet kept around the speech

MODEL = "gemini-3.1-flash-tts-preview"
PREFIX = ("Sprich wie ein sympathischer Stadtführer, ruhig, klar und leicht neugierig, für Kinder zwischen 8 und 11 "
          "Jahren, aber nicht kindisch. Lies den folgenden Text vor:\n")
FALLBACK_MODEL = "gemini-3.8-flash-tts"
FALLBACK_PREFIX = ("[freundliche Erzählstimme für Kinder von 8 bis 11 Jahren, ruhig, klar, neugierig, nicht kindisch, "
                   "deutliches Hochdeutsch] ")
LISTEN_MODEL = "gemini-3.8-flash"
LISTEN_PROMPT = "Transkribiere diese deutsche Aufnahme wörtlich. Gib nur den gesprochenen Text aus, nichts sonst."

last_model = MODEL  # the model that produced the most recent take


class TtsError(Exception):
    pass


def _words(text: str) -> list[str]:
    return re.sub(r"[^\w\s]", " ", text.lower()).split()


def similarity(expected: str, heard: str) -> float:
    """Share of matching words in order, ignoring case and punctuation. 1.0 means word for word."""
    a, b = _words(expected), _words(heard)
    if not a or not b:
        return 1.0 if a == b else 0.0
    return difflib.SequenceMatcher(None, a, b, autojunk=False).ratio()


def _numbers(text: str) -> set[str]:
    """Numbers of three and more digits, thousands separators taken out."""
    found = (re.sub(r"\D", "", raw) for raw in re.findall(r"\d[\d.]*\d", text))
    return {number for number in found if len(number) >= 3}


def wrong_numbers(expected: str, heard: str) -> list[str]:
    """Years and figures of the text that the take says differently. A number the listener merely
    wrote out in words is no finding: it only counts if another number was heard in its place."""
    want, got = _numbers(expected), _numbers(heard)
    return sorted(want - got) if got - want else []


def split_paragraphs(text: str) -> list[str]:
    """Paragraphs for speaking one by one. The title and other short paragraphs join a neighbour."""
    parts: list[str] = []
    carry = ""
    for block in (b.strip() for b in re.split(r"\n\s*\n", text)):
        if not block:
            continue
        carry = f"{carry}\n\n{block}" if carry else block
        if len(carry.split()) >= MIN_PART_WORDS:
            parts.append(carry)
            carry = ""
    if carry:
        if parts:
            parts[-1] = f"{parts[-1]}\n\n{carry}"
        else:
            parts.append(carry)
    return parts


def text_hash(text: str) -> str:
    return hashlib.sha1(text.strip().encode("utf-8")).hexdigest()


def needs_run(text: str, log: dict | None, mp3_exists: bool) -> bool:
    return not mp3_exists or not log or log.get("sha1") != text_hash(text)


def raw_pcm(data: bytes) -> bytes:
    """The bare samples; a RIFF header in front of them is removed."""
    if data[:4] != b"RIFF":
        return data
    with wave.open(io.BytesIO(data)) as source:
        return source.readframes(source.getnframes())


def trim(pcm: bytes) -> bytes:
    """Cuts the silence before and after the speech, keeping a short breath on both sides."""
    samples = array("h")
    samples.frombytes(pcm[:len(pcm) - len(pcm) % 2])
    first = next((i for i, value in enumerate(samples) if abs(value) > SILENCE_LEVEL), None)
    if first is None:
        return pcm
    last = next(i for i in range(len(samples) - 1, -1, -1) if abs(samples[i]) > SILENCE_LEVEL)
    start = max(0, first - int(KEEP_BEFORE * RATE))
    end = min(len(samples), last + 1 + int(KEEP_AFTER * RATE))
    return samples[start:end].tobytes()


def _silence(seconds: float) -> bytes:
    return b"\x00\x00" * int(seconds * RATE)


def _write_wav(path: Path, pcm: bytes) -> None:
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(pcm)


_shared_client = None


def _client():
    """One client for the whole run: a client that goes out of scope closes its connection mid-request."""
    global _shared_client
    if _shared_client is None:
        from google import genai
        _shared_client = genai.Client()
    return _shared_client


def speak(text: str, voice: str) -> bytes:
    """One take as raw PCM. Falls back to the second model when the first keeps failing."""
    global last_model
    error: Exception | None = None
    for model, prefix in ((MODEL, PREFIX), (FALLBACK_MODEL, FALLBACK_PREFIX)):
        for attempt in range(2):
            try:
                interaction = _client().interactions.create(
                    model=model,
                    input=prefix + text,
                    response_format={"type": "audio"},
                    generation_config={"speech_config": [{"voice": voice}]},
                )
                last_model = model
                return raw_pcm(base64.b64decode(interaction.output_audio.data))
            except Exception as err:  # the SDK raises many kinds; every one means "no take"
                error = err
                time.sleep(4 * (attempt + 1))
    raise TtsError(f"Das Sprachmodell antwortet nicht: {error}")


def transcribe(wav: Path) -> str:
    from google.genai import types
    answer = _client().models.generate_content(
        model=LISTEN_MODEL,
        contents=[LISTEN_PROMPT, types.Part.from_bytes(data=wav.read_bytes(), mime_type="audio/wav")],
        # No tools are involved; saying so keeps the SDK from printing a warning on every call.
        config=types.GenerateContentConfig(
            automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True)),
    )
    return (answer.text or "").strip()


def _listen(pcm: bytes) -> str:
    with tempfile.TemporaryDirectory() as tmp:
        wav = Path(tmp) / "take.wav"
        _write_wav(wav, pcm)
        return transcribe(wav)


def _checked_take(text: str, voice: str) -> tuple[bytes, str, float] | None:
    """Up to ATTEMPTS takes of the text. Returns the first one that passes, or None."""
    for _ in range(ATTEMPTS):
        pcm = speak(text, voice)
        heard = _listen(pcm)
        score = similarity(text, heard)
        if score >= THRESHOLD and not wrong_numbers(text, heard):
            return pcm, heard, score
    return None


def produce(place: dict, text: str, site: Path) -> dict:
    """Speaks one place, proves the take by transcription, writes the mp3 and the log. Returns the log."""
    pid, voice = place["id"], place["voice"]
    take = _checked_take(text, voice)
    if take:
        pcm, heard, score = take
        pcm, mode = trim(pcm), "ganz"
    else:
        takes = []
        for part in split_paragraphs(text):
            part_take = _checked_take(part, voice)
            if not part_take:
                raise TtsError(f"{pid}: dieser Absatz kommt nicht sauber heraus: {part[:60]}")
            takes.append(part_take)
        pcm = _silence(PAUSE_SECONDS).join(trim(part_pcm) for part_pcm, _, _ in takes)
        heard = " ".join(part_heard for _, part_heard, _ in takes)
        score, mode = similarity(text, heard), "absatzweise"
    pcm += _silence(TAIL)

    target = site / "audio" / f"{pid}.mp3"
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        wav, mp3 = Path(tmp) / "take.wav", Path(tmp) / "take.mp3"
        _write_wav(wav, pcm)
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-i", str(wav), "-af", "loudnorm=I=-16:TP=-1.5:LRA=11",
             "-ar", str(RATE), "-ac", "1", "-b:a", "64k", str(mp3)], check=True)
        mp3.replace(target)

    log = {
        "sha1": text_hash(text), "similarity": round(score, 4), "mode": mode, "voice": voice, "model": last_model,
        "seconds": round(len(pcm) / 2 / RATE, 1), "transcript": heard,
    }
    CACHE.mkdir(parents=True, exist_ok=True)
    (CACHE / f"{pid}.json").write_text(json.dumps(log, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return log


def targets(names: list[str], places: list[dict], tours: list[dict]) -> list[str]:
    """Place ids for the names on the command line: a tour id stands for all its places."""
    known = {place["id"] for place in places}
    by_tour = {tour["id"]: [item["place"] for item in tour["items"] if "place" in item] for tour in tours}
    result: list[str] = []
    for name in names:
        if name not in known and name not in by_tour:
            raise SystemExit(f"Weder Tour noch Ort: {name}")
        for pid in by_tour.get(name, [name]):
            if pid not in result:
                result.append(pid)
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("names", nargs="+", help="Tour-ID oder Orts-IDs")
    parser.add_argument("--force", action="store_true", help="auch vertonen, wenn Aufnahme und Text zusammenpassen")
    parser.add_argument("--site", type=Path, default=ROOT / "docs")
    args = parser.parse_args()
    places, tours = build.load_content(ROOT / "inhalt")
    by_id = {place["id"]: place for place in places}
    failed = []
    for pid in targets(args.names, places, tours):
        place = by_id[pid]
        log_file = CACHE / f"{pid}.json"
        log = json.loads(log_file.read_text(encoding="utf-8")) if log_file.exists() else None
        if not args.force and not needs_run(place["text"], log, (args.site / "audio" / f"{pid}.mp3").exists()):
            print(f"{pid}: Aufnahme passt zum Text, übersprungen")
            continue
        try:
            log = produce(place, place["text"], args.site)
        except (TtsError, subprocess.CalledProcessError) as err:
            print(f"{pid}: FEHLER {err}", file=sys.stderr)
            failed.append(pid)
            continue
        print(f"{pid}: {log['seconds']} s, Stimme {log['voice']}, Ähnlichkeit {log['similarity']}, {log['mode']}", flush=True)
    if failed:
        print("Nicht vertont: " + ", ".join(failed), file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
