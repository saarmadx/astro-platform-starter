// Hook-first opening (preview + export) and Make it a series.
const { chromium } = require('playwright');
const fs = require('fs');
const S = process.argv[2];
const words = JSON.parse(fs.readFileSync(S + '/hs_words.json'));
let pass = 0, fail = 0;
const check = (n, ok, info = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${info ? `  (${info})` : ''}`); };
const getP = (page) => page.evaluate(() => new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const a = o.result.transaction('projects').objectStore('projects').getAll(); a.onsuccess = () => res(a.result[0]); }; }));
const setP = (page, fn) => page.evaluate((src) => new Promise((res) => { const f = eval(src); const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const st = o.result.transaction('projects', 'readwrite').objectStore('projects'); const a = st.getAll(); a.onsuccess = () => { st.put(f(a.result[0])); st.transaction.oncomplete = () => res(); }; }; }), fn);
const probe = (f) => +require('child_process').execSync(`ffprobe -v error -show_entries format=duration -of csv=p=0 "${f}"`).toString().trim();
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.route('**/api/transcribe', (r) => r.fulfill({ json: { language: 'english', words, segments: [{ start: 0.5, end: 39, text: words.map((w) => w.text).join(' ') }] } }));
  await page.goto('http://localhost:4321/studio');
  await page.evaluate(() => new Promise((r) => { const q = indexedDB.deleteDatabase('clipsmith'); q.onsuccess = q.onerror = q.onblocked = () => r(); }));
  await page.evaluate(() => localStorage.clear());
  await page.reload(); await page.waitForSelector('text=Turn one long video');
  await page.click('text=Captions only');
  await page.setInputFiles('main input[type=file][multiple]', S + '/hs.mp4'); await page.waitForSelector('text=click to change');
  await page.$('[data-pill="shape"][aria-expanded="false"]').then((e) => e && e.click()).then(() => page.click('button:has-text("9:16")'));
  await page.$('[data-pill="more"][aria-expanded="false"]').then((e) => e && e.click()).then(() => page.click('summary:has-text("Caption settings")')); await page.click('text=OpenAI (paid, faster)');
  await page.click('button:has-text("Add captions")');
  await page.waitForSelector('.tl-seg', { timeout: 120000 }); await page.waitForTimeout(1500);
  const exportNow = async (name) => {
    await page.click('.ed-export'); await page.waitForTimeout(300);
    await page.locator('button:has-text("720p")').first().click();
    const dl = page.waitForEvent('download', { timeout: 600000 });
    await page.click('button:has-text("Export MP4")');
    await (await dl).saveAs(`${S}/${name}`);
  };
  // plain export first (must be unchanged: the clip's own length)
  await exportNow('hs_plain.mp4');
  check('plain export = clip length', Math.abs(probe(`${S}/hs_plain.mp4`) - 40) < 0.3, probe(`${S}/hs_plain.mp4`).toFixed(2) + 's');

  // ---- hook-first
  await page.click('.ed-tab:has-text("Effects")'); await page.waitForTimeout(300);
  await page.locator('[data-teaser-panel] input[type=checkbox], [data-teaser-panel] button[role=switch]').first().click(); await page.waitForTimeout(400);
  let p = await getP(page);
  const tz = p.clips[0].teaser;
  check('opening picked around the laugh (27-30 s)', tz && tz.start >= 25.5 && tz.start <= 28.5 && tz.end - tz.start > 1.2 && tz.end - tz.start <= 2.25, tz ? `${tz.start.toFixed(2)}-${tz.end.toFixed(2)}` : 'none');
  // preview: play from the start -> jumps to the opening, then back to the start
  await page.evaluate(() => { const v = document.querySelector('video[data-active]'); v.pause(); v.currentTime = 0; }); await page.waitForTimeout(600);
  await page.click('.ed-bigplay'); await page.waitForTimeout(700);
  const t1 = await page.evaluate(() => document.querySelector('video[data-active]').currentTime);
  check('preview plays the opening first', t1 >= tz.start - 0.1 && t1 <= tz.end + 0.2, t1.toFixed(2));
  await page.waitForTimeout(2600);
  const t2 = await page.evaluate(() => document.querySelector('video[data-active]').currentTime);
  check('then the clip from the start', t2 < 3, t2.toFixed(2));
  await page.evaluate(() => document.querySelector('video[data-active]').pause());
  await exportNow('hs_hook.mp4');
  const len = probe(`${S}/hs_hook.mp4`); const tl = tz.end - tz.start;
  check('export = opening + clip', Math.abs(len - (40 + tl)) < 0.4, `${len.toFixed(2)}s vs ${(40 + tl).toFixed(2)}s`);
  for (const [t, n] of [[0.6, 'a'], [tl + 1.2, 'b'], [tl + 20, 'c']]) require('child_process').execSync(`ffmpeg -loglevel error -y -ss ${t} -i "${S}/hs_hook.mp4" -frames:v 1 "${S}/hs_frame_${n}.png"`);
  const ch = require('child_process').execSync(`ffprobe -v error -show_entries stream=codec_type -of csv=p=0 "${S}/hs_hook.mp4"`).toString();
  check('has video and sound', /video/.test(ch) && /audio/.test(ch));

  // ---- series
  await page.click('.ed-tab:has-text("Effects")'); await page.waitForTimeout(300);
  await page.locator('[data-teaser-panel] input[type=checkbox], [data-teaser-panel] button[role=switch]').first().click(); await page.waitForTimeout(300);
  await page.locator('[data-series-panel] button:has-text("Split into 2 parts")').click();
  await page.locator('[data-series-panel] button:has-text("Split"):not(:has-text("into"))').click(); await page.waitForTimeout(1200);
  p = await getP(page);
  const parts = p.clips;
  check('clip became 2 parts', parts.length === 2, parts.map((c) => c.title).join(' | '));
  const dur = (c) => c.segs.reduce((a, s) => a + s.end - s.start, 0);
  check('parts cover the whole clip without overlap', Math.abs(dur(parts[0]) + dur(parts[1]) - 40) < 0.1 && parts[0].end <= parts[1].start + 0.001, parts.map((c) => `${c.start.toFixed(1)}-${c.end.toFixed(1)}`).join(', '));
  const cutAt = parts[0].end;
  const inPause = !words.some((w) => w.start < cutAt - 0.02 && w.end > cutAt + 0.02);
  check('cut lands in a pause, not mid-word', inPause, cutAt.toFixed(2));
  check('part 1 ends on "Part 2 in the next video"', /Part 2 in the next video/.test(parts[0].freeze?.text ?? ''));
  check('part 2 opens with "Part 2"', parts[1].hookTitle?.text === 'Part 2');
  console.log('HEADER', (await page.locator('.ed-header').innerText()).replace(/\s+/g, ' ').slice(0, 200));
  check('no page errors', errs.length === 0, errs.join(' | ').slice(0, 300));
  console.log(`\n${pass}/${pass + fail} checks passed`);
  await browser.close();
})().catch((e) => { console.error('CRASH', e.message.slice(0, 400)); process.exit(1); });
