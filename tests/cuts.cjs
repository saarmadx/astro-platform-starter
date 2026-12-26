// The preview at cuts, on a video where jumping is slow (like long YouTube videos): never black, no gap.
//   node cuts.cjs <assets>
const { execFileSync } = require('child_process'); const fs = require('fs');
const { say, clip, project, open, check, step, done } = require('./seed.cjs');
const S = process.argv[2]; const V = `${S}/slowseek.mp4`;
// full HD, bright all over, and only one picture every 10 s the player can start from
if (!fs.existsSync(V)) execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30:d=60', '-f', 'lavfi', '-i', 'sine=f=300:d=60', '-vf', 'drawbox=c=white@0.4:t=fill', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '300', '-keyint_min', '300', '-sc_threshold', '0', '-crf', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', V]);
const segs = [[2, 4], [9, 11], [18.5, 20.5], [28, 30], [38.8, 41], [49, 51]].map(([start, end], i) => ({ id: `s${i}`, start, end }));
const OUT = segs.reduce((a, s) => a + s.end - s.start, 0);
const words = say([[2.2, 'one two three'], [9.2, 'four five six'], [18.8, 'seven eight nine'], [28.2, 'ten eleven'], [39, 'twelve thirteen'], [49.2, 'the end now']]);
const zooms = segs.slice(1).map((s) => ({ start: s.start, end: s.start + 0.8, scale: 1.3 }));
const cut = (id, more = {}) => clip(id, 2, 51, { segs, zooms, ...more });
/** watches the picture on every frame while `ms` pass */
const watch = (page, ms, sel = 'canvas') => page.evaluate(({ ms, sel }) => new Promise((res) => {
    const big = [...document.querySelectorAll(sel)].filter((c) => c.width >= 300 && c.height >= 500)[0];
    const s = Object.assign(document.createElement('canvas'), { width: 12, height: 20 }); const x = s.getContext('2d', { willReadFrequently: true });
    const t0 = performance.now(); let frames = 0, black = 0, lastKey = '', since = t0, still = 0; const at = [];
    const tick = () => {
        const now = performance.now(); x.drawImage(big, 0, 0, 12, 20); const d = x.getImageData(0, 0, 12, 20).data; let dark = 0, key = '';
        for (let i = 0; i < d.length; i += 4) { if (d[i] + d[i + 1] + d[i + 2] < 45) dark++; key += (d[i] >> 2) + ','; }
        frames++; if (dark > 170) { black++; at.push(Math.round(now - t0)); }
        if (key !== lastKey) { lastKey = key; since = now; } still = Math.max(still, now - since);
        if (now - t0 < ms) requestAnimationFrame(tick); else res({ frames, black, still: Math.round(still), at: at.slice(0, 5) });
    };
    tick();
}), { ms, sel });
(async () => {
    const base = { duration: 60, width: 1920, height: 1080 };
    const ps = [
        project('plain', V, words, [cut('a'), clip('b', 30, 36)], { ...base, style: { layout: 'split', facecam: { x: 0, y: 0, w: 0.3, h: 0.3 } } }),
        project('extras', V, words, [cut('c', { teaser: { start: 39, end: 40.5 }, replay: { start: 28.2, end: 29.2, speed: 0.5, zoom: 1.2 } })], { ...base, style: { layout: 'fit' } })
    ];
    const { browser, page, errs, openProject } = await open(ps);
    const edit = async (n) => { await page.locator('button:has-text("Edit"):visible').nth(n).click(); await page.waitForSelector('.ed-stage canvas'); await page.waitForTimeout(2500); };
    const playing = () => page.evaluate(() => { const v = [...document.querySelectorAll('video')].filter((v) => !v.paused); return { n: v.length, t: v[0]?.currentTime }; });
    await step('opening a clip', async () => {
        await openProject('Project plain', V); await edit(1);
        const all = await page.evaluate(() => [...document.querySelectorAll('video')].map((v) => +v.currentTime.toFixed(2)));
        check('a clip opens at its own start, not at the start of the video', all.length === 2 && all.every((t) => Math.abs(t - 30) < 0.1), `${all}`);
        await page.goto('http://localhost:4321/studio'); await page.waitForSelector('text=Turn one long video');
    });
    await step('plays over cuts', async () => {
        await openProject('Project plain', V); await edit(0);
        await page.click('.ed-bigplay'); const r = await watch(page, OUT * 1000 - 800);
        check('no black at any cut', r.black === 0 && r.frames > 60, JSON.stringify(r));
        check('and no long freeze at a cut', r.still < 700, `${r.still} ms`);
        const p = await playing(); check('one player at a time, near the end of the clip', p.n === 1 && p.t > 45, JSON.stringify(p));
        let q = p; for (let i = 0; i < 40 && !(q.t < 12); i++) { await page.waitForTimeout(100); q = await playing(); } check('starts over at the end', q.n === 1 && q.t < 12, JSON.stringify(q));
        await page.locator('.ed-stage canvas').click(); await page.waitForTimeout(400); check('pause pauses it all', (await playing()).n === 0 && await page.locator('.ed-bigplay').count() === 1);
    });
    await step('jumping around while paused', async () => {
        const w = watch(page, 3500); const box = await page.locator('.tl-ruler, [data-ruler]').first().boundingBox();
        for (let i = 1; i <= 6; i++) { await page.mouse.click(box.x + (box.width * i) / 7, box.y + box.height / 2); await page.waitForTimeout(400); }
        const r = await w; check('clicking through the timeline is never black', r.black === 0, JSON.stringify(r));
    });
    await step('watch all', async () => {
        await page.keyboard.press('Escape'); await page.goto('http://localhost:4321/studio'); await page.waitForSelector('text=Turn one long video'); await openProject('Project plain', V);
        await page.locator('button:has-text("Watch all")').first().click(); await page.waitForTimeout(1500); const r = await watch(page, 9000, '.fixed canvas');
        check('Watch all has no black either', r.black === 0 && r.frames > 40, JSON.stringify(r)); await page.keyboard.press('Escape');
    });
    await step('hook first and a replay', async () => {
        await page.goto('http://localhost:4321/studio'); await page.waitForSelector('text=Turn one long video'); await openProject('Project extras', V); await edit(0);
        await page.click('.ed-bigplay'); const r = await watch(page, (OUT + 3.5) * 1000);
        check('hook-first and replay have no black', r.black === 0 && r.frames > 60, JSON.stringify(r)); check('one player at a time', (await playing()).n === 1);
    });
    check('no errors on the page', errs.length === 0, errs.slice(0, 2).join(' | '));
    await browser.close(); done();
})();
