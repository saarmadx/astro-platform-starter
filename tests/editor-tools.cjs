// Every tool in the editor that has no test of its own: text, undo, silences, word fixes, translation,
// bleep, presets, music, thumbnail, captions files, and an export with all of it switched on.
const { say, clip, project, open, check, step, done } = require('./seed.cjs');
const { execSync } = require('child_process');
const fs = require('fs');
const S = process.argv[2];
const V = `${S}/hs.mp4`;
const words = say([[1, "he'll fly into the cockpit now"], [4, 'what the fuck was that Lambo'], [9, 'the cops are here again bro'], [13, 'label key please'], [21, 'second clip starts here my friend']]);
const px = (png, x, y) => JSON.parse(execSync(`python3 -I -c "from PIL import Image; im=Image.open('${png}').convert('RGB'); w,h=im.size; print(list(im.getpixel((int(w*${x}),int(h*${y})))))"`).toString());
(async () => {
  // a loud, steady tone as music, and a pink logo
  execSync(`ffmpeg -loglevel error -y -f lavfi -i sine=frequency=3000:duration=5 "${S}/tone.mp3"; ffmpeg -loglevel error -y -f lavfi -i color=c=0xff00ff:s=200x200 -frames:v 1 "${S}/logo.png"`);
  const logo = 'data:image/png;base64,' + fs.readFileSync(`${S}/logo.png`).toString('base64');
  const { browser, page, errs, get, openProject } = await open([project('p1', V, words, [clip('a', 0.5, 16), clip('b', 20, 26)])], { local: { 'clipsmith.brand': { logo, logoCorner: 'tr', logoSize: 0.2, watermark: { text: '@Me', corner: 'bl', size: 0.05, opacity: 1, moving: false } } } });
  await openProject('Project p1', V);
  await page.locator('main .panel.group', { hasText: 'Clip a' }).click();
  await page.waitForSelector('.tl-seg');
  const tab = (n) => page.click(`.ed-tab:has-text("${n}")`);
  const cur = async () => (await get('p1')).clips[0];
  const undo = () => page.keyboard.press('Control+z');
  const seek = (t) => page.evaluate((t) => { const v = document.querySelector('.ed-frame video'); v.pause(); v.currentTime = t; }, t).then(() => page.waitForTimeout(500));
  const blur = () => page.evaluate(() => document.activeElement?.blur());

  await step('swear words', async () => {
    await page.click('button:has-text("f*** + bleep")'); await page.waitForTimeout(300);
    const t = await page.locator('.ed-panel').innerText();
    check('only the real swear is bleeped, not “he’ll” or “cockpit”', /1 bleep in this clip/.test(t), (t.match(/\d+ bleeps?/) ?? [])[0]);
  });
  await step('caption styles', async () => {
    await seek(4.8);
    const names = await page.locator('.ed-panel .grid').first().locator('button').allInnerTexts();
    const seen = new Set();
    for (let i = 0; i < names.length; i++) {
      await page.locator('.ed-panel .grid').first().locator('button').nth(i).click(); await page.waitForTimeout(120);
      seen.add(await page.evaluate(() => { const c = document.querySelector('.ed-frame canvas'); const d = c.getContext('2d').getImageData(0, c.height * 0.55, c.width, c.height * 0.4).data; let h = 0; for (let k = 0; k < d.length; k += 4) h = (h * 31 + d[k] + d[k + 1] * 3 + d[k + 2] * 7) | 0; return h; }));
    }
    check('every caption style looks different', names.length >= 18 && seen.size >= names.length - 1, `${seen.size} looks from ${names.length} styles`);
    await page.locator('.ed-panel .grid').first().locator('button', { hasText: 'Punch' }).first().click().catch(() => {});
  });
  await step('fix words', async () => {
    await page.fill('[aria-label="Find"]', 'label key'); await page.fill('[aria-label="Replace with"]', 'Lambo key'); await page.click('text=Replace everywhere');
    const w = (await get('p1')).transcript.words.map((x) => x.text).join(' ');
    check('a misheard phrase is fixed everywhere', w.includes('Lambo key please') && !w.includes('label'), w.slice(60, 160));
    await page.click('text=Let Claude find misheard names');
    await page.fill('[aria-label="Claude\'s fixes"]', '[{"wrong":"cops","right":"COPPERS"},{"wrong":"again","ri'); await page.click('text=Apply all fixes');
    check('word fixes from Claude work, even when cut off', (await get('p1')).transcript.words.some((x) => x.text === 'COPPERS'));
  });
  await step('translation', async () => {
    await page.click('text=Translated captions');
    const n = +((await page.evaluate(async () => { [...document.querySelectorAll('.ed-panel button')].filter((b) => b.textContent.includes('Copy prompt')).at(-1).click(); await new Promise((r) => setTimeout(r, 300)); return navigator.clipboard.readText(); })).match(/There are (\d+) lines/) ?? [])[1];
    await page.fill('[aria-label="Translated lines"]', 'Sure! Here [it] is:\n```json\n[' + Array.from({ length: n }, (_, i) => `"linea ${i}"`).join(',') + ',]\n```'); await page.click('text=Add translation');
    const c = await cur();
    check('a translation is read, with a note and a comma too many', c.translation?.lines.length === n && n > 3, `${c.translation?.lines.length} of ${n} lines`);
  });
  await step('text and undo', async () => {
    await seek(2); await blur(); await page.keyboard.press('t'); await page.waitForTimeout(300);
    await page.fill('[aria-label="Sticker text"]', '████████'); await blur();
    check('text is added at the playhead', (await cur()).stickers?.length === 1);
    await page.keyboard.press('Control+k'); await page.waitForTimeout(200);
    check('Ctrl+K cuts the clip', (await cur()).segs.length === 2);
    await undo(); check('undo joins it again', (await cur()).segs.length === 1);
    await page.keyboard.press('Control+Shift+z'); check('redo cuts it again', (await cur()).segs.length === 2);
    await undo(); await page.waitForTimeout(200);
  });
  await step('silences', async () => {
    await tab('Effects'); await page.click('text=Remove silences');
    const c = await cur(); const len = c.segs.reduce((a, s) => a + s.end - s.start, 0);
    check('silences are cut out', c.segs.length >= 3 && len < 13, `${c.segs.length} parts, ${len.toFixed(1)} s`);
    await blur(); await undo(); check('and come back with undo', (await cur()).segs.length === 1);
  });
  await step('improve', async () => {
    await tab('Post');
    await page.fill('[aria-label="Claude\'s suggestion"]', 'Here you go:\n{"start":"0:02","end":"14.5s","title":"Better {title}","hashtags":["a","b"],}'); await page.locator('.ed-panel button', { hasText: /^Apply$/ }).click();
    const c = await cur();
    check('“Improve this clip” really changes the start and end', c.start === 2 && c.end === 14.5 && c.segs[0].start === 2 && c.segs.at(-1).end === 14.5 && c.title === 'Better {title}', JSON.stringify([c.start, c.end, c.segs.map((s) => [s.start, s.end]), c.title]));
    await blur(); await undo(); check('and can be undone', (await cur()).start === 0.5);
  });
  await step('presets', async () => {
    await tab('Effects');
    await page.fill('[placeholder="Name, e.g. My gaming style"]', 'Mine'); await page.click('text=Save look'); await page.locator('button:has-text("Apply to all clips")').last().click();
    check('a saved look is applied', /Applied “Mine”/.test(await page.locator('.ed-panel').innerText()));
  });
  await step('thumbnail', async () => {
    await tab('Thumbnail'); await page.waitForTimeout(500);
    const [d] = await Promise.all([page.waitForEvent('download'), page.click('text=Download thumbnail')]); await d.saveAs(`${S}/thumb.png`);
    const size = execSync(`ffprobe -v error -show_entries stream=width,height -of csv=p=0 "${S}/thumb.png"`).toString().trim();
    check('the thumbnail is a 1280×720 picture', size === '1280,720' && fs.statSync(`${S}/thumb.png`).size > 20000, size);
  });
  await step('export', async () => {
    await tab('Effects');
    await page.setInputFiles('.ed-panel label:has-text("Add music") input', `${S}/tone.mp3`); await page.waitForTimeout(400);
    await page.click('text=Quieter while people talk');
    await tab('Export');
    const save = async (text, file) => { const [d] = await Promise.all([page.waitForEvent('download', { timeout: 200000 }), page.click(`button:has-text("${text}")`)]); await d.saveAs(`${S}/${file}`); return d.suggestedFilename(); };
    await save('.srt', 'out.srt');
    const srt = fs.readFileSync(`${S}/out.srt`, 'utf8');
    check('the captions file has both languages and f***', /linea 0/.test(srt) && /f\*\*\*/.test(srt) && !/fuck/.test(srt) && /he'll/i.test(srt), srt.slice(0, 80).replace(/\n/g, '|'));
    await page.click('button:has-text("720p")');
    await save('Export MP4', 'tools.mp4');
    execSync(`ffmpeg -loglevel error -y -ss 2.2 -i "${S}/tools.mp4" -frames:v 1 "${S}/tools.png"`);
    await seek(2.7);
    await page.evaluate(() => document.querySelector('.ed-bigplay')?.remove()); 
    const prev = Buffer.from((await page.evaluate(() => document.querySelector('.ed-frame canvas').toDataURL('image/png'))).split(',')[1], 'base64'); fs.writeFileSync(`${S}/tools_prev.png`, prev);
    const pink = (c) => c[0] > 180 && c[1] < 90 && c[2] > 180, white = (c) => Math.min(...c) > 200;
    const a = [px(`${S}/tools_prev.png`, 0.87, 0.07), px(`${S}/tools.png`, 0.87, 0.07)], b = [px(`${S}/tools_prev.png`, 0.5, 0.3), px(`${S}/tools.png`, 0.5, 0.3)];
    check('the logo is in the preview and the video', a.every(pink), JSON.stringify(a));
    check('the text is in the preview and the video', b.every(white), JSON.stringify(b));
    // how loud a tone is in a stretch of the video
    const tone = (hz, from, len) => +execSync(`ffmpeg -hide_banner -ss ${from} -t ${len} -i "${S}/tools.mp4" -af "bandpass=f=${hz}:width_type=h:w=60,bandpass=f=${hz}:width_type=h:w=60,volumedetect" -f null - 2>&1 | grep mean_volume | grep -o "[-0-9.]* dB" | cut -d' ' -f1`).toString();
    check('the music plays through the whole video', tone(3000, 1, 2) > -45 && tone(3000, 12, 2) > -45, `${tone(3000, 1, 2)} dB, ${tone(3000, 12, 2)} dB`);
    // "fuck" is said at 4.70-5.00 s, so 4.20-4.50 s in the video; "he'll" at 0.5 s
    check('the beep is on the swear and not on “he’ll”', tone(1000, 4.25, 0.2) > tone(1000, 0.55, 0.2) + 8, `${tone(1000, 4.25, 0.2)} vs ${tone(1000, 0.55, 0.2)} dB`);
  });
  check('no page errors', errs.length === 0, errs.join(' | ').slice(0, 200));
  done();
  await browser.close();
})().catch((e) => { console.error('CRASH', e.message.slice(0, 400)); process.exit(1); });
