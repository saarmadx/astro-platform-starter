// The layouts made of several pictures: the picker works, and the exported video looks like the preview
// (normal, zoomed in, and zoomed in on a point).
// node layouts.cjs <assets folder> [port] [9:16 | 1:1 | 16:9]   (one shape, or all three)
const { chromium } = require('playwright');
const fs = require('fs');
const { execSync } = require('child_process');
const [S, port = 4321, only] = process.argv.slice(2);
const tx = JSON.parse(fs.readFileSync(S + '/ui/demo_tx.json'));
const check = (n, ok, info = '') => console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${info ? `  (${info})` : ''}`);
const NEW = ['below', 'card', 'react', 'side', 'square', 'closeup'];
const ALL = ['auto', 'split', 'pip', 'manual', 'fit', ...NEW];
const FACE = { x: 0.752, y: 0.045, w: 0.232, h: 0.3 };
const USED = [...NEW, 'split', 'fit']; // two older ones as well
const PART = 4; // seconds each layout is shown
const db = (page, fn, arg) => page.evaluate(([src, arg]) => new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const st = o.result.transaction('projects', 'readwrite').objectStore('projects'); const a = st.getAll(); a.onsuccess = () => { const p = a.result[0]; const out = new Function('p', 'arg', src)(p, arg); if (out) return res(out); st.put(p); st.transaction.oncomplete = () => res(null); }; }; }), [fn, arg]);
(async () => {
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    page.setDefaultTimeout(20000);
    const errs = []; page.on('pageerror', (e) => errs.push(e.message));
    await page.route('**/api/transcribe', (r) => r.fulfill({ json: tx }));
    await page.goto(`http://localhost:${port}/studio`, { timeout: 60000 }); await page.waitForSelector('text=Turn one long video', { timeout: 60000 });
    await page.click('text=Captions only');
    await page.setInputFiles('main input[type=file][multiple]', S + '/ui/demo.mp4'); await page.waitForSelector('text=click to change');
    await page.$('[data-pill="more"][aria-expanded="false"]').then((e) => e && e.click()).then(() => page.click('summary:has-text("Caption settings")')); await page.click('text=OpenAI (paid, faster)');
    await page.click('button:has-text("Add captions")'); await page.waitForSelector('.tl-seg', { timeout: 120000 }); await page.waitForTimeout(1200);

    // ---- the picker
    await page.click('.ed-tab:has-text("Layout")'); await page.waitForTimeout(200);
    check('all 11 layouts can be picked', (await page.locator('.ed-layouts [data-layout]').count()) === 11);
    const kept = [];
    for (const id of ALL) { await page.click(`.ed-layouts [data-layout="${id}"]`); await page.waitForTimeout(250); if ((await page.getAttribute(`.ed-layouts [data-layout="${id}"]`, 'aria-pressed')) === 'true') kept.push(id); }
    check('each one lights up when picked', kept.length === 11, kept.join(', '));
    await page.waitForTimeout(700);
    check('the choice is saved', (await db(page, 'return p.style.layout')) === 'closeup');

    // ---- one clip, a different layout in each part, with zooms
    await db(page, `
        const c = p.clips[0]; c.start = 2; c.end = 2 + arg.ids.length * arg.part;
        c.segs = arg.ids.map((id, i) => ({ id: 's' + i, start: 2 + i * arg.part, end: 2 + (i + 1) * arg.part, layout: id }));
        c.zooms = arg.ids.flatMap((id, i) => { const s = 2 + i * arg.part; return [{ start: s + 1.4, end: s + 2.4, scale: 1.3 }, { start: s + 2.7, end: s + 3.7, scale: 1.5, fx: i % 2 ? 0.5 : 0.87, fy: i % 2 ? 0.75 : 0.18 }]; });
        c.sfx = []; c.shakes = []; c.hookTitle = undefined; c.replay = undefined; c.freeze = undefined; c.transition = undefined;
        p.style = { ...p.style, template: 'none', facecam: arg.face, emojis: false, progressBar: false, cropX: 0.45, followAction: false };`, { ids: USED, part: PART, face: FACE });
    await page.reload(); await page.waitForTimeout(1500);
    await page.locator('[data-project-card]').first().click();
    await page.setInputFiles('main label:has-text("select the original video") input[type=file]', S + '/ui/demo.mp4'); await page.waitForTimeout(1000);
    if (!(await page.locator('.tl-seg').count())) await page.locator('main .panel.group').first().click();
    await page.waitForSelector('.tl-seg'); await page.waitForTimeout(1200);
    check('the timeline shows every part', (await page.locator('.tl-seg').count()) === USED.length);
    const seekShot = (t) => page.evaluate(async (t) => {
        const v = document.querySelector('video[data-active]'); v.pause();
        await new Promise((r) => { v.addEventListener('seeked', r, { once: true }); v.currentTime = t; });
        await new Promise((r) => setTimeout(r, 350));
        return document.querySelector('.ed-frame canvas').toDataURL('image/png');
    }, t);
    /** keeps a picture small (so a shift of a pixel or two doesn't count) and compares it with others: average difference, 0..255 */
    const keep = (key, src) => page.evaluate(async ([key, src]) => { const i = new Image(); i.src = src; await i.decode(); const c = document.createElement('canvas'); c.width = 64; c.height = 64; const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(i, 0, 0, 64, 64); (window.__px ??= {})[key] = x.getImageData(0, 0, 64, 64).data; }, [key, src]);
    const differ = (key, others) => page.evaluate(([key, others]) => others.map((o) => { const p = window.__px[key], q = window.__px[o]; let s = 0; for (let i = 0; i < p.length; i++) if (i % 4 < 3) s += Math.abs(p[i] - q[i]); return s / (p.length * 0.75); }), [key, others]);
    // the exported file, opened in the browser like a viewer would
    await page.evaluate(() => { const i = document.createElement('input'); i.type = 'file'; i.id = 'made'; i.style.display = 'none'; document.body.append(i); window.__v = document.createElement('video'); window.__v.muted = true; });
    const open = async (file) => { await page.setInputFiles('#made', file); await page.evaluate(() => new Promise((ok, no) => { const v = window.__v; v.onloadeddata = ok; v.onerror = () => no(new Error('the exported file does not play: ' + v.error?.message)); v.src = URL.createObjectURL(document.getElementById('made').files[0]); v.load(); })); };
    const frame = (t) => page.evaluate(async (t) => { const v = window.__v; await new Promise((r) => { v.addEventListener('seeked', r, { once: true }); v.currentTime = t; }); const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d').drawImage(v, 0, 0); return c.toDataURL('image/png'); }, t);
    for (const [aspect, name] of [['9:16', 'tall'], ['1:1', 'square'], ['16:9', 'wide']].filter(([a]) => !only || a === only)) {
        await page.keyboard.press('Escape'); await page.click('.ed-tab:has-text("Layout")'); await page.waitForTimeout(200);
        await page.locator('.ed-inspector button, button').filter({ hasText: new RegExp(`^${aspect}$`) }).first().click(); await page.waitForTimeout(500);
        const shots = [];
        for (let i = 0; i < USED.length; i++) for (const [k, dt] of [['plain', 0.7], ['zoom', 1.9], ['aimed zoom', 3.2]]) shots.push({ id: USED[i], k, out: i * PART + dt, png: await seekShot(2 + i * PART + dt) });
        for (const s of shots) await keep(s.id + s.k, s.png);
        await page.click('.ed-export'); await page.waitForTimeout(300);
        await page.locator('button:has-text("720p")').first().click();
        const dl = page.waitForEvent('download', { timeout: 300000 });
        await page.click('button:has-text("Export MP4")');
        const file = `${S}/lay_${name}.mp4`; await (await dl).saveAs(file);
        const len = +execSync(`ffprobe -v error -show_entries format=duration -of csv=p=0 "${file}"`).toString();
        check(`${aspect}: exported at the right length`, Math.abs(len - USED.length * PART) < 0.2, `${len.toFixed(2)} s`);
        await open(file);
        for (const id of USED) {
            const res = [];
            for (const s of shots.filter((x) => x.id === id)) {
                const png = await frame(s.out); // read by the browser, like viewers do (colours included)
                const f = `${S}/lay_${name}_${id}_${s.k[0]}`;
                for (const [n, d] of [['prev', s.png], ['out', png]]) fs.writeFileSync(`${f}_${n}.png`, Buffer.from(d.split(',')[1], 'base64'));
                // it must look like its own preview, and far more so than like any other layout or zoom
                await keep('out', png);
                const all = await differ('out', shots.map((o) => o.id + o.k));
                const at = shots.indexOf(s);
                res.push([s.k, all[at], Math.min(...all.filter((_, i) => i !== at))]);
            }
            check(`${aspect} ${id}: the video looks like the preview`, res.every(([, d, o]) => d < 8 && d < o / 2), res.map(([k, d, o]) => `${k} ${d.toFixed(1)}, nearest other ${o.toFixed(1)}`).join('; '));
        }
    }
    check('no page errors', errs.length === 0, errs.join(' | ').slice(0, 200));
    await browser.close();
})().catch((e) => { console.log('CRASH', e.message.slice(0, 400)); process.exit(1); });
