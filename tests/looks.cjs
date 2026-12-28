// Effects placed on the timeline by hand: add, change, move, copy, remove, and the export looks like the preview.
//   node looks.cjs <assets>
const { execFileSync } = require('child_process'); const fs = require('fs');
const { say, clip, project, open, check, step, done } = require('./seed.cjs');
const S = process.argv[2]; const V = `${S}/looks.mp4`;
// a colourful picture with sound
execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'gradients=s=1280x720:c0=0xd03020:c1=0x2060d0:c2=0x30b050:c3=0xe0c040:n=4:seed=3:speed=0.001:r=30:d=40', '-f', 'lavfi', '-i', 'sine=f=300:d=40', '-vf', 'drawgrid=w=160:h=120:t=6:c=white@0.8,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '16', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', '-shortest', V]);
const KINDS = ['bw', 'film', 'cold', 'gold', 'vivid', 'negative', 'night', 'glitch', 'vhs', 'blur', 'pixels', 'speed', 'leak', 'edges', 'bars'];
const words = say([[34, 'far away words']]);
// two parts, so times in the video and in the clip differ; the effects are 0.6 s each, 1 s apart
const segs = [{ id: 's0', start: 2, end: 10 }, { id: 's1', start: 13, end: 21 }];
const src = (out) => (out < 8 ? 2 + out : 13 + out - 8);
const looks = KINDS.map((kind, i) => ({ kind, amount: 0.8, start: src(i + 0.2), end: src(i + 0.8) }));
const diff = (a, b) => +execFileSync('python3', ['-I', '-c', `
import sys
from PIL import Image, ImageChops, ImageFilter
x,y=[Image.open(f).convert('RGB').resize((270,480)).filter(ImageFilter.GaussianBlur(1)) for f in sys.argv[1:3]]
h=ImageChops.difference(x,y).convert('L').histogram(); print(sum(i*c for i,c in enumerate(h))/sum(h))`, a, b]).toString();
(async () => {
    const base = { duration: 40, width: 1280, height: 720, style: { layout: 'manual', template: 'none' } };
    const { browser, page, errs, get, openProject } = await open([
        project('all', V, words, [clip('a', 2, 21, { segs, looks, freeze: { seconds: 1, text: '' } })], base),
        project('own', V, words, [clip('b', 2, 14)], base)
    ]);
    const edit = async (name) => {
        await page.goto('http://localhost:4321/studio'); await page.waitForSelector('text=Turn one long video');
        await openProject(`Project ${name}`, V); await page.locator('button:has-text("Edit"):visible').first().click(); await page.waitForSelector('.tl-seg'); await page.waitForTimeout(1200);
    };
    const at = async (t) => { await page.evaluate((t) => { const v = document.querySelector('video[data-active]'); v.pause(); v.currentTime = t; }, t); await page.waitForTimeout(450); };
    await step('by hand', async () => {
        await edit('own'); const cur = async () => (await get('own')).clips[0].looks ?? [];
        const seek = async (k) => { const r = await page.locator('.tl-seg').first().boundingBox(); const u = await page.locator('.tl-ruler').boundingBox(); await page.mouse.click(r.x + r.width * k, u.y + u.height / 2); await page.waitForTimeout(300); };
        await seek(0.25); await page.locator('.tl-tool:has-text("Effect")').click(); await page.waitForTimeout(500);
        check('the menu shows every effect on a picture', await page.locator('.tl-looks canvas').count() === KINDS.length);
        const m = await page.locator('.tl-menu').boundingBox(); check('the menu is fully on screen', m.y >= 0 && m.y + m.height <= 900 && m.x + m.width <= 1440, JSON.stringify(m));
        await page.screenshot({ path: `${S}/looks-menu.png` });
        await page.click('[data-look="glitch"]'); let l = await cur();
        check('an effect starts where the playhead is', l.length === 1 && l[0].kind === 'glitch' && Math.abs(l[0].start - 5) < 0.1 && Math.abs(l[0].end - 7) < 0.1, JSON.stringify(l));
        const b = await page.locator('.tl-look').boundingBox(); const px = b.width / 2;
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down(); await page.mouse.move(b.x + b.width / 2 + px * 1.5, b.y + b.height / 2, { steps: 5 }); await page.mouse.move(b.x + b.width / 2 + px * 3, b.y + b.height / 2, { steps: 5 }); await page.mouse.up(); l = await cur();
        check('drag it to another time', Math.abs(l[0].start - 8) < 0.2 && Math.abs(l[0].end - l[0].start - 2) < 0.05, JSON.stringify(l));
        const c = await page.locator('.tl-look').boundingBox(); await page.mouse.move(c.x + c.width - 3, c.y + c.height / 2); await page.mouse.down(); await page.mouse.move(c.x + c.width - 3 + px, c.y + c.height / 2, { steps: 5 }); await page.mouse.up(); l = await cur();
        check('drag its edge to make it longer', Math.abs(l[0].end - l[0].start - 3) < 0.2, JSON.stringify(l));
        await page.locator('[data-look-bar] input[type=range]').fill('0.4'); await page.locator('[data-look-bar] select').selectOption('vhs'); l = await cur();
        check('change the strength and the kind', l[0].amount === 0.4 && l[0].kind === 'vhs', JSON.stringify(l));
        await page.screenshot({ path: `${S}/looks-bar.png` });
        await page.click('button[title*="Undo"]'); l = await cur(); check('Undo', l[0].kind === 'glitch' && l[0].amount === 0.4, JSON.stringify(l));
        await page.click('.tl-tool:has-text("Copy")'); check('Copy', (await cur()).length === 2);
        await page.click('[data-look-bar] >> text=Whole clip'); l = await cur(); check('over the whole clip', l[1].start === 2 && l[1].end === 14, JSON.stringify(l));
        await page.click('[data-look-bar] >> text=Remove'); await page.locator('.tl-look').first().click(); await page.keyboard.press('Delete'); check('remove', (await cur()).length === 0);
    });
    await step('export', async () => {
        await edit('all'); const shots = {};
        const shot = async (name, t) => { await at(t); const d = await page.evaluate(() => document.querySelector('.ed-stage canvas').toDataURL('image/png')); fs.writeFileSync(shots[name] = `${S}/lk_${name}_p.png`, Buffer.from(d.split(',')[1], 'base64')); };
        const when = (i) => i + 0.545; // in the middle of a step of the moving effects
        for (let i = 0; i < KINDS.length; i++) await shot(KINDS[i], src(when(i)));
        await shot('plain', src(3.95));
        await page.click('.ed-export'); await page.waitForTimeout(300); await page.locator('button:has-text("720p")').first().click();
        const dl = page.waitForEvent('download', { timeout: 600000 }); await page.click('button:has-text("Export MP4")'); await (await dl).saveAs(`${S}/looks_out.mp4`);
        const frame = (t, name) => { execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-ss', String(t), '-i', `${S}/looks_out.mp4`, '-frames:v', '1', '-vf', 'scale=in_color_matrix=bt709:in_range=tv,format=rgb24', `${S}/lk_${name}_x.png`]); return `${S}/lk_${name}_x.png`; };
        const plain = frame(3.95, 'plain'); const zero = diff(plain, shots.plain);
        check('between the effects the picture is untouched', zero < 5, zero.toFixed(1));
        KINDS.forEach((k, i) => {
            const f = frame(when(i) - 0.015, k); const same = diff(f, shots[k]); const seen = diff(f, plain);
            check(`${k}: the export looks like the preview, and you can see it`, same < 6 && seen > Math.max(3, same * 1.3), `differs ${same.toFixed(1)}, changes the picture ${seen.toFixed(1)}`);
        });
        const len = +execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', `${S}/looks_out.mp4`]).toString();
        check('the video keeps its length', Math.abs(len - 17) < 0.15, `${len}`);
    });
    check('no errors on the page', !errs.length, errs.slice(0, 2).join(' | '));
    await browser.close(); done();
})().catch((e) => { console.error('CRASH', e.message.slice(0, 400)); process.exit(1); });
