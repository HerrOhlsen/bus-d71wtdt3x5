"""Builds the review page for one tour: every text with word count, estimated length and sources.

Usage: python3 tools/gegenlesen.py <tourId>

"passt" is preselected for every text; the copy button collects only the deviations.
"""
import html
import json
import sys
from pathlib import Path
from urllib.parse import urlparse

import build

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = Path.home() / "Library/CloudStorage/OneDrive-Persönlich/Claude files/London-Busguide"
WORDS_PER_MINUTE = 127
SIDE_LABELS = {"links": "links schauen", "rechts": "rechts schauen", "voraus": "voraus", "zufuss": "zu Fuß"}

CSS = """
:root{--bg:#fbfaf7;--ink:#1b1d1f;--soft:#5d6369;--line:#d5d2ca;--mark:#8a5a00;--field:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#15171a;--ink:#e9e7e2;--soft:#a0a5ab;--line:#33373c;--mark:#f0b429;--field:#1d2024}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:18px/1.6 Georgia,"Iowan Old Style","Times New Roman",serif}
main{max-width:44rem;margin:0 auto;padding:2rem 1.2rem 5rem}
h1{font:700 1.8rem/1.2 system-ui,"Segoe UI",sans-serif;margin:0 0 .3rem}
h2{font:700 1.25rem/1.3 system-ui,"Segoe UI",sans-serif;margin:0 0 .2rem}
.lead,.meta,.note,.done{font:15px/1.45 system-ui,"Segoe UI",sans-serif;color:var(--soft)}
.lead{margin:0 0 1.6rem}
section{border-top:1px solid var(--line);padding:1.2rem 0}
.note{border-top:1px solid var(--line);padding:.7rem 0;color:var(--mark);font-weight:600}
.meta a{color:inherit}
p{margin:.6rem 0}
.pick{font:15px/1.4 system-ui,"Segoe UI",sans-serif;margin-top:.6rem}
.pick label{margin-right:1.2rem}
textarea{font:15px/1.4 system-ui,sans-serif;width:100%;padding:.4rem .5rem;border:1px solid var(--line);background:var(--field);color:var(--ink);margin-top:.4rem;min-height:4.5rem}
button{font:600 15px system-ui,sans-serif;padding:.55rem .9rem;border:1px solid var(--ink);background:var(--ink);color:var(--bg);cursor:pointer}
@media print{button{display:none}}
"""

SCRIPT = """
// Shows the comment field only when "ändern" is chosen and collects the deviations for the chat.
document.querySelectorAll('section[data-place]').forEach(section => {
  const note = section.querySelector('textarea');
  section.addEventListener('change', () => {
    note.hidden = section.querySelector('input:checked').value === 'ok';
  });
});
document.getElementById('copy').addEventListener('click', async () => {
  const lines = [];
  document.querySelectorAll('section[data-place]').forEach(section => {
    if (section.querySelector('input:checked').value === 'ok') return;
    const note = section.querySelector('textarea').value.trim();
    lines.push('ÄNDERN: ' + section.dataset.title + (note ? ' (' + note + ')' : ''));
  });
  const extra = document.getElementById('extra').value.trim();
  if (extra) lines.push('ALLGEMEIN: ' + extra);
  lines.push(lines.length ? 'Alle übrigen: passt.' : 'Texte ' + document.body.dataset.tour + ': alles passt.');
  const out = document.getElementById('out');
  out.value = lines.join('\\n');
  out.select();
  try { await navigator.clipboard.writeText(out.value); } catch (e) { document.execCommand('copy'); }
  document.getElementById('copy').textContent = 'Kopiert. Jetzt in den Chat einfügen.';
});
"""


def duration(words: int) -> str:
    seconds = round(words / WORDS_PER_MINUTE * 60)
    return f"etwa {seconds // 60}:{seconds % 60:02d}"


