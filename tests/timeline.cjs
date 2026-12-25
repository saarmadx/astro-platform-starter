// The editor's timeline, used the way a person does: with the mouse, the buttons and the keys.
const { say, clip, project, open, check, step, done } = require('./seed.cjs');
const S = process.argv[2];
const V = `${S}/hs.mp4`;
const words = say([[1, 'one two three four five six seven eight nine ten eleven twelve'], [9, 'the cops are here again bro'], [13, 'label key please'], [21, 'second clip starts here my friend']]);
const energy = { step: 0.05, db: Array.from({ length: 800 }, (_, i) => -30 + 20 * Math.sin(i / 7)) };
const seg = (id, start, end) => ({ id, start, end });
const near = (a, b, d = 0.06) => Math.abs(a - b) <= d;
(async () => {
  const a = clip('a', 0.5, 16, { segs: [seg('s1', 0.5, 6), seg('s2', 7, 12), seg('s3', 12, 16)], zooms: [{ start: 2, end: 4, scale: 1.3 }], shakes: [{ t: 3, kind: 'both' }], sfx: [{ t: 5, kind: 'boom' }, { t: 5.2, kind: 'ding' }], stickers: [{ id: 'x', text: 'NO WAY', start: 8, end: 10, x: 0.5, y: 0.3, size: 0.07, color: '#ffffff', box: false }] });
  const p1 = project('p1', V, words, [a, clip('b', 20, 26)]);
  p1.transcript.energy = energy;
  // an hour long: thousands of words, cuts and ruler marks
  const long = Array.from({ length: 9000 }, (_, i) => ({ text: `w${i}`, start: +(i * 0.4).toFixed(2), end: +(i * 0.4 + 0.3).toFixed(2) }));
  const p2 = project('p2', V, long, [clip('h', 0, 3600, { segs: Array.from({ length: 120 }, (_, i) => seg(`h${i}`, i * 30, i * 30 + 30)) })], { duration: 3600 });
  const { browser, page, errs, get, openProject } = await open([p1, p2]);
  const cur = async () => (await get('p1')).clips[0];
  const wordsNow = async () => (await get('p1')).transcript.words;
  const box = (sel, n = 0) => page.locator(sel).nth(n).boundingBox();
  const undo = async () => { await page.keyboard.press('Control+z'); await page.waitForTimeout(350); };
  const drag = async (x, y, dx, { hold = false } = {}) => { await page.mouse.move(x, y); await page.mouse.down(); for (let i = 1; i <= 8; i++) { await page.mouse.move(x + (dx * i) / 8, y); await page.waitForTimeout(16); } await page.waitForTimeout(60); if (!hold) { await page.mouse.up(); await page.waitForTimeout(350); } };
  const seek = async (t) => { const r = await box('.tl-ruler'); const s1 = await box('.tl-seg'); const last = await box('.tl-seg', 2); const pps = (last.x + last.width - s1.x) / 14.5; await page.mouse.click(s1.x + t * pps, r.y + 12); await page.waitForTimeout(250); return pps; };
  const tool = (n) => page.click(`.tl-tool:has-text("${n}")`);

  await openProject('Project p1', V);
  await page.locator('main .panel.group', { hasText: 'Clip a' }).click();
  await page.waitForSelector('.tl-seg'); await page.waitForTimeout(1500);

  await step('look', async () => {
    const z = await box('.tl-zoom'), sh = await box('.tl-shake'), b1 = await box('.tl-sfx'), b2 = await box('.tl-sfx', 1);
    const apart = (p, q) => p.x + p.width <= q.x + 1 || q.x + q.width <= p.x + 1 || p.y + p.height <= q.y + 1 || q.y + q.height <= p.y + 1;
    check('a zoom and a shake at the same moment do not cover each other', apart(z, sh));
    check('two sounds close together do not cover each other', apart(b1, b2));
    await page.waitForFunction(() => document.querySelectorAll('.tl-film img').length > 8, null, { timeout: 15000 });
    const gaps = await page.evaluate(() => [...document.querySelectorAll('.tl-seg')].filter((s) => { const r = s.getBoundingClientRect(); const im = [...s.querySelectorAll('.tl-film img')].map((i) => i.getBoundingClientRect()).sort((a, b) => a.left - b.left); let x = r.left; for (const i of im) { if (i.left > x + 1) return true; x = Math.max(x, i.right); } return x < r.right - 1; }).length);
    check('every part is full of pictures, with no gaps', gaps === 0, `${gaps} with gaps`);
    check('the sound is drawn', await page.evaluate(() => { const c = document.querySelector('.tl-wave'); return c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v > 0); }));
    check('it all fits without scrolling', await page.evaluate(() => { const e = document.querySelector('.tl-scroll'); return e.scrollWidth <= e.clientWidth + 1; }));
  });

  await step('trim', async () => {
    const s = await box('.tl-seg', 2);
    const x = s.x + s.width - 4, y = s.y + 30;
    await drag(x, y, -120, { hold: true });
    const during = await box('.tl-seg', 2);
    check('the edge stays under the mouse while trimming', near(during.x + during.width - 4, x - 120, 9), `${Math.round(during.x + during.width - 4 - x + 120)}px off`);
    await page.mouse.up(); await page.waitForTimeout(500);
    const c = await cur();
    check('trimmed', c.end < 15.2 && c.end > 13, `end ${c.end}`);
    const after = await box('.tl-seg', 2);
    check('then it fits the window again', after.x + after.width > during.x + during.width + 60);
    await undo(); check('undo brings it back', near((await cur()).end, 16));
  });

  await step('captions move', async () => {
    const w0 = await wordsNow();
    const n = await page.locator('.tl-cap').count();
    const c = await box('.tl-cap', 1);
    const frame = await box('.ed-frame');
    const pps = await seek(0);
    await drag(c.x + c.width / 2, c.y + c.height / 2, 0.45 * pps);
    const w1 = await wordsNow();
    const d = w1[3].start - w0[3].start;
    check('a dragged caption shows later', d > 0.3 && d < 0.6 && near(w1[5].end - w0[5].end, d, 0.01), d.toFixed(2));
    check('its words keep their own timing', near(w1[4].start - w1[3].start, w0[4].start - w0[3].start, 0.001));
    check('nothing overlaps and nothing is lost', w1.length === w0.length && w1.every((w, i) => w.end > w.start && (!i || w.start >= w1[i - 1].start) && (!i || w.start >= w1[i - 1].end - 0.001)) && (await page.locator('.tl-cap').count()) === n);
    check('dragging does not open the word box', (await page.locator('.tl-capedit').count()) === 0);
    await undo(); check('undo puts the caption back', JSON.stringify(await wordsNow()) === JSON.stringify(w0));
    await page.keyboard.press('Control+y'); await page.waitForTimeout(300); check('redo moves it again', JSON.stringify(await wordsNow()) === JSON.stringify(w1)); await undo();
    await drag(c.x + c.width / 2, c.y + c.height / 2, 900);
    const w2 = await wordsNow();
    check('it can not be pushed past the next caption or out of its part', w2.every((w, i) => w.end > w.start && (!i || w.start >= w2[i - 1].end - 0.001)) && w2[8].end <= 6.01 && (await page.locator('.tl-cap').count()) === n);
    await undo();
    await page.locator('.tl-cap').nth(1).click(); await page.waitForSelector('.tl-capedit input');
    check('a click opens the words, and the video keeps its size', near((await box('.ed-frame')).height, frame.height, 1));
    await page.fill('.tl-capedit input', 'FOUR FIVE'); await page.keyboard.press('Enter'); await page.waitForTimeout(300);
    check('words changed', (await wordsNow()).some((w) => w.text === 'FOUR'));
    await page.evaluate(() => document.activeElement?.blur()); await undo();
    check('undo also brings old words back', JSON.stringify(await wordsNow()) === JSON.stringify(w0));
  });

  await step('caption light', async () => {
    await seek(0.8); check('the caption at the playhead is lit', (await page.locator('.tl-cap-now').innerText()) === 'one two three', await page.locator('.tl-cap-now').innerText());
  });

  await step('buttons', async () => {
    await seek(3); await tool('Split'); check('Split', (await cur()).segs.length === 4); await undo();
    await seek(1); await tool('Cut left'); check('Cut left', near((await cur()).start, 1.5, 0.1), (await cur()).start.toFixed(2)); await undo();
    await seek(13.5); await tool('Cut right'); check('Cut right', near((await cur()).end, 15, 0.1), (await cur()).end.toFixed(2)); await undo();
    await page.locator('.tl-zoom').click(); await tool('Copy'); // the copy runs over the 1 s that was cut out at 6-7
    let c = await cur(); check('Copy a zoom', c.zooms.length === 2 && near(c.zooms[1].end - c.zooms[1].start - 1, 2, 0.1) && c.zooms[1].start >= 4, JSON.stringify(c.zooms[1])); await undo();
    await page.locator('.tl-sticker').click(); await page.keyboard.press('Control+d'); c = await cur();
    check('Ctrl+D copies a text', c.stickers.length === 2 && c.stickers[1].id !== 'x' && c.stickers[1].text === 'NO WAY'); await undo();
    await seek(9); await tool('Sound'); await page.click('.tl-menu button:has-text("Pop")'); c = await cur();
    check('Add a sound at the playhead', c.sfx.length === 3 && c.sfx[2].kind === 'pop' && near(c.sfx[2].t, 10.5, 0.1)); await undo();
    await tool('Effect'); await page.click('.tl-menu button:has-text("Flash") >> nth=0'); c = await cur(); check('Add an effect', c.shakes.length === 2 && c.shakes[1].kind === 'flash'); await undo();
    await page.keyboard.press('Escape'); await seek(8); await tool('Layout'); await page.click('.tl-menu button:has-text("Side by side")'); c = await cur();
    check('Layout goes to the part under the playhead only', c.segs[1].layout === 'side' && !c.segs[0].layout && !c.segs[2].layout); await undo();
    await page.click('.tl-more >> nth=-1'); check('+5s after the end', near((await cur()).end, 21)); await undo();
    await tool('Cutter'); const s = await box('.tl-seg', 1); await page.mouse.click(s.x + s.width / 2, s.y + 40); await page.waitForTimeout(200); check('the cutting tool cuts where you click', (await cur()).segs.length === 4); await undo(); await page.keyboard.press('v');
    await page.locator('.tl-seg').nth(1).click(); await tool('Delete'); check('Delete closes the gap', (await cur()).segs.length === 2); await undo();
    const f = await box('.tl-sfx'); await drag(f.x + 8, f.y + 8, -150); check('a sound can be dragged', (await cur()).sfx[0].t < 4.6); await undo();
    await tool('Keys'); const m = await box('.tl-menu'); check('the shortcut list is fully on screen', m.y >= 0 && m.y + m.height <= 900 && m.x + m.width <= 1440); await page.keyboard.press('Escape');
  });

  await step('zooming', async () => {
    await page.evaluate(() => { window.stopped = null; window.addEventListener('wheel', (e) => (window.stopped = e.defaultPrevented)); });
    const s = await box('.tl-seg', 1);
    const mx = s.x; // the cut between part 1 and 2
    await page.mouse.move(mx, s.y + 30); await page.keyboard.down('Control');
    for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(30); }
    await page.keyboard.up('Control'); await page.waitForTimeout(200);
    check('Ctrl+scroll does not zoom the whole page', await page.evaluate(() => window.stopped));
    const s2 = await box('.tl-seg', 1);
    check('what is under the mouse stays under it', near(s2.x, mx, 3) && s2.width > s.width * 3, `${(s2.x - mx).toFixed(1)}px off`);
    await page.keyboard.press('Home'); await page.waitForTimeout(200); await page.evaluate(() => (document.querySelector('.tl-scroll').scrollLeft = 0));
    await page.waitForTimeout(2600);
    await page.click('.tl-play');
    const seen = [];
    for (let i = 0; i < 16; i++) { await page.waitForTimeout(250); seen.push(await page.evaluate(() => { const h = document.querySelector('.tl-playhead').getBoundingClientRect().x, r = document.querySelector('.tl-scroll').getBoundingClientRect(); return h > r.left + 100 && h < r.right; })); }
    const cap = await page.locator('.tl-cap-now').count();
    await page.click('.tl-play');
    check('while playing it glides along and the playhead stays in view', seen.every(Boolean) && (await page.evaluate(() => document.querySelector('.tl-scroll').scrollLeft)) > 50);
    check('at most one caption is lit while playing', cap <= 1);
    await page.keyboard.press('\\'); await page.waitForTimeout(500);
    check('“show the whole clip” fits it again', await page.evaluate(() => { const e = document.querySelector('.tl-scroll'); return e.scrollWidth <= e.clientWidth + 1; }));
  });

  await step('size', async () => {
    const h0 = (await box('.ed-timeline')).height; const g = await box('.tl-grip');
    await page.mouse.move(400, g.y + 4); await page.mouse.down(); await page.mouse.move(400, g.y - 60, { steps: 6 }); await page.mouse.up(); await page.waitForTimeout(300);
    const h1 = (await box('.ed-timeline')).height; check('drag the top edge to make it taller', h1 > h0 + 40, `${Math.round(h0)} → ${Math.round(h1)}`);
    await page.reload(); await page.waitForSelector('text=Turn one long video'); await openProject('Project p2', null).catch(() => {});
    await page.locator('main .panel.group').first().click(); await page.waitForSelector('.tl-seg'); await page.waitForTimeout(500);
    check('and it is remembered', await page.evaluate(() => +localStorage.getItem('clipsmith.timelineSize') > 1.2));
  });

  await step('an hour-long clip', async () => {
    const s = await box('.tl-scroll'); await page.mouse.move(s.x + 600, s.y + 90); await page.keyboard.down('Control');
    for (let i = 0; i < 30; i++) await page.mouse.wheel(0, -120);
    await page.keyboard.up('Control'); await page.waitForTimeout(500);
    const n = await page.evaluate(() => document.querySelectorAll('.tl-scroll *').length);
    check('only what is on screen is drawn', n < 900, `${n} things`);
    const ms = await page.evaluate(async () => { const e = document.querySelector('.tl-scroll'); const t = []; let last = performance.now(); for (let i = 0; i < 60; i++) { e.scrollLeft += 60; await new Promise(requestAnimationFrame); const x = performance.now(); t.push(x - last); last = x; } return t.sort((a, b) => a - b)[54]; });
    check('scrolling it stays smooth', ms < 60, `${ms.toFixed(0)} ms a frame (slowest tenth)`);
  });
  check('no page errors', !errs.length, errs.join('|').slice(0, 200));
  await browser.close(); done();
})().catch((e) => { console.log('CRASH', e.message.slice(0, 400)); process.exit(1); });
