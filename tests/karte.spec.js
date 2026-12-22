const { test, expect } = require('@playwright/test');

// Fixture map: tour "eins" runs north along longitude -0.12 past a (east of it), c (west) and d (on it).
const A = { latitude: 51.505, longitude: -0.119 };
const NEAR_C = { latitude: 51.5061, longitude: -0.1211, accuracy: 20 }; // about 13 m from c
const FAR = { latitude: 53.55, longitude: 10.0, accuracy: 15 };          // hundreds of kilometres away
const METRES_A_TO_D = 233.1; // 0.002 degrees north and 0.001 degrees west of a

async function centre(page, selector) {
  const box = await page.locator(selector).boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function pixelsPerMetre(page) {
  const bar = page.locator('#scale');
  const width = (await bar.boundingBox()).width;
  return width / Number(await bar.getAttribute('data-metres'));
}

async function openMap(page, context, position) {
  if (position) {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation(position);
  }
  await page.goto('/#/tour/eins/karte');
  await expect(page.locator('#map svg')).toBeVisible();
}

test('Die Tour hat die Reiter Liste und Karte', async ({ page }) => {
  await page.goto('/#/tour/eins');
  await expect(page.locator('#tabs a[aria-current="page"]')).toHaveText('Liste');
  await page.click('#tabs a[data-tab="karte"]');
  await expect(page).toHaveURL(/#\/tour\/eins\/karte$/);
  await expect(page.locator('#map svg')).toBeVisible();
  await expect(page.locator('#stops')).toHaveCount(0);
  await expect(page.locator('#tabs a[aria-current="page"]')).toHaveText('Karte');
  await page.click('#tabs a[data-tab="liste"]');
  await expect(page.locator('#stops')).toBeVisible();
  await expect(page.locator('#map')).toHaveCount(0);
});

test('Die Karte zeigt Strecke, Fußweg, Orte mit Namen, Wasser und Park', async ({ page, context }) => {
  await openMap(page, context);
  await expect(page.locator('#map polyline.bus')).toHaveCount(1);
  await expect(page.locator('#map polyline.walk')).toHaveCount(1);
  await expect(page.locator('#map polygon.water')).toHaveCount(1);
  await expect(page.locator('#map polygon.park')).toHaveCount(1);
  await expect(page.locator('#map g.spot')).toHaveCount(3);
  await expect(page.locator('#map g.spot[data-place="a"] text')).toHaveText('Ort A');
  await expect(page.locator('#map g.spot[data-place="c"] text')).toHaveText('C kurz');
  await expect(page.locator('#map text.label')).toHaveText('Testfluss');
});

test('Die Karte ist maßstäblich, in beide Richtungen gleich', async ({ page, context }) => {
  await openMap(page, context);
  const scale = await pixelsPerMetre(page);
  const a = await centre(page, 'g.spot[data-place="a"] circle');
  const c = await centre(page, 'g.spot[data-place="c"] circle');
  const d = await centre(page, 'g.spot[data-place="d"] circle');
  expect(Math.hypot(a.x - d.x, a.y - d.y) / METRES_A_TO_D / scale).toBeCloseTo(1, 1);
  expect(Math.abs(a.y - c.y) / 111.3 / scale).toBeCloseTo(1, 1);   // 0.001 degrees north
  expect(Math.abs(a.x - c.x) / 138.6 / scale).toBeCloseTo(1, 1);   // 0.002 degrees west at 51.5 north
  await expect(page.locator('#scale')).toHaveText(/^\d+ m$/);
});

test('Die Fahrtrichtung zeigt nach oben, auch nach dem Richtungswechsel', async ({ page, context }) => {
  await openMap(page, context);
  let a = await centre(page, 'g.spot[data-place="a"] circle');
  let c = await centre(page, 'g.spot[data-place="c"] circle');
  let d = await centre(page, 'g.spot[data-place="d"] circle');
  expect(d.y).toBeLessThan(a.y);   // the tour runs from a to d: d lies ahead, so further up
  expect(c.x).toBeLessThan(a.x);   // c lies west of a: left while north is up
  await expect(page.locator('#north')).toHaveAttribute('data-heading', '0');
  await page.click('#turn');
  await expect(page.locator('#north')).toHaveAttribute('data-heading', '180');
  a = await centre(page, 'g.spot[data-place="a"] circle');
  c = await centre(page, 'g.spot[data-place="c"] circle');
  d = await centre(page, 'g.spot[data-place="d"] circle');
  expect(a.y).toBeLessThan(d.y);
  expect(c.x).toBeGreaterThan(a.x);
  await expect(page).toHaveURL(/#\/tour\/eins\/karte$/);
});

test('Die Karte beginnt am Einstieg', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 420 });
  await openMap(page, context);
  await expect(page.locator('g.spot[data-place="a"] circle')).toBeInViewport();
});

