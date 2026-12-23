// Follow the action: the gameplay crop follows a moving "car"; the flickering facecam is ignored.
const { chromium } = require('playwright');
const fs = require('fs');
const { execSync } = require('child_process');
const S = process.argv[2];
const words = JSON.parse(fs.readFileSync(S + '/hs_words.json')).filter((w) => w.start < 19.5);
let pass = 0, fail = 0;
const check = (n, ok, info = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${info ? `  (${info})` : ''}`); };
const getP = (page) => page.evaluate(() => new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const a = o.result.transaction('projects').objectStore('projects').getAll(); a.onsuccess = () => res(a.result[0]); }; }));
// is the orange car visible in the lower (gameplay) part of an exported frame?
const carVisible = (png) => +execSync(`python3 -I -c "
from PIL import Image
im=Image.open('${png}').convert('RGB'); w,h=im.size; n=0
for y in range(int(h*0.45),h,3):
  for x in range(0,w,3):
    r,g,b=im.getpixel((x,y))
    if r>200 and 120<g<200 and b<80: n+=1
print(n)"`).toString();
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.route('**/api/transcribe', (r) => r.fulfill({ json: { language: 'english', words, segments: [{ start: 0.5, end: 19, text: 'x' }] } }));
  await page.goto('http://localhost:4321/studio');
  await page.evaluate(() => new Promise((r) => { const q = indexedDB.deleteDatabase('clipsmith'); q.onsuccess = q.onerror = q.onblocked = () => r(); }));
  await page.evaluate(() => localStorage.clear());
  await page.reload(); await page.waitForSelector('text=Turn one long video');
  await page.click('text=Captions only');
  await page.setInputFiles('main input[type=file][multiple]', S + '/act.mp4'); await page.waitForSelector('text=click to change');
  await page.$('[data-pill="shape"][aria-expanded="false"]').then((e) => e && e.click()).then(() => page.click('button:has-text("9:16")'));
  await page.$('[data-pill="more"][aria-expanded="false"]').then((e) => e && e.click()).then(() => page.click('summary:has-text("Caption settings")')); await page.click('text=OpenAI (paid, faster)');
  await page.click('button:has-text("Add captions")');
  await page.waitForSelector('.tl-seg', { timeout: 120000 }); await page.waitForTimeout(800);
  // facecam (split) layout with the facecam box on the noise square, no captions (they'd hide the car)
  await page.evaluate(() => new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const st = o.result.transaction('projects', 'readwrite').objectStore('projects'); const a = st.getAll(); a.onsuccess = () => { const p = a.result[0]; p.style = { ...p.style, template: 'none', layout: 'split', facecam: { x: 0.015, y: 0.028, w: 0.22, h: 0.28 }, splitRatio: 0.35, cropX: 0.5 }; st.put(p); st.transaction.oncomplete = () => res(); }; }; }));
  await page.reload(); await page.waitForTimeout(1500);
  await page.locator('[data-project-card]').first().click().catch(() => {});
  await page.setInputFiles('main label:has-text("select the original video") input[type=file]', S + '/act.mp4').catch(() => {}); await page.waitForTimeout(800);
  await page.locator('main .panel.group').first().click().catch(() => {}); await page.waitForSelector('.tl-seg'); await page.waitForTimeout(1200);
  const exportNow = async (name) => {
    await page.click('.ed-export'); await page.waitForTimeout(300);
    await page.locator('button:has-text("720p")').first().click();
    const dl = page.waitForEvent('download', { timeout: 600000 });
    await page.click('button:has-text("Export MP4")');
    await (await dl).saveAs(`${S}/${name}`);
  };
  await exportNow('act_fixed.mp4');
  await page.click('.ed-tab:has-text("Layout")'); await page.waitForTimeout(300);
  await page.locator('[data-follow-action] input[type=checkbox], [data-follow-action] button[role=switch]').first().click();
  for (let i = 0; i < 60; i++) { await page.waitForTimeout(1000); const p = await getP(page); if (p.clips[0].actionTrack?.length) break; }
  const p = await getP(page);
  const tr = p.clips[0].actionTrack || [];
  console.log('track:', tr.map((q) => `${q.t.toFixed(1)}s→${q.x.toFixed(2)}`).join(' '));
  const at = (t) => { let x = tr[0].x; for (const q of tr) if (q.t <= t) x = q.x; return x; };
  // the car's centre moves from 0.09 to 0.91 of the width over 20 s
  check('action found on the left at the start', tr.length && at(1) < 0.35, tr.length ? at(1).toFixed(2) : '');
  check('and on the right at the end', tr.length && at(19) > 0.65, tr.length ? at(19).toFixed(2) : '');
  check('the flickering facecam was ignored (no pull to the top-left at the end)', tr.length && at(18) > 0.6);
  await exportNow('act_follow.mp4');
  for (const [name, t] of [['fixed_s', 1], ['fixed_e', 19], ['follow_s', 1], ['follow_e', 19]]) execSync(`ffmpeg -loglevel error -y -ss ${t} -i "${S}/act_${name.split('_')[0]}.mp4" -frames:v 1 "${S}/act_${name}.png"`);
  const fs1 = carVisible(`${S}/act_fixed_s.png`), fe1 = carVisible(`${S}/act_fixed_e.png`), ws1 = carVisible(`${S}/act_follow_s.png`), we1 = carVisible(`${S}/act_follow_e.png`);
  console.log(`car pixels: fixed start ${fs1}, fixed end ${fe1}, follow start ${ws1}, follow end ${we1}`);
  check('fixed crop loses the car at the edges', fs1 === 0 && fe1 === 0);
  check('following keeps the car in view at both edges', ws1 > 20 && we1 > 20);
  check('no page errors', errs.length === 0, errs.join(' | ').slice(0, 200));
  console.log(`\n${pass}/${pass + fail} checks passed`);
  await browser.close();
})().catch((e) => { console.error('CRASH', e.message.slice(0, 400)); process.exit(1); });
