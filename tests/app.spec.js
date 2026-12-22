const { test, expect } = require('@playwright/test');

test('Start zeigt beide Touren und Alle Orte', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('h1')).toHaveText('London vom Bus aus');
  await expect(page.locator('a[data-tour]')).toHaveCount(2);
  await expect(page.locator('a[data-tour="eins"]')).toContainText('Linie 1');
  await expect(page.locator('a[data-tour="eins"]')).toContainText('Anfang bis Ende, etwa 10 Minuten');
  await expect(page.locator('a[data-view="alle"]')).toBeVisible();
  await expect(page.getByText('Stimmen KI-generiert.')).toBeVisible();
  await expect(page.locator('a[href="#/bildnachweise"]')).toBeVisible();
});

test('Tour zeigt Orte in Fahrtreihenfolge mit Blickrichtung', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await expect(page.locator('#stops > li')).toHaveCount(4); // a, c, note, d
  await expect(page.locator('#stops > li[data-place] .title')).toHaveText(['Ort A', 'Ort C', 'Burg D']);
  await expect(page.locator('#stops > li[data-place] .side')).toHaveText(['links schauen', 'rechts schauen', 'voraus']);
  await expect(page.locator('#stops > li.note')).toHaveText(/aussteigen/);
  await expect(page.locator('#tourhead')).toContainText('Anfang bis Ende, etwa 10 Minuten');
  await expect(page.locator('li[data-place="a"] .dur')).toHaveText('0:12');
});

test('Richtung wechseln dreht Liste und Seiten und bleibt gespeichert', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await page.click('#turn');
  await expect(page.locator('#stops > li[data-place]').first()).toHaveAttribute('data-place', 'd');
  await expect(page.locator('li[data-place="a"] .side')).toHaveText('rechts schauen');
  await expect(page.locator('li[data-place="d"] .side')).toHaveText('voraus');
  await expect(page.locator('#stops > li.note')).toHaveText(/einsteigen/);
  await expect(page.locator('#tourhead')).toContainText('Ende bis Anfang');
  await page.reload();
  await expect(page.locator('li[data-place="a"] .side')).toHaveText('rechts schauen');
  await page.click('#turn');
  await expect(page.locator('li[data-place="a"] .side')).toHaveText('links schauen');
});

test('Die Richtung gilt je Tour', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await page.click('#turn');
  await page.goto('/#/tour/zwei');
  await expect(page.locator('li[data-place="c"] .side')).toHaveText('links schauen');
});

test('Alle Orte: alphabetisch, ohne Einstiegs-Aufnahmen, jeder Ort einmal', async ({ page }) => {
  await page.goto('/#/alle');
  await expect(page.locator('#stops > li[data-place] .title')).toHaveText(['Burg D', 'Ort A', 'Ort C']);
  await expect(page.locator('#stops .side')).toHaveCount(0);
  await expect(page.locator('#turn')).toHaveCount(0);
});

test('Antippen klappt Text und großes Foto auf, erneutes Antippen eines anderen Ortes wechselt', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await expect(page.locator('li[data-place="a"] .detail')).toBeHidden();
  await page.click('li[data-place="a"] .rowhead');
  await expect(page.locator('li[data-place="a"] .detail')).toBeVisible();
  await expect(page.locator('li[data-place="a"] .detail')).toContainText('Das ist Testsatz Nummer 1 für Ort A');
  await expect(page.locator('li[data-place="a"] .detail p').first()).not.toHaveText('Ort A.'); // spoken title is not repeated
  await expect(page.locator('li[data-place="a"] .detail img')).toHaveAttribute('src', /^img\/a\.jpg\?h=/);
  await expect(page.locator('li[data-place="a"] .detail')).toContainText('Foto: Anna Beispiel, CC BY-SA 4.0');
  await page.click('li[data-place="c"] .rowhead');
  await expect(page.locator('li[data-place="a"] .detail')).toBeHidden();
  await expect(page.locator('li[data-place="c"] .detail')).toBeVisible();
});