test('Antippen eines Ortes auf der Karte spielt ihn und markiert ihn', async ({ page, context }) => {
  await openMap(page, context);
  await page.click('g.spot[data-place="a"]');
  await expect(page.locator('#player')).toBeVisible();
  await expect(page.locator('#now')).toHaveText('Ort A');
  await expect(page.locator('g.spot[data-place="a"]')).toHaveClass(/current/);
  await expect.poll(() => page.evaluate(() => document.getElementById('audio').paused)).toBe(false);
  await expect(page.locator('g.spot[data-place="d"]')).toHaveClass(/pending/); // d has no recording yet
});

test('Standort anzeigen setzt den Punkt maßstäblich und nennt den nächsten Ort', async ({ page, context }) => {
  await openMap(page, context, NEAR_C);
  await expect(page.locator('#me')).toHaveCount(0);
  await page.click('#locate');
  await expect(page.locator('#me')).toBeVisible();
  await expect(page.locator('#where')).toHaveText(/Am nächsten: Ort C, 15 m/);
  await expect(page.locator('#locate')).toHaveText('Standort ausblenden');
  const scale = await pixelsPerMetre(page);
  const me = await centre(page, '#me .dot');
  const c = await centre(page, 'g.spot[data-place="c"] circle');
  expect(Math.hypot(me.x - c.x, me.y - c.y) / scale).toBeGreaterThan(9);
  expect(Math.hypot(me.x - c.x, me.y - c.y) / scale).toBeLessThan(17);
  const ring = await page.locator('#me .ring').boundingBox();
  expect(ring.width / 2 / scale / 20).toBeCloseTo(1, 1); // the ring shows the 20 m accuracy to scale
});

test('Der Punkt wandert mit', async ({ page, context }) => {
  await openMap(page, context, NEAR_C);
  await page.click('#locate');
  await expect(page.locator('#where')).toHaveText(/Ort C/);
  const before = await centre(page, '#me .dot');
  await context.setGeolocation({ ...A, accuracy: 10 });
  await expect(page.locator('#where')).toHaveText(/Am nächsten: Ort A, 0 m/);
  const after = await centre(page, '#me .dot');
  expect(after.y).toBeGreaterThan(before.y); // a lies south of c, so further down
});

test('Standort ausblenden nimmt den Punkt weg und hört auf zu orten', async ({ page, context }) => {
  await page.addInitScript(() => {
    window.__cleared = 0;
    const clear = navigator.geolocation.clearWatch.bind(navigator.geolocation);
    navigator.geolocation.clearWatch = id => { window.__cleared += 1; clear(id); };
  });
  await openMap(page, context, NEAR_C);
  await page.click('#locate');
  await expect(page.locator('#me')).toBeVisible();
  await page.click('#locate');
  await expect(page.locator('#me')).toHaveCount(0);
  await expect(page.locator('#where')).toHaveText('');
  expect(await page.evaluate(() => window.__cleared)).toBe(1);
  await page.click('#locate');
  await expect(page.locator('#me')).toBeVisible();
  await page.click('#tabs a[data-tab="liste"]'); // leaving the map stops it too
  await expect(page.locator('#stops')).toBeVisible();
  expect(await page.evaluate(() => window.__cleared)).toBe(2);
});

test('Weit weg von der Strecke: Entfernung statt Punkt', async ({ page, context }) => {
  await openMap(page, context, FAR);
  await page.click('#locate');
  await expect(page.locator('#where')).toHaveText(/Du bist etwa 7\d\d km von dieser Strecke entfernt/);
  await expect(page.locator('#me')).toHaveCount(0);
});

for (const [code, text] of [[1, /gesperrt/], [2, /Noch kein Standort gefunden/], [3, /Noch kein Standort gefunden/]]) {
  test(`Ortung scheitert mit Fehler ${code}: die Karte sagt, was los ist`, async ({ page, context }) => {
    // The browser's own permission dialog cannot be driven from a test, so the failure is handed in.
    await page.addInitScript(failure => {
      navigator.geolocation.watchPosition = (ok, fail) => { setTimeout(() => fail({ code: failure }), 10); return 7; };
    }, code);
    await openMap(page, context);
    await page.click('#locate');
    await expect(page.locator('#where')).toHaveText(text);
    await expect(page.locator('#me')).toHaveCount(0);
  });
}

test('Die Karte läuft ohne Netz', async ({ page, context }) => {
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await context.setOffline(true);
  await page.goto('/#/tour/eins/karte');
  await page.reload();
  await expect(page.locator('#map polyline.bus')).toHaveCount(1);
  await context.setOffline(false);
});

test('Die Bildnachweise nennen die Herkunft der Kartendaten', async ({ page }) => {
  await page.goto('/#/bildnachweise');
  await expect(page.locator('.page')).toContainText('Karte: © OpenStreetMap-Mitwirkende');
});

