const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const SITE = path.join(__dirname, '.site');
const MEDIA = 7; // a: clip, photo, thumbnail; b: clip; c: clip, photo, thumbnail; d: nothing

function rebuild(...args) {
  execFileSync('python3', [path.join(__dirname, 'make_fixture.py'), ...args], { stdio: 'ignore' });
}

// Really no network: the browser is offline and the server has nothing left to hand out,
// so whatever still shows up or plays must come from the caches.
async function withoutNetwork(context, body) {
  const away = SITE + '.weg';
  await context.setOffline(true);
  fs.renameSync(SITE, away);
  try {
    await body();
  } finally {
    fs.renameSync(away, SITE);
    await context.setOffline(false);
  }
}

// Records what the page itself fetches, in every browser and with a service worker in between.
async function recordFetches(page) {
  await page.addInitScript(() => {
    window.__fetched = [];
    const original = window.fetch;
    window.fetch = (input, init) => {
      window.__fetched.push(String((input && input.url) || input));
      return original.call(window, input, init);
    };
  });
}

function fetchedMedia(page) {
  return page.evaluate(() => window.__fetched.filter(url => /\/(audio|img)\//.test(url)));
}

const box = page => page.locator('#offline');
const position = page => page.evaluate(() => document.getElementById('audio').currentTime);

test('Speichern, dann ohne Netz laden, abspielen und spulen', async ({ page, context }) => {
  await page.goto('/');
  await expect(box(page)).toHaveAttribute('data-state', 'leer');
  await expect(box(page).locator('p')).toHaveText(
    'Noch nicht auf diesem Handy gespeichert. Bitte einmal im WLAN speichern (etwa 1 MB).');
  await expect(page.locator('#save')).toHaveText('Jetzt speichern');
  await page.click('#save');
  await expect(box(page)).toHaveAttribute('data-state', 'fertig');
  await expect(box(page).locator('p')).toHaveText('Alles gespeichert. Die App läuft jetzt ohne Internet.');
  await expect(page.locator('#save')).toHaveCount(0);

  await withoutNetwork(context, async () => {
    await page.reload();
    await expect(box(page)).toHaveAttribute('data-state', 'fertig');
    await page.click('a[data-tour="eins"]');
    await page.click('li[data-place="a"] .rowhead');
    await expect.poll(() => position(page)).toBeGreaterThan(0);
    await page.evaluate(() => { document.getElementById('audio').currentTime = 8; });
    await expect.poll(() => position(page)).toBeGreaterThan(8);
    for (const picture of ['img.thumb', 'img.photo']) {
      await expect.poll(() => page.evaluate(
        selector => document.querySelector(selector).naturalWidth, `li[data-place="a"] ${picture}`)).toBeGreaterThan(0);
    }
  });
});

test('Abbruch beim Speichern: Meldung, zweiter Versuch lädt nur Fehlendes', async ({ page }) => {
  await recordFetches(page);
  await page.goto('/');
  const clip = path.join(SITE, 'audio', 'c.mp3');
  fs.renameSync(clip, clip + '.weg');
  try {
    await page.click('#save');
    await expect(box(page)).toHaveAttribute('data-state', 'fehler');
    await expect(box(page).locator('p')).toHaveText('Das Speichern ist abgebrochen. Ist das WLAN weg?');
    await expect(page.locator('#save')).toHaveText('Nochmal versuchen');
  } finally {
    fs.renameSync(clip + '.weg', clip);
  }
  await page.evaluate(() => { window.__fetched.length = 0; });
  await page.click('#save');
  await expect(box(page)).toHaveAttribute('data-state', 'fertig');
  const fetched = await fetchedMedia(page);
  expect(fetched).toHaveLength(1);
  expect(fetched[0]).toContain('audio/c.mp3');
});

test('Nach einem Abbruch zeigt der nächste Start, wie viel schon da ist', async ({ page }) => {
  await page.goto('/');
  const clip = path.join(SITE, 'audio', 'c.mp3');
  fs.renameSync(clip, clip + '.weg');
  try {
    await page.click('#save');
    await expect(box(page)).toHaveAttribute('data-state', 'fehler');
  } finally {
    fs.renameSync(clip + '.weg', clip);
  }
  await page.reload();
  await expect(box(page)).toHaveAttribute('data-state', 'teilweise');
  await expect(box(page).locator('p')).toHaveText(`${MEDIA - 1} von ${MEDIA} gespeichert.`);
  await expect(page.locator('#save')).toHaveText('Weiter speichern');
});

test('Ohne Netz beim Speichern: Meldung, mit Netz klappt der zweite Versuch', async ({ page, context }) => {
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await withoutNetwork(context, async () => {
    await page.click('#save');
    await expect(box(page)).toHaveAttribute('data-state', 'fehler');
  });
  await page.click('#save');
  await expect(box(page)).toHaveAttribute('data-state', 'fertig');
});

test('Neu vertonte Datei: teilweise, nur die neue wird geladen, alte fliegt raus', async ({ page }) => {
  await recordFetches(page);
  await page.goto('/');
  await page.click('#save');
  await expect(box(page)).toHaveAttribute('data-state', 'fertig');
  const oldClip = (await page.evaluate(() => mediaUrls())).find(url => url.includes('audio/a.mp3'));
  rebuild('--variant', '2');
  try {
    // The old worker still answers this load. The new one installs, takes over, and the app reloads itself.
    await page.reload();
    await expect(box(page)).toHaveAttribute('data-state', 'teilweise', { timeout: 15000 });
    await expect(box(page).locator('p')).toHaveText(`${MEDIA - 1} von ${MEDIA} gespeichert.`);
    await page.evaluate(() => { window.__fetched.length = 0; });
    await page.click('#save');
    await expect(box(page)).toHaveAttribute('data-state', 'fertig');
    const fetched = await fetchedMedia(page);
    expect(fetched).toHaveLength(1);
    expect(fetched[0]).toContain('audio/a.mp3');
    expect(fetched[0]).not.toContain(oldClip);
    const keys = await page.evaluate(async () => (await (await caches.open('busguide-media-v1')).keys()).map(r => r.url));
    expect(keys).toHaveLength(MEDIA);
    expect(keys.filter(url => url.includes('audio/a.mp3'))).toHaveLength(1);
  } finally {
    rebuild();
  }
});

test('Eine neue Fassung unterbricht keine laufende Aufnahme', async ({ page }) => {
  await page.goto('/');
  await page.click('#save');
  await expect(box(page)).toHaveAttribute('data-state', 'fertig');
  await page.reload(); // now the page is under the worker's control from its first byte
  await page.click('a[data-tour="eins"]');
  await page.click('li[data-place="a"] .rowhead');
  await expect.poll(() => position(page)).toBeGreaterThan(0);
  await page.evaluate(() => { window.__sameLoad = true; });
  rebuild('--variant', '2');
  try {
    await page.evaluate(async () => {
      const changed = new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve));
      await (await navigator.serviceWorker.getRegistration()).update();
      await changed;
    });
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.__sameLoad === true)).toBe(true);
    expect(await page.evaluate(() => document.getElementById('audio').paused)).toBe(false);
  } finally {
    rebuild();
  }
});