test('Zurück-Taste führt von der Tour zur Startseite', async ({ page }) => {
  await page.goto('/');
  await page.click('a[data-tour="eins"]');
  await expect(page.locator('#stops')).toBeVisible();
  await page.goBack();
  await expect(page.locator('a[data-tour="eins"]')).toBeVisible();
  await expect(page.locator('#stops')).toHaveCount(0);
});

test('Bildnachweise nennt Urheber und Lizenz jedes Fotos', async ({ page }) => {
  await page.goto('/#/bildnachweise');
  const rows = page.locator('#credits > li');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Ort A');
  await expect(rows.nth(0)).toContainText('Anna Beispiel');
  await expect(rows.nth(0)).toContainText('CC BY-SA 4.0');
  await expect(rows.nth(0).locator('a')).toHaveAttribute('href', 'https://example.org/File:A.jpg');
  await expect(rows.nth(1)).toContainText('Carl Muster');
});

test('Unbekannte Adresse führt zur Startseite', async ({ page }) => {
  await page.goto('/#/tour/gibtsnicht');
  await expect(page.locator('a[data-tour]')).toHaveCount(2);
});

test('Seite lädt nichts von fremden Servern', async ({ page }) => {
  const foreign = [];
  page.on('request', r => { if (!r.url().startsWith('http://localhost:4173')) foreign.push(r.url()); });
  await page.goto('/#/tour/eins');
  await page.click('li[data-place="a"] .rowhead');
  await expect(page.locator('li[data-place="a"] .detail img')).toBeVisible();
  expect(foreign).toEqual([]);
});

test('Texte sind in den eingebetteten Schriften gesetzt', async ({ page }) => {
  await page.goto('/#/tour/eins');
  // A font only starts loading once text that uses it is on screen, so wait for the list first.
  await expect(page.locator('.title').first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.fonts.check('700 20px "Barlow Condensed"'))).toBe(true);
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.title')).fontFamily)).toContain('Barlow Condensed');
});

test('Beim Richtungswechsel bleibt der Einstieg oben', async ({ page }) => {
  await page.goto('/#/tour/zwei');
  await expect(page.locator('#stops > li[data-place] .title')).toHaveText(['Ort B', 'Ort C']); // b is the intro
  await page.click('#turn');
  await expect(page.locator('#tourhead')).toContainText('Ziel bis Start');
  await expect(page.locator('#stops > li[data-place] .title')).toHaveText(['Ort B', 'Ort C']);
  await expect(page.locator('li[data-place="c"] .side')).toHaveText('rechts schauen');
});

test('Ein hohes Foto wird ganz gezeigt und nicht in der Mitte beschnitten', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await page.click('li[data-place="c"] .rowhead');
  const photo = page.locator('li[data-place="c"] .detail img.photo');
  await expect.poll(() => photo.evaluate(img => img.complete && img.naturalHeight)).toBe(1920);
  const look = await photo.evaluate(img => {
    const box = img.getBoundingClientRect();
    return { height: box.height, fit: getComputedStyle(img).objectFit, screen: innerHeight };
  });
  expect(look.fit).toBe('contain');
  expect(look.height).toBeLessThanOrEqual(look.screen * 0.62 + 1); // the text below stays in reach
});

test('Ein Querformat-Foto füllt die Breite in seinem eigenen Seitenverhältnis', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await page.click('li[data-place="a"] .rowhead');
  const photo = page.locator('li[data-place="a"] .detail img.photo');
  await expect.poll(() => photo.evaluate(img => img.complete && img.naturalWidth)).toBe(960);
  const box = await photo.boundingBox();
  expect(Math.abs(box.width / box.height - 1.5)).toBeLessThan(0.02);
});

test('Einstellungen liegen unter eigenem Namen, weil sich alle Apps der Adresse einen Speicher teilen', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await page.click('#turn');
  const keys = await page.evaluate(() => Object.keys(localStorage));
  expect(keys).toEqual(['busguide:dir:eins']);
});
