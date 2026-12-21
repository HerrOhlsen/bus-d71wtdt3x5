# London-Busguide

Audioguide für zwei Bustouren durch London, gebaut als statische Seite, die nach einmaligem Speichern ohne Internet läuft.

- Die App läuft unter https://herrohlsen.github.io/bus-d71wtdt3x5/ (GitHub Pages aus dem Ordner `docs/` auf `main`).
- Entwurf und Bauplan liegen außerhalb des Repositorys im Ordner `London-Busguide` (`entwurf_busguide.html`, `bauplan_busguide.md`).
- `app/` enthält die Oberfläche, `inhalt/` die Texte und Touren, `docs/` die gebaute Seite für GitHub Pages.

## Befehle

| Zweck | Befehl |
|---|---|
| Inhalt prüfen und Seite bauen | `python3 tools/build.py` |
| Werkzeug-Tests | `python3 -m unittest discover -s tools -p "test_*.py"` |
| Browsertests | `npx playwright test -c tests/playwright.config.js` |
| Alles testen | `npm test` |
| Gegenlese-Datei für eine Tour | `python3 tools/gegenlesen.py linie9` |
| Blickrichtungen vorschlagen | `python3 tools/seiten.py` |
| Vertonen | `python3 tools/tts.py linie9` |
| Fotos laden | `python3 tools/fotos.py` |
| Kartendaten erzeugen (Buslinien von TfL, Themse und Parks von OpenStreetMap) | `python3 tools/karte.py` |
| Lokal ansehen | `node tests/server.js docs 4174` |
| App-Icons neu rendern | `node tools/make_icons.js` |

Die Browsertests brauchen genau Playwright 1.66.0, die passenden Browser liegen schon im Cache des Rechners.

## Regeln für Texte

- Erste Zeile ist der Titel als eigener Satz. Blickfang und Suchauftrag stehen in den ersten 60 Wörtern.
- Orte 120 bis 250 Wörter, Einstiegs-Aufnahmen 50 bis 140.
- Keine Richtungswörter „links“ und „rechts“ im gesprochenen Text, die Blickrichtung steht in `inhalt/touren.json`.
- Jede Tatsache hat eine Quelle in `inhalt/orte.json`.
