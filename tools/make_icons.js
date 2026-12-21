// Renders app/icons/icon-512.png and icon-192.png from tools/icon.html.
// Usage: node tools/make_icons.js
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');

(async () => {
  fs.mkdirSync(path.join(root, 'app', 'icons'), { recursive: true });
  const browser = await chromium.launch();
  for (const size of [512, 192]) {
    const page = await browser.newPage({ viewport: { width: 512, height: 512 }, deviceScaleFactor: size / 512 });
    await page.goto('file://' + path.join(root, 'tools', 'icon.html'));
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(root, 'app', 'icons', `icon-${size}.png`) });
    await page.close();
  }
  await browser.close();
})();