test('Ohne Cache-Speicher: Hinweis, Anhören geht weiter', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, 'caches', { value: undefined }); });
  await page.goto('/');
  await expect(box(page)).toHaveAttribute('data-state', 'ohne');
  await expect(box(page)).toHaveText('Dieser Browser kann nicht offline speichern.');
  await expect(page.locator('#save')).toHaveCount(0);
  await page.click('a[data-tour="eins"]');
  await page.click('li[data-place="a"] .rowhead');
  await expect.poll(() => position(page)).toBeGreaterThan(0);
});

test('Ort ohne Aufnahme zählt beim Speichern nicht mit', async ({ page }) => {
  await page.goto('/');
  await expect(box(page)).toHaveAttribute('data-state', 'leer'); // the app has loaded its data
  const urls = await page.evaluate(() => mediaUrls());
  expect(urls).toHaveLength(MEDIA);
  expect(urls.filter(url => /\/d[._]/.test(url))).toHaveLength(0);
  await page.click('#save');
  await expect(box(page)).toHaveAttribute('data-state', 'fertig');
  expect(await page.evaluate(() => savedCount())).toBe(MEDIA);
});

test('Manifest und Icons für den Startbildschirm', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', 'manifest.webmanifest');
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', 'icons/icon-192.png');
  const manifest = await (await request.get('/manifest.webmanifest')).json();
  expect(manifest).toMatchObject({
    name: 'London-Busguide', short_name: 'Busguide', display: 'standalone',
    background_color: '#101112', theme_color: '#101112',
  });
  expect(manifest.icons.map(icon => icon.sizes).sort()).toEqual(['192x192', '512x512']);
  for (const icon of manifest.icons) {
    const answer = await request.get('/' + icon.src);
    expect(answer.status()).toBe(200);
    expect(answer.headers()['content-type']).toBe('image/png');
  }
});