// The page for trying the location at home: two points set on the spot, kept on this device only.
test('Standort ausprobieren: zwei Punkte setzen, Abstand lesen, Punkte bleiben und lassen sich löschen', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 52.0, longitude: 9.0, accuracy: 8 });
  await page.goto('/');
  await page.click('.foot a[href="#/probe"]');
  await expect(page.locator('h1')).toHaveText('Standort ausprobieren');
  await expect(page.locator('#set1')).toBeDisabled();
  await page.click('#locate');
  await expect(page.locator('#where')).toHaveText(/Genauigkeit etwa 8 m/);
  await page.click('#set1');
  await expect(page.locator('#where')).toHaveText(/Punkt 1: 0 m/);
  await context.setGeolocation({ latitude: 52.0009, longitude: 9.0, accuracy: 8 }); // 100 m further north
  await expect(page.locator('#where')).toHaveText(/Punkt 1: 100 m/);
  await page.click('#set2');
  await expect(page.locator('#where')).toHaveText(/Punkt 1: 100 m. Punkt 2: 0 m/);
  const scale = await pixelsPerMetre(page);
  const one = await centre(page, 'g.spot[data-place="1"] circle');
  const two = await centre(page, 'g.spot[data-place="2"] circle');
  expect(Math.abs(one.x - two.x)).toBeLessThan(1);
  expect((one.y - two.y) / scale / 100.2).toBeCloseTo(1, 1); // point 2 lies 100 m north: further up
  await page.reload();
  await expect(page.locator('#map g.spot')).toHaveCount(2); // kept, and shown without a position
  await page.click('#clear');
  await expect(page.locator('#map g.spot')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('#map g.spot')).toHaveCount(0);
});

test('Wer die Karte selbst verschiebt, kommt mit „Zu mir“ zurück zum Standort', async ({ page, context }) => {
  await openMap(page, context, NEAR_C);
  await page.click('#locate');
  await expect(page.locator('#me')).toBeVisible();
  await expect(page.locator('#tome')).toBeHidden(); // the map follows by itself
  await page.mouse.move(200, 400);
  await page.mouse.wheel(0, 120);
  await context.setGeolocation({ ...A, accuracy: 10 });
  await expect(page.locator('#tome')).toBeVisible();
  await page.click('#tome');
  await expect(page.locator('#tome')).toBeHidden();
  await expect(page.locator('#me .dot')).toBeInViewport();
});

test('Namen dicht beieinander liegender Orte verdecken weder einander noch die Punkte', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 52.0, longitude: 9.0, accuracy: 5 });
  await page.goto('/#/probe');
  await page.click('#locate');
  await page.click('#set1');
  await context.setGeolocation({ latitude: 52.0, longitude: 9.00006, accuracy: 5 }); // about 4 m further east
  await expect(page.locator('#where')).toHaveText(/Punkt 1: 4 m/);
  await page.click('#set2');
  await page.click('#locate'); // hide the own position: only the two points remain
  await expect(page.locator('#me')).toHaveCount(0);
  const boxes = {};
  for (const id of ['1', '2']) {
    boxes['name' + id] = await page.locator(`g.spot[data-place="${id}"] text`).boundingBox();
    boxes['dot' + id] = await page.locator(`g.spot[data-place="${id}"] circle`).boundingBox();
  }
  const apart = (a, b) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
  expect(apart(boxes.name1, boxes.name2)).toBe(true);
  expect(apart(boxes.name1, boxes.dot2)).toBe(true);
  expect(apart(boxes.name2, boxes.dot1)).toBe(true);
});

test('Standort ausprobieren: die Knöpfe bleiben sichtbar, wenn der Standort erscheint', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 52.0, longitude: 9.0, accuracy: 6 });
  await page.goto('/#/probe');
  await page.click('#locate');
  await expect(page.locator('#me')).toBeVisible();
  await expect(page.locator('#set1')).toBeInViewport();
  await expect(page.locator('h1')).toBeInViewport();
});

test('Am Zeitregler ziehen lässt die Karte weiter mitlaufen, die Karte selbst verschieben nicht', async ({ page, context }) => {
  await openMap(page, context, NEAR_C);
  await page.click('g.spot[data-place="a"]'); // brings up the player with its slider
  await page.click('#locate');
  await expect(page.locator('#me')).toBeVisible();
  await page.locator('#seek').dispatchEvent('touchmove');
  await context.setGeolocation({ ...A, accuracy: 10 });
  await expect(page.locator('#where')).toHaveText(/Ort A/);
  await expect(page.locator('#tome')).toBeHidden();
  await page.locator('#map').dispatchEvent('touchmove');
  await context.setGeolocation(NEAR_C);
  await expect(page.locator('#where')).toHaveText(/Ort C/);
  await expect(page.locator('#tome')).toBeVisible();
});
