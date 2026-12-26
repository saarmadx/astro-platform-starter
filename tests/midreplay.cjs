// Replay right after the moment: length, order of pictures, sound length.
const { chromium } = require('playwright');
const fs = require('fs');
const { execSync } = require('child_process');
const S = process.argv[2];
const words = JSON.parse(fs.readFileSync(S + '/hs_words.json'));
let pass = 0, fail = 0;
const check = (n, ok, info = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${info ? `  (${info})` : ''}`); };
const probe = (f, sel = 'format=duration') => +execSync(`ffprobe -v error ${sel.startsWith('a') ? '-select_streams a:0 -show_entries stream=duration' : '-show_entries ' + sel} -of csv=p=0 "${f}"`).toString().trim();
const diff = (a, b) => +execSync(`python3 -I -c "
from PIL import Image, ImageChops
x=Image.open('${a}').convert('L'); y=Image.open('${b}').convert('L'); h=ImageChops.difference(x,y).histogram(); print(sum(i*c for i,c in enumerate(h))/sum(h))"`).toString();
const frame = (f, t, out) => execSync(`ffmpeg -loglevel error -y -ss ${t} -i "${f}" -frames:v 1 "${out}"`);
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
  const exportNow = async (name) => {
    await page.click('.ed-export'); await page.waitForTimeout(300);
    await page.locator('button:has-text("720p")').first().click();
    const dl = page.waitForEvent('download', { timeout: 600000 });
    await page.click('button:has-text("Export MP4")');
    await (await dl).saveAs(`${S}/${name}`);
  };
  await exportNow('mr_plain.mp4');
  // replay of 25.5-28.3 at 60%, right after the moment, plus a freeze ending
  await page.evaluate(() => new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const st = o.result.transaction('projects', 'readwrite').objectStore('projects'); const a = st.getAll(); a.onsuccess = () => { const p = a.result[0]; p.clips = p.clips.map((c) => ({ ...c, replay: { start: 25.5, end: 28.3, speed: 0.6, at: 'moment' }, freeze: { seconds: 1.5, text: 'GG' } })); st.put(p); st.transaction.oncomplete = () => res(); }; }; }));
  await page.reload(); await page.waitForTimeout(1500);
  await page.locator('[data-project-card]').first().click().catch(() => {});
  await page.setInputFiles('main label:has-text("select the original video") input[type=file]', S + '/hs.mp4').catch(() => {}); await page.waitForTimeout(800);
  await page.locator('main .panel.group').first().click().catch(() => {}); await page.waitForSelector('.tl-seg'); await page.waitForTimeout(1200);
  await page.click('.ed-tab:has-text("Effects")'); await page.waitForTimeout(300);
  check('editor shows "Right after the moment" chosen', (await page.locator('button:has-text("Right after the moment")').getAttribute('class')).length > 0);
  // preview: play from 27.5 -> after 28.3 it jumps back to 25.5 slowed down
  await page.evaluate(() => { const v = document.querySelector('video[data-active]'); v.pause(); v.currentTime = 27.6; }); await page.waitForTimeout(500);
  await page.click('.ed-bigplay'); await page.waitForTimeout(1500);
  const pv = await page.evaluate(() => ({ t: document.querySelector('video[data-active]').currentTime, rate: document.querySelector('video[data-active]').playbackRate }));
  check('preview plays the replay right after the moment', pv.t >= 25.4 && pv.t < 28.3 && Math.abs(pv.rate - 0.6) < 0.01, JSON.stringify(pv));
  await page.waitForTimeout(5200);
  const pv2 = await page.evaluate(() => ({ t: document.querySelector('video[data-active]').currentTime, rate: document.querySelector('video[data-active]').playbackRate }));
  check('then the clip continues after the moment', pv2.t > 28.3 && pv2.t < 33 && pv2.rate === 1, JSON.stringify(pv2));
  await page.evaluate(() => document.querySelector('video[data-active]').pause());
  await exportNow('mr_mid.mp4');
  const want = 40 + 2.8 / 0.6 + 1.5;
  const len = probe(`${S}/mr_mid.mp4`), alen = probe(`${S}/mr_mid.mp4`, 'a');
  check('length = clip + replay + freeze', Math.abs(len - want) < 0.3, `${len.toFixed(2)}s vs ${want.toFixed(2)}s`);
  check('sound as long as the picture', Math.abs(alen - len) < 0.3, `${alen.toFixed(2)}s`);
  // pictures: before the moment = the clip; 1 s into the replay = source 25.5 + 0.6; after the replay = the clip at 30
  frame(`${S}/mr_mid.mp4`, 20, `${S}/mr_a.png`); frame(`${S}/mr_plain.mp4`, 20, `${S}/mr_pa.png`);
  frame(`${S}/mr_mid.mp4`, 30 + 2.8 / 0.6, `${S}/mr_c.png`); frame(`${S}/mr_plain.mp4`, 30, `${S}/mr_pc.png`); frame(`${S}/mr_plain.mp4`, 20, `${S}/mr_wrong.png`);
  check('before the moment: same as the clip', diff(`${S}/mr_a.png`, `${S}/mr_pa.png`) < 6, diff(`${S}/mr_a.png`, `${S}/mr_pa.png`).toFixed(1));
  const after = diff(`${S}/mr_c.png`, `${S}/mr_pc.png`);
  check('after the replay: the clip continues where the moment ended', after < 6, after.toFixed(1));
  check('no page errors', errs.length === 0, errs.join(' | ').slice(0, 200));
  console.log(`\n${pass}/${pass + fail} checks passed`);
  await browser.close();
})().catch((e) => { console.error('CRASH', e.message.slice(0, 400)); process.exit(1); });
