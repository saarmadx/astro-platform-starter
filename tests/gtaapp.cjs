// WASTED screen in the picture (no laugh, calm talking) -> scanning finds it and a clip is made there.
const { chromium } = require('playwright');
const fs = require('fs');
const S = process.argv[2];
const words = JSON.parse(fs.readFileSync(S + '/hs_words.json')).map((w) => ({ ...w, text: w.text.replace('!', '') }));
let pass = 0, fail = 0;
const check = (n, ok, info = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${info ? `  (${info})` : ''}`); };
const getP = (page) => page.evaluate(() => new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const a = o.result.transaction('projects').objectStore('projects').getAll(); a.onsuccess = () => res(a.result[0]); }; }));
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.route('**/api/transcribe', (r) => r.fulfill({ json: { language: 'english', words, segments: [{ start: 0.5, end: 39, text: words.map((w) => w.text).join(' ') }] } }));
  await page.goto('http://localhost:4321/studio');
  await page.evaluate(() => new Promise((r) => { const q = indexedDB.deleteDatabase('clipsmith'); q.onsuccess = q.onerror = q.onblocked = () => r(); }));
  await page.evaluate(() => localStorage.clear());
  await page.reload(); await page.waitForSelector('text=Turn one long video');
  await page.setInputFiles('main input[type=file][multiple]', S + '/gta_test.mp4'); await page.waitForSelector('text=click to change');
  await page.$('[data-pill="more"][aria-expanded="false"]').then((e) => e && e.click()); check('off for Funny only', !(await page.locator('input[data-game-scan]').isChecked()));
  await page.$('[data-pill="find"][aria-expanded="false"]').then((e) => e && e.click()).then(() => page.click('[data-modes] button:has-text("Gaming")')); await page.waitForTimeout(200);
  await page.$('[data-pill="more"][aria-expanded="false"]').then((e) => e && e.click()); check('switches on by itself when Gaming is picked', await page.locator('input[data-game-scan]').isChecked());
  await page.$('[data-pill="find"][aria-expanded="false"]').then((e) => e && e.click()).then(() => page.click('[data-modes] button:has-text("Funny")')); // only Gaming
  await page.$('[data-pill="pick"][aria-expanded="false"]').then((e) => e && e.click()).then(() => page.click('button:has-text("Laugh detector")'));
  await page.$('[data-pill="more"][aria-expanded="false"]').then((e) => e && e.click()).then(() => page.click('summary:has-text("Caption settings")')); await page.click('text=OpenAI (paid, faster)');
  await page.click('button:has-text("Get clips in 1 click")');
  const steps = new Set();
  for (let i = 0; i < 120; i++) {
    await page.waitForTimeout(1000);
    const m = (await page.locator('main').innerText()).match(/Looking for WASTED[^\n]*/); if (m) steps.add('seen');
    const p = await getP(page); if (p?.status === 'ready' && p.clips.length) break;
  }
  const p = await getP(page);
  check('scanning step ran', steps.size > 0 || !!p.gameScreens);
  check('found the WASTED screen at 30 s', (p.gameScreens ?? []).some((g) => g.t >= 29.5 && g.t <= 31.5), JSON.stringify(p.gameScreens));
  check('only that one (no false alarms in normal gameplay)', (p.gameScreens ?? []).length === 1);
  const c = p.clips.find((x) => x.start <= 29 && x.end >= 32);
  check('a clip covers the death', !!c, p.clips.map((x) => `${x.start.toFixed(1)}-${x.end.toFixed(1)}: ${x.reason}`).join(' | '));
  check('the clip says why', !!c && /WASTED/.test(c.reason));
  check('no page errors', errs.length === 0, errs.join(' | ').slice(0, 200));
  console.log(`\n${pass}/${pass + fail} checks passed`);
  await browser.close();
})().catch((e) => { console.error('CRASH', e.message.slice(0, 400)); process.exit(1); });
