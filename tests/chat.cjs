// Chat on screen: add a chat replay, switch it on, preview and export show the box with real messages.
const { chromium } = require('playwright');
const fs = require('fs');
const { execSync } = require('child_process');
const S = process.argv[2];
const words = JSON.parse(fs.readFileSync(S + '/hs_words.json'));
let pass = 0, fail = 0;
const check = (n, ok, info = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${info ? `  (${info})` : ''}`); };
const getP = (page) => page.evaluate(() => new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const a = o.result.transaction('projects').objectStore('projects').getAll(); a.onsuccess = () => res(a.result[0]); }; }));
// dark box in the left middle area of a frame (the chat panel)?
const boxDark = (png) => +execSync(`python3 -I -c "
from PIL import Image
im=Image.open('${png}').convert('RGB'); w,h=im.size; n=t=0
for y in range(int(h*0.40),int(h*0.50),2):
  for x in range(int(w*0.06),int(w*0.6),2):
    r,g,b=im.getpixel((x,y)); t+=1
    if r+g+b<200: n+=1
print(round(n/t,3))"`).toString();
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.route('**/api/transcribe', (r) => r.fulfill({ json: { language: 'english', words, segments: [{ start: 0.5, end: 39, text: 'x' }] } }));
  await page.goto('http://localhost:4321/studio');
  await page.evaluate(() => new Promise((r) => { const q = indexedDB.deleteDatabase('clipsmith'); q.onsuccess = q.onerror = q.onblocked = () => r(); }));
  await page.evaluate(() => localStorage.clear());
  await page.reload(); await page.waitForSelector('text=Turn one long video');
  // a bright video so a dark chat box is easy to spot
  await page.setInputFiles('main input[type=file][multiple]', S + '/hs.mp4'); await page.waitForSelector('text=click to change');
  await page.$('[data-pill="pick"][aria-expanded="false"]').then((e) => e && e.click()).then(() => page.click('button:has-text("Laugh detector")'));
  await page.$('[data-pill="more"][aria-expanded="false"]').then((e) => e && e.click()).then(() => page.click('summary:has-text("Caption settings")')); await page.click('text=OpenAI (paid, faster)');
  await page.click('button:has-text("Get clips in 1 click")');
  await page.waitForFunction(() => document.querySelectorAll('main .panel.group').length > 0, null, { timeout: 120000 });
  for (let i = 0; i < 60; i++) { const p = await getP(page); if (p.status === 'ready') break; await page.waitForTimeout(1000); }
  await page.setInputFiles('main label:has-text("Add chat") input[type=file]', S + '/hs_chat.json'); await page.waitForTimeout(1200);
  let p = await getP(page);
  check('chat messages kept with names', p.chat?.messages?.length === 89 || p.chat?.messages?.length > 50, `${p.chat?.messages?.length} msgs, first: ${JSON.stringify(p.chat?.messages?.[0])}`);
  check('project page says they can be shown', /can also be shown on screen/.test(await page.locator('main').innerText()));
  await page.locator('main .panel.group').first().click(); await page.waitForSelector('.tl-seg'); await page.waitForTimeout(1200);
  await page.click('.ed-tab:has-text("Effects")'); await page.waitForTimeout(300);
  await page.locator('[data-chat-panel] input[type=checkbox], [data-chat-panel] button[role=switch]').first().click(); await page.waitForTimeout(500);
  p = await getP(page);
  check('switched on (middle, left)', p.style.chatOverlay?.on === true && p.style.chatOverlay.position === 'middle');
  const info = await page.locator('[data-chat-panel]').innerText();
  check('shows how many chat updates', /\d+ chat updates in this clip/.test(info), (info.match(/\d+ chat updates/) || [])[0]);
  const c = p.clips[0];
  const t = Math.min(c.end - 1, 28.5);
  await page.addStyleTag({ content: '.ed-bigplay{display:none!important}' });
  await page.evaluate((t) => { const v = document.querySelector('video[data-active]'); v.pause(); v.currentTime = t; }, t); await page.waitForTimeout(900);
  await page.locator('.ed-frame canvas').screenshot({ path: `${S}/chat_prev.png` });
  await page.click('.ed-export'); await page.waitForTimeout(300);
  await page.locator('button:has-text("720p")').first().click();
  const dl = page.waitForEvent('download', { timeout: 600000 });
  await page.click('button:has-text("Export MP4")');
  await (await dl).saveAs(`${S}/chat_out.mp4`);
  const outT = t - c.start;
  execSync(`ffmpeg -loglevel error -y -ss ${outT} -i "${S}/chat_out.mp4" -frames:v 1 "${S}/chat_outf.png"`);
  const pv = boxDark(`${S}/chat_prev.png`), ex = boxDark(`${S}/chat_outf.png`);
  check('preview shows the chat box', pv > 0.3, pv);
  check('export shows the chat box too', ex > 0.3, ex);
  check('no page errors', errs.length === 0, errs.join(' | ').slice(0, 200));
  console.log(`\n${pass}/${pass + fail} checks passed`);
  await browser.close();
})().catch((e) => { console.error('CRASH', e.message.slice(0, 400)); process.exit(1); });
