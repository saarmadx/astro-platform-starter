const { chromium } = require('playwright'); const fs = require('fs'); const [S, port, tag] = process.argv.slice(2);
const tx = JSON.parse(fs.readFileSync(S + '/ui/demo_tx.json'));
(async () => {
  const b = await chromium.launch(); const page = await b.newPage({ viewport: { width: 1440, height: 900 } }); page.setDefaultTimeout(15000);
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.route('**/api/transcribe', (r) => r.fulfill({ json: tx }));
  await page.goto(`http://localhost:${port}/studio`, { timeout: 60000 }); await page.waitForSelector('[data-pill="more"]', { timeout: 60000 }); await page.waitForTimeout(1500);
  await page.addStyleTag({ content: 'astro-dev-toolbar{display:none!important}' });
  await page.click('[data-pill="more"]'); await page.click('summary:has-text("Caption settings")'); await page.click('text=OpenAI (paid, faster)');
  await page.click('[data-pill="pick"]'); await page.click('button:has-text("Laugh detector")');
  await page.setInputFiles('main input[type=file][multiple]', S + '/ui/demo.mp4'); await page.waitForSelector('text=click to change');
  await page.click('button:has-text("Get clips in 1 click")'); await page.waitForSelector('main .panel.group', { timeout: 60000 }); await page.waitForTimeout(6000);
  await page.locator('main .panel.group').first().click(); await page.waitForSelector('.tl-seg'); await page.waitForTimeout(1000);
  for (const [w, h, min] of [[2560, 1300, 700], [1920, 950, 430], [1536, 730, 300], [1366, 650, 250], [1280, 720, 300], [1280, 600, 220], [1100, 700, 280]]) {
    await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(500);
    const r = await page.evaluate(() => { const q = (s) => document.querySelector(s).getBoundingClientRect(); return { p: Math.round(q('.ed-frame').height), t: Math.round(q('.ed-timeline').height), bar: Math.round(q('.tl-toolbar').height), end: Math.round(q('.ed-timeline').bottom), over: document.documentElement.scrollWidth - innerWidth }; });
    // a real click on a timeline part must still select it
    const seg = await page.locator('.tl-seg').first().boundingBox(); await page.mouse.click(seg.x + 60, seg.y + seg.height / 2); await page.waitForTimeout(150);
    const sel = await page.locator('.tl-seg-selected').count(); await page.keyboard.press('Escape');
    console.log(r.p >= min && r.end <= h && r.over <= 0 && sel > 0 ? 'PASS' : 'FAIL', `${w}x${h}`, JSON.stringify(r), 'need', min, 'select', sel);
    await page.screenshot({ path: `${S}/ui/sz_${tag}_${w}x${h}.png` });
  }
  console.log(errs.length ? 'FAIL errors ' + errs.join('|') : 'PASS no page errors'); await b.close();
})().catch((e) => { console.log('CRASH', e.message.slice(0, 300)); process.exit(1); });