def earlier_places(tours: list[dict], tour_id: str) -> set[str]:
    """Places that already appear in a tour listed before the given one (reviewed there)."""
    seen: set[str] = set()
    for tour in tours:
        if tour["id"] == tour_id:
            return seen
        seen |= {item["place"] for item in tour["items"] if "place" in item}
    raise KeyError(tour_id)


def render(tour: dict, places: list[dict], texts: dict[str, str], skip: frozenset[str] | set[str] = frozenset()) -> str:
    by_id = {p["id"]: p for p in places}
    esc = html.escape
    parts: list[str] = []
    total_words = 0
    for item in tour["items"]:
        if "place" not in item:
            parts.append(f'<div class="note">{esc(item["note"])}</div>')
            continue
        place = by_id[item["place"]]
        title = esc(place["title"])
        side = SIDE_LABELS[item["side"]]
        if place["id"] in skip:
            parts.append(f'<section><h2>{title}</h2><div class="done">{side}. '
                         'Dieselbe Aufnahme wie in der anderen Tour, dort schon gegengelesen.</div></section>')
            continue
        text = texts[place["id"]]
        words = len(text.split())
        total_words += words
        paragraphs = "".join(f"<p>{esc(block.strip())}</p>" for block in text.split("\n\n") if block.strip())
        sources = ", ".join(f'<a href="{esc(url)}">{esc(urlparse(url).netloc)}</a>' for url in place.get("sources", []))
        meta = f"{side} · {words} Wörter · {duration(words)} · Stimme {esc(place['voice'])}"
        if sources:
            meta += f"<br>Quellen: {sources}"
        name = esc(place["id"])
        parts.append(
            f'<section data-place="{name}" data-title="{title}"><h2>{title}</h2><div class="meta">{meta}</div>'
            f"{paragraphs}"
            f'<div class="pick"><label><input type="radio" name="{name}" value="ok" checked> passt</label>'
            f'<label><input type="radio" name="{name}" value="change"> ändern</label>'
            f'<textarea hidden placeholder="Was soll anders werden?"></textarea></div></section>'
        )
    tour_title = esc(tour["title"])
    return (
        '<!doctype html>\n<html lang="de">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width,initial-scale=1">\n'
        f"<title>Gegenlesen: {tour_title}</title>\n<style>{CSS}</style>\n</head>\n"
        f'<body data-tour="{tour_title}">\n<main>\n<h1>Gegenlesen: {tour_title}</h1>\n'
        f'<p class="lead">{total_words} Wörter, {duration(total_words)} Minuten Ton. '
        "„passt“ ist überall angekreuzt. Du klickst nur an, was anders werden soll, und kopierst unten die Rückmeldung. "
        "Die erste Zeile jedes Textes ist der gesprochene Titel. Vertont wird erst nach deiner Abnahme.</p>\n"
        + "\n".join(parts)
        + '\n<section><h2>Rückmeldung</h2>'
        '<textarea id="extra" placeholder="Allgemeines zum Ton, zur Länge, zu den Suchaufträgen"></textarea>'
        '<p><button id="copy" type="button">Rückmeldung kopieren</button></p>'
        '<textarea id="out" readonly aria-label="Rückmeldung als Text"></textarea></section>\n'
        f"</main>\n<script>{SCRIPT}</script>\n</body>\n</html>\n"
    )


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    places, tours = build.load_content(ROOT / "inhalt")
    tour = next((t for t in tours if t["id"] == sys.argv[1]), None)
    if tour is None:
        print(f"Unbekannte Tour {sys.argv[1]}. Vorhanden: {', '.join(t['id'] for t in tours)}")
        return 2
    texts = {p["id"]: p["text"] for p in places}
    target = OUT_DIR / f"gegenlesen_{tour['id']}.html"
    target.write_text(render(tour, places, texts, earlier_places(tours, tour["id"])), encoding="utf-8")
    print(f"Geschrieben: {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
