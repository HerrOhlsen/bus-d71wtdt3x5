"""Builds the test site in tests/.site: short test tones, flat test images, fixture content.

Usage:
  python3 tests/make_fixture.py              fresh site
  python3 tests/make_fixture.py --variant 2  re-records place a with another tone and rebuilds
"""
import argparse
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "tests" / ".site"


def ffmpeg(*args: str) -> None:
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", *args], check=True)


def make_media(site: Path, variant: int = 1) -> None:
    """Places a, b, c get a 12 s tone; a and c get an image (c a tall one) and a thumbnail; d gets nothing."""
    (site / "audio").mkdir(parents=True, exist_ok=True)
    (site / "img").mkdir(parents=True, exist_ok=True)
    tones = {"a": 440 if variant == 1 else 660, "b": 523, "c": 587}
    for pid, freq in tones.items():
        # Almost silent: the browser tests really play these files through the machine's speakers.
        ffmpeg("-f", "lavfi", "-i", f"sine=frequency={freq}:duration=12", "-af", "volume=-45dB", "-ac", "1",
               "-b:a", "64k", str(site / "audio" / f"{pid}.mp3"))
    # c is a tall picture (a tower, a column): the app has to show all of it.
    for pid, (color, size) in {"a": ("0x335577", "960x640"), "c": ("0x775533", "960x1920")}.items():
        ffmpeg("-f", "lavfi", "-i", f"color=c={color}:s={size}", "-frames:v", "1", str(site / "img" / f"{pid}.jpg"))
        ffmpeg("-f", "lavfi", "-i", f"color=c={color}:s=192x192", "-frames:v", "1", str(site / "img" / f"{pid}_k.jpg"))


def main() -> int:
    sys.path.insert(0, str(ROOT / "tools"))
    import build

    parser = argparse.ArgumentParser()
    parser.add_argument("--variant", type=int, default=1)
    args = parser.parse_args()
    if args.variant == 1 and SITE.exists():
        shutil.rmtree(SITE)
    make_media(SITE, args.variant)
    info = build.build(ROOT / "tests" / "fixture" / "inhalt", ROOT / "app", SITE)
    print(f"Testseite gebaut: {info}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
