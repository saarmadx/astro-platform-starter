// Caption size and fine position: slider works, preview and export match.
const { chromium } = require('playwright');
const fs = require('fs');
const { execSync } = require('child_process');
const S = process.argv[2];
const words = JSON.parse(fs.readFileSync(S + '/hs_words.json'));
let pass = 0, fail = 0;
const check = (n, ok, info = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${info ? `  (${info})` : ''}`); };
const getP = (page) => page.evaluate(() => new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const a = o.result.transaction('projects').objectStore('projects').getAll(); a.onsuccess = () => res(a.result[0]); }; }));
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.route('**/api/transcribe', (r) => r.fulfill({ json: { language: 'english', words, segments: [{ start: 0.5, end: 39, text: 'x' }] } }));
  await page.goto('http://localhost:4321/studio');
  await page.evaluate(() => new Promise((r) => { const q = indexedDB.deleteDatabase('clipsmith'); q.onsuccess = q.onerror = q.onblocked = () => r(); }));
  await page.evaluate(() => localStorage.clear());
  await page.reload(); await page.waitForSelector('text=Turn one long video');
  await page.click('text=Captions only');
  await page.setInputFiles('main input[type=file][multiple]', S + '/hs.mp4'); await page.waitForSelector('text=click to change');
  await page.$('[data-pill="shape"][aria-expanded="false"]').then((e) => e && e.click()).then(() => page.click('button:has-text("9:16")'));
  await page.$('[data-pill="more"][aria-expanded="false"]').then((e) => e && e.click()).then(() => page.click('summary:has-text("Caption settings")')); await page.click('text=OpenAI (paid, faster)');
  await page.click('button:has-text("Add captions")');
  await page.waitForSelector('.tl-seg', { timeout: 120000 }); await page.waitForTimeout(1200);
  await page.addStyleTag({ content: '.ed-bigplay{display:none!important}' });
  const setRange = async (label, v) => page.locator(`input[aria-label="${label}"]`).evaluate((el, v) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
  for (const [scale, off, name] of [[1, 0, 'normal'], [0.7, -0.15, 'small_up'], [1.3, 0.1, 'big_down']]) {
    await page.click('.ed-tab:has-text("Captions")'); await page.waitForTimeout(200);
    await setRange('Caption size', scale); await setRange('Move captions up or down', off); await page.waitForTimeout(400);
    const p = await getP(page);
    check(`${name}: saved`, Math.abs((p.style.captionScale ?? 1) - scale) < 1e-6 && Math.abs((p.style.captionOffset ?? 0) - off) < 1e-6);
    await page.evaluate(() => { const v = document.querySelector('video[data-active]'); v.pause(); v.currentTime = 5; }); await page.waitForTimeout(900);
    await page.locator('.ed-frame canvas').screenshot({ path: `${S}/lk_${name}_prev.png` });
    await page.click('.ed-export'); await page.waitForTimeout(300);
    await page.locator('button:has-text("720p")').first().click();
    const dl = page.waitForEvent('download', { timeout: 600000 });
    await page.click('button:has-text("Export MP4")');
    await (await dl).saveAs(`${S}/lk_${name}.mp4`);
    execSync(`ffmpeg -loglevel error -y -ss 4.5 -i "${S}/lk_${name}.mp4" -frames:v 1 "${S}/lk_${name}_out.png"`);
  }
  const p = await getP(page);
  check('remembered for next video', JSON.parse(await page.evaluate(() => localStorage.getItem('clipsmith.lastStyle'))).captionScale === 1.3);
  check('no page errors', errs.length === 0, errs.join(' | ').slice(0, 200));
  console.log(`\n${pass}/${pass + fail} checks passed`);
  await browser.close();
})().catch((e) => { console.error('CRASH', e.message.slice(0, 400)); process.exit(1); });
