// The follow layout keeps the eyes and mouth in the picture: a peanut that only has eyes and a mouth walks
// around, sits small in a facecam, and is gone. In the preview and in the exported video.
//   node follow.cjs <assets>      (needs python3 with pillow and numpy)
const { execFileSync } = require('child_process'); const fs = require('fs'); const path = require('path');
const { say, clip, project, open, check, step, done } = require('./seed.cjs');
const S = process.argv[2]; const V = `${S}/peanut.mp4`, T = `${S}/peanut.json`;
if (!fs.existsSync(T)) execFileSync('python3', [path.join(__dirname, 'peanut.py'), V, T]);
const truth = JSON.parse(fs.readFileSync(T)); const at = (t) => truth[Math.min(truth.length - 1, Math.round(t * 15))].slice(1);
const VW = 1280, VH = 720; const words = say([[1, 'look at this peanut'], [16, 'he is in the corner']]);
const seg = (id, start, end, layout) => ({ id, start, end, ...(layout ? { layout } : {}) });
(async () => {
    const base = { duration: 36, width: VW, height: VH };
    const { browser, page, errs, get, openProject } = await open([
        project('walk', V, words, [clip('a', 0, 13)], { ...base, style: { layout: 'fit' } }),
        project('parts', V, words, [clip('b', 1, 27, { segs: [seg('1', 1, 3), seg('2', 7, 9), seg('3', 15, 20), seg('4', 22, 27)] })], { ...base, style: { layout: 'fit' } }),
        project('card', V, words, [clip('d', 7, 9)], { ...base, style: { layout: 'auto' } }),
        project('nobody', V, words, [clip('c', 29, 35)], { ...base, style: { layout: 'fit' } })
    ]);
    /** where the eyes should be in the finished picture (0..1), from the app's own window */
    const eyes = (id, times) => page.evaluate(async ({ id, times, VW, VH }) => {
        const g = await import('/src/lib/geometry.ts'), tl = await import('/src/lib/timeline.ts');
        const p = await new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const r = o.result.transaction('projects').objectStore('projects').get(id); r.onsuccess = () => { o.result.close(); res(r.result); }; }; });
        const c = p.clips[0]; return times.map(([t, x, y]) => { const st = tl.styleAt(c, p.style, t); const w = g.frameWindow(c, st, VW, VH, t), way = g.cropPath(c, st, VW, VH); return [t, (x * VW - (VW - w.cw) * g.posAt(way, t)) / w.cw, (y * VH - (VH - w.ch) * g.posAt(way, t, 'y')) / w.ch].map((n) => +n.toFixed(2)); });
    }, { id, times, VW, VH });
    const home = async () => { await page.goto('http://localhost:4321/studio'); await page.waitForSelector('text=Turn one long video'); };
    const edit = async (name) => { await openProject(name, V); await page.locator('button:has-text("Edit"):visible').first().click(); await page.waitForSelector('.ed-stage canvas'); await page.click('.ed-tab:has-text("Layout")'); };
    const found = async () => { await page.waitForSelector('[data-follow-state]:has-text("✓"), [data-follow-state]:has-text("movement")', { timeout: 60000 }); return page.locator('[data-follow-state]').innerText(); };
    const good = (list, side = 0.2) => list.filter(([, x, y]) => Math.abs(x - 0.5) < side && y > 0.15 && y < 0.75).length / list.length;
    const every = (a, b, s) => { const o = []; for (let t = a; t < b; t += s) o.push([+t.toFixed(2), ...at(t)]); return o; };
    /** the brown and skin colours of the peanut in the middle of a picture of the export */
    const save = async (file) => { await page.click('.ed-export'); await page.locator('button:has-text("720p")').first().click(); const d = page.waitForEvent('download', { timeout: 90000 }); await page.click('button:has-text("Export MP4")'); await (await d).saveAs(`${S}/${file}`); };
    /** finds the eyes again in the finished video, with the app's own detector */
    const inVideo = async (file, times) => { await page.evaluate(() => { document.querySelector('#made')?.remove(); const i = document.createElement('input'); i.type = 'file'; i.id = 'made'; i.style.display = 'none'; document.body.append(i); }); await page.setInputFiles('#made', `${S}/${file}`); return page.evaluate(async (times) => { const f = await import('/src/lib/faces.ts'); const v = await f.openVideo(URL.createObjectURL(document.querySelector('#made').files[0])); const out = []; for (const t of times) { const e = await f.findEyes(v, t); out.push(e && [+e.x.toFixed(2), +e.y.toFixed(2)]); } return out; }, times); };

    await step('a peanut that walks around', async () => {
        await edit('Project walk'); const t0 = Date.now(); await page.locator('button:has-text("Follow face")').first().click(); const say = await found();
        check('choosing the layout is enough: it looks by itself', /✓/.test(say), `${((Date.now() - t0) / 1000).toFixed(1)} s`);
        const e = await eyes('walk', (await get('walk'), every(0.2, 12.8, 0.4))); check('the eyes stay in the middle while he walks', good(e) > 0.93, `${Math.round(good(e) * 100)}% ${e.filter((q) => good([q]) === 0).join(' / ')}`);
        // the camera's speed never jumps: no jerks (window widths per second, looked at 30 times a second)
        const way = await page.evaluate(async () => { const g = await import('/src/lib/geometry.ts'); const p = await new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const r = o.result.transaction('projects').objectStore('projects').get('walk'); r.onsuccess = () => { o.result.close(); res(r.result); }; }; }); const c = p.clips[0], st = { ...p.style, layout: 'auto' }, path = g.cropPath(c, st, 1280, 720); const w = g.frameWindow(c, st, 1280, 720, 5).cw; const x = []; for (let t = 0; t < 13; t += 1 / 30) x.push((g.posAt(path, t) * (1280 - w)) / w); let still = 0, jerk = 0; for (let i = 2; i < x.length; i++) { jerk = Math.max(jerk, Math.abs(x[i] - 2 * x[i - 1] + x[i - 2]) * 30); if (i < 105 && x[i] !== x[i - 1]) still++; } return { jerk: +jerk.toFixed(2), wobbles: still }; });
        check('the camera moves softly, and rests while he stands still', way.jerk < 1 && way.wobbles < 30, JSON.stringify(way));
        await save('follow_walk.mp4'); const v = await inVideo('follow_walk.mp4', [1, 3, 5, 7, 8.5, 10, 12]); check('and in the exported video', v.filter((q) => q && Math.abs(q[0] - 0.5) < 0.22).length >= 6, JSON.stringify(v));
    });
    await step('parts and a small facecam', async () => {
        await home(); await edit('Project parts');
        // the part under the playhead is selected: choosing the layout changes only that one
        await page.click('.ed-choice:has-text("Follow the eyes and mouth")'); check('it looks by itself for one part', /✓/.test(await found()), JSON.stringify((await get('parts')).clips[0].trackFor));
        await page.keyboard.press('Escape'); await page.waitForSelector('text=Set every part at once'); await page.locator('button:has-text("Follow face")').first().click(); await page.waitForTimeout(900);
        check('and for all parts at once', /✓/.test(await found()) && (await get('parts')).clips[0].trackFor.length === 4, JSON.stringify((await get('parts')).clips[0].trackFor));
        await get('parts'); const small = await eyes('parts', [...every(15.2, 20, 0.4), ...every(22.2, 27, 0.4)]), big = await eyes('parts', [...every(1.2, 3, 0.4), ...every(7.2, 9, 0.4)]);
        const wins = await page.evaluate(async () => { const g = await import('/src/lib/geometry.ts'); const p = await new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const r = o.result.transaction('projects').objectStore('projects').get('parts'); r.onsuccess = () => { o.result.close(); res(r.result); }; }; }); return [2, 17].map((t) => Math.round(g.frameWindow(p.clips[0], { ...p.style, layout: 'auto' }, 1280, 720, t).cw)); });
        check('it goes closer only where the face is small', wins[1] < wins[0] * 0.75, JSON.stringify(wins));
        check('a face low in the corner comes above the captions', small.every((q) => q[2] < 0.66), JSON.stringify(small[3]));
        check('a small face in the corner is found and followed', good(small, 0.25) > 0.9, `${Math.round(good(small, 0.25) * 100)}% ${JSON.stringify(small[3])}`); check('and the big one before it', good(big, 0.25) > 0.9, `${Math.round(good(big, 0.25) * 100)}% ${JSON.stringify(big[0])}`);
        await page.locator('[data-follow-face] button:has-text("Close")').click(); const p = await get('parts'); check('the camera can come closer', p.style.followSize === 'close');
        await save('follow_parts.mp4'); const v = await inVideo('follow_parts.mp4', [1, 3, 5, 7, 10, 12]); check('exported: he is there after every cut', v.filter(Boolean).length >= 5, JSON.stringify(v));
        await page.click('.ed-tab:has-text("Layout")'); await page.click('button:has-text("Click the face myself")'); const b = await page.locator('.ed-stage canvas').boundingBox(); await page.mouse.click(b.x + b.width / 2, b.y + b.height * 0.45); await page.waitForTimeout(300);
        check('clicking the face pins the camera there', (await get('parts')).clips[0].trackKind === 'hand'); await page.keyboard.press('Control+z'); check('and Undo takes it back', (await get('parts')).clips[0].trackKind === 'face');
    });
    await step('exported without opening the editor', async () => {
        await home(); await openProject('Project card', V); const d = page.waitForEvent('download', { timeout: 60000 }); await page.locator('[data-export-one]').first().click(); await (await d).saveAs(`${S}/follow_card.mp4`);
        const v = await inVideo('follow_card.mp4', [0.3, 1, 1.7]); check('exporting straight from the list follows him too', v.every((q) => q && Math.abs(q[0] - 0.5) < 0.2), JSON.stringify(v)); // he stands far right in the video
    });
    await step('nobody there', async () => {
        await home(); await edit('Project nobody'); await page.locator('button:has-text("Follow face")').first().click(); const say = await found(); check('without a face it follows the movement, and says so', /movement/.test(say), say);
    });
    await step('a search that runs out of time', async () => {
        await page.evaluate(() => { document.querySelector('#late')?.remove(); const i = document.createElement('input'); i.type = 'file'; i.id = 'late'; document.body.append(i); }); await page.setInputFiles('#late', V);
        const r = await page.evaluate(async () => {
            const f = await import('/src/lib/follow.ts'); const url = URL.createObjectURL(document.querySelector('#late').files[0]); const style = { aspect: '9:16', layout: 'auto' };
            // every look takes a while, like a heavy 4K video
            const draw = CanvasRenderingContext2D.prototype.drawImage; CanvasRenderingContext2D.prototype.drawImage = function (...a) { if (a[0] instanceof HTMLVideoElement) { const till = performance.now() + 60; while (performance.now() < till); } return draw.apply(this, a); };
            let c = { id: 'x', start: 0, end: 13 }; const got = await f.followClip(url, c, style, { budgetMs: 2500 }); const first = got.trackFor; c = { ...c, ...got }; const left = f.followMissing(c, style);
            CanvasRenderingContext2D.prototype.drawImage = draw;
            for (let i = 0; i < 4 && f.followMissing(c, style).length; i++) c = { ...c, ...(await f.followClip(url, c, style)) };
            return { first, left, all: f.followMissing(c, style).length === 0, last: Math.max(...c.track.map((p) => p.t)), sorted: c.track.every((p, i) => !i || p.t >= c.track[i - 1].t) };
        });
        check('only the part that was looked at counts as searched, the rest follows later', r.first.at(-1)[1] < 12 && r.left.length > 0 && r.all && r.last > 12.5 && r.sorted, JSON.stringify(r));
    });
    check('no errors on the page', errs.length === 0, errs.slice(0, 2).join(' | '));
    await browser.close(); done();
})();