// Every app of one GitHub Pages account lives under the same origin and shares its cache storage.
test('Der Offline-Speicher anderer Apps unter derselben Adresse bleibt unberührt, auch nach einem Update', async ({ page }) => {
  await page.goto('/gibt-es-nicht'); // a page of this origin without the app: nothing is installed yet
  await page.evaluate(async () => {
    for (const name of ['shell-v1', 'audio-v1', 'zahlen-v3', 'shell-0123456789ab', 'media-v1']) {
      await (await caches.open(name)).put('/x', new Response('x'));
    }
  });
  // The app reloads itself after an update; a look taken in that moment is simply taken again.
  const names = () => page.evaluate(() => caches.keys()).catch(() => []);
  const own = async () => (await names()).filter(name => name.startsWith('busguide-shell-'));
  await page.goto('/');
  await expect(box(page)).toHaveAttribute('data-state', 'leer');
  // The app's own names from before it had a prefix are cleared away once.
  await expect.poll(names).not.toContain('shell-0123456789ab');
  await expect.poll(names).not.toContain('media-v1');
  expect(await names()).toEqual(expect.arrayContaining(['shell-v1', 'audio-v1', 'zahlen-v3']));
  const before = await own();
  expect(before).toHaveLength(1);
  rebuild('--variant', '2');
  try {
    await page.reload();
    await expect.poll(async () => { const now = await own(); return now.length === 1 && now[0] !== before[0]; },
      { timeout: 15000 }).toBe(true);
    await expect(box(page)).toHaveAttribute('data-state', 'leer');
    await expect.poll(names).toEqual(expect.arrayContaining(['shell-v1', 'audio-v1', 'zahlen-v3']));
  } finally {
    rebuild();
  }
});

test('Speicher des Geräts voll: die Meldung nennt den Speicher, nicht das WLAN', async ({ page }) => {
  // A full device cannot be produced in a test, so the browser's refusal is handed in.
  await page.addInitScript(() => {
    Cache.prototype.put = () => Promise.reject(new DOMException('voll', 'QuotaExceededError'));
  });
  await page.goto('/');
  await page.click('#save');
  await expect(box(page)).toHaveAttribute('data-state', 'voll');
  await expect(box(page).locator('p')).toHaveText('Das Speichern ist abgebrochen. Der Speicher des Handys ist voll.');
  await expect(page.locator('#save')).toHaveText('Nochmal versuchen');
});

test('Nicht gespeicherte Aufnahme ohne Netz: Hinweis statt stummem Player', async ({ page, context }) => {
  await page.goto('/#/tour/eins');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await expect(page.locator('#trouble')).toBeHidden();
  await withoutNetwork(context, async () => {
    await page.click('li[data-place="a"] .rowhead');
    await expect(page.locator('#trouble')).toHaveText('Diese Aufnahme ist nicht gespeichert. Ohne Internet lässt sie sich nicht abspielen.');
    await expect(page.locator('#play')).toHaveText('Abspielen');
  });
  await page.click('li[data-place="c"] .rowhead'); // back online: the next place plays, the note goes
  await expect.poll(() => page.evaluate(() => document.getElementById('audio').paused)).toBe(false);
  await expect(page.locator('#trouble')).toBeHidden();
  await expect(page.locator('#play')).toHaveText('Pause');
});
