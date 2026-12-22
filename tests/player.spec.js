const { test, expect } = require('@playwright/test');

// Fixture: tour "eins" = a (12 s), c (12 s), note, d (no recording); tour "zwei" = b (intro, 12 s), c.

const audio = page => page.evaluate(() => {
  const node = document.getElementById('audio');
  return { paused: node.paused, time: node.currentTime, src: node.currentSrc, ended: node.ended };
});

async function playing(page) {
  await page.waitForFunction(() => {
    const node = document.getElementById('audio');
    return !node.paused && node.currentTime > 0;
  });
}

async function seekTo(page, seconds) {
  await page.evaluate(value => { document.getElementById('audio').currentTime = value; }, seconds);
}

test('Vor dem ersten Antippen ist kein Player zu sehen', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await expect(page.locator('#stops > li[data-place]')).toHaveCount(3);
  await expect(page.locator('#player')).toHaveCount(1);
  await expect(page.locator('#player')).toBeHidden();
});

test('Antippen spielt ab, Knopf zeigt Pause', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await page.click('li[data-place="a"]');
  await expect(page.locator('#play')).toHaveText('Pause');
  await expect(page.locator('#now')).toHaveText(/Ort A/);
  await expect(page.locator('#player')).toBeVisible();
  await expect(page.locator('li[data-place="a"]')).toHaveClass(/current/);
  expect(await page.evaluate(() => !document.getElementById('audio').paused)).toBe(true);
});

test('Der Knopf schaltet zwischen Pause und Abspielen', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await page.click('li[data-place="a"]');
  await playing(page);
  await page.click('#play');
  await expect(page.locator('#play')).toHaveText('Abspielen');
  expect((await audio(page)).paused).toBe(true);
  await page.click('#play');
  await expect(page.locator('#play')).toHaveText('Pause');
  expect((await audio(page)).paused).toBe(false);
});

test('Am Ende spielt nichts von selbst weiter', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await page.click('li[data-place="a"]');
  await playing(page);
  await seekTo(page, 11.5);
  await page.waitForFunction(() => document.getElementById('audio').ended);
  await expect(page.locator('#play')).toHaveText('Abspielen');
  await page.waitForTimeout(600);
  const state = await audio(page);
  expect(state.paused).toBe(true);
  expect(state.src).toContain('audio/a.mp3');
  await expect(page.locator('#now')).toHaveText(/Ort A/);
  await expect(page.locator('li[data-place="a"]')).toHaveClass(/current/);
});

test('Gehört ab 80 Prozent, auch in der anderen Tour sichtbar', async ({ page }) => {
  // The museum app lives under the same origin and keeps its own list under the plain name "heard".
  await page.addInitScript(() => { if (!localStorage.getItem('heard')) localStorage.setItem('heard', '[7,12]'); });
  await page.goto('/#/tour/eins');
  await page.click('li[data-place="c"]');
  await playing(page);
  await seekTo(page, 6);
  await page.waitForFunction(() => document.getElementById('audio').currentTime > 6.2);
  await expect(page.locator('li[data-place="c"]')).not.toHaveClass(/heard/);
  await seekTo(page, 10); // 10 of 12 seconds
  await expect(page.locator('li[data-place="c"]')).toHaveClass(/heard/);
  await expect(page.locator('li[data-place="c"] .state')).toHaveText('gehört');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('busguide:heard')))).toEqual(['c']);
  expect(await page.evaluate(() => localStorage.getItem('heard'))).toBe('[7,12]'); // not ours, not touched
  await page.goto('/#/tour/zwei');
  await expect(page.locator('li[data-place="c"]')).toHaveClass(/heard/);
  await expect(page.locator('li[data-place="b"]')).not.toHaveClass(/heard/);
  await page.reload();
  await expect(page.locator('li[data-place="c"]')).toHaveClass(/heard/);
});

test('Ort ohne Aufnahme: Aufnahme folgt, nicht abspielbar, Nächster Ort überspringt', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await expect(page.locator('li[data-place="d"]')).toHaveClass(/pending/);
  await expect(page.locator('li[data-place="d"] .dur')).toHaveText('Aufnahme folgt');
  await page.click('li[data-place="c"]');
  await page.click('#next');                      // d is pending, nothing after it
  await expect(page.locator('#now')).toHaveText(/Ort C/);
  await page.click('li[data-place="d"]');         // the text can be read, the player stays on c
  await expect(page.locator('li[data-place="d"] .detail')).toBeVisible();
  await expect(page.locator('#now')).toHaveText(/Ort C/);
  await expect(page.locator('li[data-place="d"]')).not.toHaveClass(/current/);
  expect((await audio(page)).src).toContain('audio/c.mp3');
});

