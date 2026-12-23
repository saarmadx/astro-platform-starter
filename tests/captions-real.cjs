// Runs the app's free captions on a video and saves the words.  node asr.cjs <dir> <video> <QualityButton> <out.json>
const { chromium } = require('playwright');
const fs = require('fs');
const [S, VID, Q, OUT] = process.argv.slice(2);
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (e) => console.log('pageerror', e.message.slice(0, 200)));
  await page.goto('http://localhost:' + (process.argv[6] || 4321) + '/studio');
  await page.evaluate(() => new Promise((r) => { const q = indexedDB.deleteDatabase('clipsmith'); q.onsuccess = q.onerror = q.onblocked = () => r(); }));
  await page.evaluate(() => localStorage.clear());
  await page.reload(); await page.waitForSelector('text=Turn one long video');
  await page.click('text=Captions only');
  await page.setInputFiles('main input[type=file][multiple]', `${S}/${VID}`); await page.waitForSelector('text=click to change');
  await page.$('[data-pill="more"][aria-expanded="false"]').then((e) => e && e.click()).then(() => page.click('summary:has-text("Caption settings")'));
  await page.locator(`button:has-text("${Q}")`).first().click();
  const t0 = Date.now();
  await page.click('button:has-text("Add captions")');
  let p;
  for (let i = 0; i < 2400; i++) {
    await page.waitForTimeout(2000);
    p = await page.evaluate(() => new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const a = o.result.transaction('projects').objectStore('projects').getAll(); a.onsuccess = () => res(a.result[0]); }; }));
    if (p?.transcript?.words?.length) break;
    const err = await page.locator('main .bg-red-500\\/15').first().innerText({ timeout: 300 }).catch(() => '');
    if (err) { console.log('ERROR', err.slice(0, 200)); break; }
  }
  fs.writeFileSync(`${S}/${OUT}`, JSON.stringify(p?.transcript?.words ?? []));
  console.log(`${Q} on ${VID}: ${p?.transcript?.words?.length ?? 0} words in ${Math.round((Date.now() - t0) / 1000)}s`);
  await browser.close();
})().catch((e) => { console.error('CRASH', e.message.slice(0, 300)); process.exit(1); });
