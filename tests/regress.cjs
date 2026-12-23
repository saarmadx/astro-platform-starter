// Main flows still work: Get clips, editor settings stay, effects export, Export all queue, remembered settings.
const { chromium } = require('playwright');
const fs = require('fs');
const { execSync } = require('child_process');
const S = process.argv[2];
const words = JSON.parse(fs.readFileSync(S + '/hs_words.json'));
let pass = 0, fail = 0;
const check = (n, ok, info = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${info ? `  (${info})` : ''}`); };
const getP = (page) => page.evaluate(() => new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const a = o.result.transaction('projects').objectStore('projects').getAll(); a.onsuccess = () => res(a.result.sort((x, y) => y.createdAt - x.createdAt)[0]); }; }));
const probe = (f) => +execSync(`ffprobe -v error -show_entries format=duration -of csv=p=0 "${f}"`).toString().trim();
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  const downloads = []; page.on('download', (d) => downloads.push(d));
  await page.route('**/api/transcribe', (r) => r.fulfill({ json: { language: 'english', words, segments: [{ start: 0.5, end: 39, text: words.map((w) => w.text).join(' ') }] } }));
  await page.goto('http://localhost:4321/studio');
  await page.evaluate(() => new Promise((r) => { const q = indexedDB.deleteDatabase('clipsmith'); q.onsuccess = q.onerror = q.onblocked = () => r(); }));
  await page.evaluate(() => localStorage.clear());
  await page.reload(); await page.waitForSelector('text=Turn one long video');
  check('home loads with new name', (await page.title()).includes('Ocean Flow'));
  // ---- Get clips with the laugh detector
  await page.setInputFiles('main input[type=file][multiple]', S + '/hs.mp4'); await page.waitForSelector('text=click to change');
  await page.$('[data-pill="pick"][aria-expanded="false"]').then((e) => e && e.click()).then(() => page.click('button:has-text("Laugh detector")'));
  await page.$('[data-pill="more"][aria-expanded="false"]').then((e) => e && e.click()).then(() => page.click('summary:has-text("Caption settings")')); await page.click('text=OpenAI (paid, faster)');
  await page.click('button:has-text("Get clips in 1 click")');
  await page.waitForFunction(() => document.querySelectorAll('main .panel.group').length > 0, null, { timeout: 120000 });
  for (let i = 0; i < 60; i++) { const p = await getP(page); if (p.status === 'ready') break; await page.waitForTimeout(1000); }
  let p = await getP(page);
  check('Get clips finds a clip around the laugh', p.clips.some((c) => c.start <= 27 && c.end >= 28), p.clips.map((c) => `${c.start.toFixed(1)}-${c.end.toFixed(1)}`).join(', '));
  // ---- editor: settings stay
  await page.locator('main .panel.group').first().click(); await page.waitForSelector('.tl-seg'); await page.waitForTimeout(1200);
  await page.locator('label:has-text("Auto emoji") input, label:has-text("Auto emoji") button[role=switch]').first().click();
  await page.click('.ed-tab:has-text("Layout")'); await page.waitForTimeout(200);
  await page.locator('button:has-text("Facecam")').first().click(); await page.waitForTimeout(1500);
  p = await getP(page);
  check('editor changes stick (emoji off, facecam)', p.style.emojis === false && p.style.layout === 'split');
  await page.locator('button:has-text("Follow")').first().click();
  // ---- every effect at once + hook-first, export
  const c0 = p.clips[0];
  await page.evaluate((id) => new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const st = o.result.transaction('projects', 'readwrite').objectStore('projects'); const a = st.getAll(); a.onsuccess = () => { const p = a.result[0]; p.clips = p.clips.map((c) => c.id !== id ? c : { ...c, zooms: [{ start: c.start + 2, end: c.start + 4, scale: 1.3 }], sfx: [{ t: c.start + 3, kind: 'boom' }], shakes: [{ t: c.start + 5, kind: 'both' }], freeze: { seconds: 1.5, text: 'He never recovered 💀' }, replay: { start: c.end - 3, end: c.end - 1, speed: 0.6 }, hookTitle: { text: 'WAIT FOR IT', seconds: 2 }, transition: { kind: 'flash', sound: null } }); p.style = { ...p.style, progressBar: true, censor: 'bleep' }; st.put(p); st.transaction.oncomplete = () => res(); }; }; }), c0.id);
  await page.reload(); await page.waitForTimeout(1500);
  await page.locator('[data-project-card]').first().click();
  await page.setInputFiles('main label:has-text("select the original video") input[type=file]', S + '/hs.mp4'); await page.waitForTimeout(800);
  await page.locator('main .panel.group').first().click(); await page.waitForSelector('.tl-seg'); await page.waitForTimeout(1200);
  await page.click('.ed-tab:has-text("Effects")'); await page.waitForTimeout(300);
  await page.locator('[data-teaser-panel] input[type=checkbox], [data-teaser-panel] button[role=switch]').first().click(); await page.waitForTimeout(400);
  p = await getP(page);
  const c = p.clips.find((x) => x.id === c0.id);
  const out = c.segs.reduce((a, s) => a + s.end - s.start, 0);
  const expect = (c.teaser.end - c.teaser.start) + out + (c.replay.end - c.replay.start) / 0.6 + 1.5;
  await page.click('.ed-export'); await page.waitForTimeout(300);
  await page.locator('button:has-text("720p")').first().click();
  let dl = page.waitForEvent('download', { timeout: 600000 });
  await page.click('button:has-text("Export MP4")');
  await (await dl).saveAs(`${S}/rg_all.mp4`);
  const len = probe(`${S}/rg_all.mp4`);
  check('export with every effect + hook-first: right length', Math.abs(len - expect) < 0.5, `${len.toFixed(2)}s vs ${expect.toFixed(2)}s`);
  // ---- Export all via the queue
  await page.click('.ed-header button:has(svg.lucide-arrow-left)'); await page.waitForTimeout(800);
  const before = downloads.length;
  await page.click('button:has-text("Export all")');
  await page.waitForFunction(() => /Exports done/.test(document.querySelector('[data-export-queue]')?.innerText || ''), null, { timeout: 900000 });
  await page.waitForTimeout(3000);
  const got = downloads.slice(before).map((d) => d.suggestedFilename());
  check('Export all downloads every clip + notes', got.filter((n) => n.endsWith('.mp4')).length === p.clips.length && got.some((n) => n.endsWith('.txt')), got.join(', '));
  // ---- remembered for the next video
  await page.goto('http://localhost:4321/studio'); await page.waitForSelector('text=Turn one long video');
  await page.click('text=Captions only');
  await page.setInputFiles('main input[type=file][multiple]', S + '/hs.mp4'); await page.waitForSelector('text=click to change');
  await page.$('[data-pill="more"][aria-expanded="false"]').then((e) => e && e.click()).then(() => page.click('summary:has-text("Caption settings")')); await page.click('text=OpenAI (paid, faster)');
  await page.click('button:has-text("Add captions")');
  await page.waitForSelector('.tl-seg', { timeout: 120000 }); await page.waitForTimeout(800);
  p = await getP(page);
  check('new video remembers emoji off', p.style.emojis === false);
  check('no page errors', errs.length === 0, errs.join(' | ').slice(0, 300));
  console.log(`\n${pass}/${pass + fail} checks passed`);
  await browser.close();
})().catch((e) => { console.error('CRASH', e.message.slice(0, 400)); process.exit(1); });