test('Nächster Ort springt weiter und überspringt einen Ort ohne Aufnahme in der Mitte', async ({ page }) => {
  // Same site, but c has no recording and d borrows the one of a: order a, c (pending), d.
  await page.route('**/data/places.json', async route => {
    const response = await route.fetch();
    const places = await response.json();
    const byId = Object.fromEntries(places.map(place => [place.id, place]));
    byId.d.audio = byId.a.audio;
    byId.d.seconds = byId.a.seconds;
    byId.c.audio = null;
    byId.c.seconds = null;
    await route.fulfill({ response, json: places });
  });
  await page.goto('/#/tour/eins');
  await page.click('li[data-place="a"]');
  await playing(page);
  await page.click('#next');
  await expect(page.locator('#now')).toHaveText(/Burg D/);
  await expect(page.locator('li[data-place="d"]')).toHaveClass(/current/);
  await expect(page.locator('li[data-place="d"] .detail')).toBeVisible();
  await expect(page.locator('#play')).toHaveText('Pause');
  await page.click('#next');                      // end of the list: no effect
  await expect(page.locator('#now')).toHaveText(/Burg D/);
});

test('Von außen angehalten: Knopf zeigt Abspielen, Position bleibt', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await page.click('li[data-place="a"]');
  await page.waitForFunction(() => document.getElementById('audio').currentTime > 1);
  await page.evaluate(() => document.getElementById('audio').pause()); // what a call or pulled headphones do
  await expect(page.locator('#play')).toHaveText('Abspielen');
  const before = (await audio(page)).time;
  await page.waitForTimeout(500);
  expect((await audio(page)).time).toBe(before);
  await page.click('#play');
  await expect(page.locator('#play')).toHaveText('Pause');
  await page.waitForFunction(start => document.getElementById('audio').currentTime > start, before);
});

test('10 s zurück und Spulen', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await page.click('li[data-place="a"]');
  await playing(page);
  await page.click('#play');
  await expect(page.locator('#play')).toHaveText('Abspielen');
  await seekTo(page, 11);
  await expect(page.locator('#time')).toHaveText('0:11 / 0:12');
  await page.click('#back10');
  expect((await audio(page)).time).toBeCloseTo(1, 1);
  await expect(page.locator('#time')).toHaveText('0:01 / 0:12');
  await page.click('#back10');                    // never below zero
  expect((await audio(page)).time).toBe(0);
  await page.evaluate(() => {
    const seek = document.getElementById('seek');
    seek.value = String(Number(seek.max) / 2);
    seek.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect((await audio(page)).time).toBeCloseTo(6, 0);
  await expect(page.locator('#time')).toHaveText('0:06 / 0:12');
});

test('Der Regler folgt der Wiedergabe', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await page.click('li[data-place="a"]');
  await playing(page);
  await seekTo(page, 9);
  await page.waitForFunction(() => {
    const seek = document.getElementById('seek');
    return Number(seek.value) / Number(seek.max) > 0.74;
  });
  await expect(page.locator('#time')).toHaveText(/^0:(09|10) \/ 0:12$/);
});

test('Anderen Ort antippen wechselt sauber', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await page.click('li[data-place="a"]');
  await playing(page);
  await page.click('li[data-place="c"]');
  await expect(page.locator('#now')).toHaveText(/Ort C/);
  await expect(page.locator('#play')).toHaveText('Pause');
  await playing(page);
  const state = await audio(page);
  expect(state.src).toContain('audio/c.mp3');
  expect(state.time).toBeLessThan(3);
  await expect(page.locator('li[data-place="c"]')).toHaveClass(/current/);
  await expect(page.locator('li[data-place="a"]')).not.toHaveClass(/current/);
  await expect(page.locator('li[data-place="a"]')).not.toHaveClass(/heard/);
});

test('Denselben Ort noch einmal antippen fängt nicht von vorne an', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await page.click('li[data-place="a"]');
  await playing(page);
  await seekTo(page, 5);
  await page.click('li[data-place="a"]');
  expect((await audio(page)).time).toBeGreaterThanOrEqual(5);
  await expect(page.locator('#play')).toHaveText('Pause');
});

test('Der Player bleibt beim Wechsel der Ansicht und markiert den Ort in jeder Liste', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await page.click('li[data-place="c"]');
  await playing(page);
  await page.click('a.back');
  await expect(page.locator('h1')).toHaveText('London vom Bus aus');
  await expect(page.locator('#player')).toBeVisible();
  await expect(page.locator('#now')).toHaveText(/Ort C/);
  expect((await audio(page)).paused).toBe(false);
  await page.click('a[data-tour="zwei"]');
  await expect(page.locator('li[data-place="c"]')).toHaveClass(/current/);
  await page.click('#next');                      // c is the last place of tour zwei
  await expect(page.locator('#now')).toHaveText(/Ort C/);
});

test('Sperrbildschirm zeigt Titel, Reihe und Foto', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await page.click('li[data-place="a"]');
  await playing(page);
  const meta = await page.evaluate(() => ('mediaSession' in navigator && navigator.mediaSession.metadata
    ? { title: navigator.mediaSession.metadata.title, artist: navigator.mediaSession.metadata.artist,
        art: navigator.mediaSession.metadata.artwork.map(image => image.src) }
    : null));
  test.skip(meta === null, 'Media Session fehlt in diesem Browser');
  expect(meta.title).toBe('Ort A');
  expect(meta.artist).toBe('London-Busguide');
  expect(meta.art[0]).toContain('img/a.jpg');
});
