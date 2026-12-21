// Takes phone-sized screenshots of a running site for a visual check: node tests/shots.js <baseUrl> <outDir>
const { chromium } = require('playwright');

(async () => {
  const [base, out] = process.argv.slice(2);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const shots = [['start', '/#/'], ['tour', '/#/tour/' + (process.argv[4] || 'eins')], ['alle', '/#/alle'], ['nachweise', '/#/bildnachweise']];
  for (const [name, hash] of shots) {
    await page.goto(base + hash);
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => document.fonts.ready);
    if (name === 'tour') {
      const first = page.locator('#stops > li[data-place] .rowhead').first();
      await first.click();
      await page.waitForTimeout(400);
    }
    await page.screenshot({ path: `${out}/${name}.png` });
  }
  await browser.close();
})();
