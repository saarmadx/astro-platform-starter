// Presses random buttons, sliders and keys everywhere for a while and looks for crashes.
//   node clicker.cjs <assets> [seconds] [seed]
const { execFileSync } = require('child_process'); const fs = require('fs');
const { say, clip, project, open, check, step, done } = require('./seed.cjs');
const S = process.argv[2], SECONDS = +(process.argv[3] ?? 60); let seed = +(process.argv[4] ?? 7); const V = `${S}/clicker.mp4`;
if (!fs.existsSync(V)) execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=40', '-f', 'lavfi', '-i', 'sine=f=300:d=40', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', V]);
const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
// things that start long work, need the internet, leave the app or delete the project are left alone
const LEAVE = /delete project|delete this|export|redo captions|find new|compilation|make video|download|back up|restore|just the clips|whole video|best quality|find eyes|face zoom|detect|scan|try again|regenerate|new tab|claude\.ai|youtube|tiktok|voice|record|publish|home|all projects|open ocean|cancel|copy the prompt|project name|create my clips/i;
(async () => {
    const words = say([[2, 'one two three four five'], [8, 'six seven eight nine'], [14, 'ten eleven twelve'], [22, 'so this is it bro'], [30, 'what no way']]);
    const segs = [[2, 6], [8, 12], [14, 18]].map(([start, end], i) => ({ id: `s${i}`, start, end }));
    const { browser, page, errs, get, openProject } = await open([project('one', V, words, [clip('a', 2, 18, { segs, zooms: [{ start: 8, end: 9, scale: 1.3 }] }), clip('b', 22, 34)])], { context: { acceptDownloads: false } });
    page.setDefaultTimeout(3000); page.on('dialog', (d) => d.dismiss().catch(() => {}));
    const log = []; const broken = async () => (await page.locator('body').innerText()).trim().length < 40;
    const begin = async () => { await page.goto('http://localhost:4321/studio'); await page.waitForSelector('text=Turn one long video', { timeout: 20000 }); await openProject('Project one', V); };
    const editor = async (n) => { await page.locator('button:has-text("Edit"):visible').nth(n).click({ timeout: 8000 }); await page.waitForSelector('.ed-stage canvas', { timeout: 8000 }); };
    let presses = 0, stuck = 0; const tabs = ['Captions', 'Layout', 'Effects', 'Post', 'Thumbnail', 'Export'];
    await step('random presses', async () => {
        await begin(); await editor(0); const end = Date.now() + SECONDS * 1000; let tab = 0;
        while (Date.now() < end && !errs.length) {
            if (!(await page.locator('.ed-stage canvas').count())) { await begin(); await editor(rnd(2)); }
            if (presses % 14 === 0) await page.locator('.ed-tab', { hasText: tabs[tab++ % tabs.length] }).click({ timeout: 1500 }).catch(() => {});
            const kind = rnd(10); presses++;
            try {
                if (kind < 6) {
                    const did = await page.evaluate(({ r, leave }) => {
                        const no = new RegExp(leave, 'i'); const ok = [...document.querySelectorAll('button, select, input, summary')].filter((e) => { const b = e.getBoundingClientRect(); const t = `${e.innerText ?? ''} ${e.getAttribute('aria-label') ?? ''} ${e.title ?? ''}`; return b.width > 3 && b.height > 3 && !e.disabled && e.type !== 'file' && !no.test(t) && !/^(Back|Next clip|Previous clip)/i.test(t.trim()); });
                        const e = ok[r % ok.length]; if (!e) return 'nothing'; const set = (v) => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value').set.call(e, v); e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); };
                        const name = `${e.tagName} ${(e.innerText || e.getAttribute('aria-label') || e.title || e.type || '').slice(0, 30)}`;
                        if (e.tagName === 'SELECT') set(e.options[r % e.options.length].value); else if (e.type === 'range') set(String(+e.min + ((+e.max - +e.min) * (r % 11)) / 10)); else if (e.type === 'text' || e.type === 'number') set(['', '-5', 'hello 😂', '99999', '1:99'][r % 5]); else e.click();
                        return name;
                    }, { r: rnd(1e6), leave: LEAVE.source });
                    log.push(did);
                } else if (kind < 8) { const k = ['Space', 's', 'Delete', 'Control+z', 'Control+Shift+z', 'ArrowLeft', 'ArrowRight', 'm', '+', '-', 'Escape', 'Home', 'End', 'Control+c', 'Control+v'][rnd(15)]; await page.keyboard.press(k); log.push(`key ${k}`); }
                else { const b = await page.locator('.tl-scroll').first().boundingBox({ timeout: 1000 }); if (b) { const x = b.x + 110 + rnd(Math.max(1, b.width - 130)), y = b.y + rnd(Math.max(1, b.height)); await page.mouse.move(x, y); await page.mouse.down({ button: rnd(5) ? 'left' : 'right' }); await page.mouse.move(x + rnd(200) - 100, y + rnd(30) - 15, { steps: 3 }); await page.mouse.up(); log.push('drag on the timeline'); } }
            } catch (e) { stuck++; log.push(`(${String(e.message).split('\n')[0].slice(0, 60)})`); await page.mouse.up().catch(() => {}); }
            await page.waitForTimeout(40); if (await broken()) { errs.push('the page went empty'); break; }
        }
        check(`${presses} random presses without a crash`, errs.length === 0 && presses > SECONDS, errs.length ? `${errs[0]} after: ${log.slice(-6).join(' > ')}` : `${stuck} presses did nothing`);
    });
    await step('the other pages', async () => {
        const end = Date.now() + Math.min(25, SECONDS / 2) * 1000; let n = 0; log.length = 0; const places = ['project', 'Home', 'Post planner', 'Brand kit'];
        while (Date.now() < end && !errs.length) {
            if (n % 16 === 0) { const w = places[(n / 16) % 4]; await begin(); if (w !== 'project') await page.locator('header button, header a, nav button, nav a', { hasText: w }).first().click().catch(() => {}); await page.waitForTimeout(300); log.push(`[${w}]`); }
            n++; log.push(await page.evaluate(({ r, leave }) => {
                const no = new RegExp(leave, 'i'); const ok = [...document.querySelectorAll('main button, main select, main input, main textarea, main summary, .fixed button, .fixed input')].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 3 && !e.disabled && e.type !== 'file' && !no.test(`${e.innerText ?? ''} ${e.getAttribute('aria-label') ?? ''} ${e.title ?? ''}`); });
                const e = ok[r % ok.length]; if (!e) return 'nothing'; const set = (v) => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value').set.call(e, v); e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); };
                const name = `${e.tagName} ${(e.innerText || e.getAttribute('aria-label') || e.title || e.type || '').slice(0, 30)}`;
                if (e.tagName === 'SELECT') set(e.options[r % e.options.length].value); else if (/range|date|time|color/.test(e.type)) { if (e.type === 'range') set(String((+e.min + +e.max) / 2)); } else if (e.tagName === 'TEXTAREA' || /text|number|search|url|password/.test(e.type)) set(['', '-5', 'hello 😂', '99999', '[{"title":1}]'][r % 5]); else e.click();
                return name;
            }, { r: rnd(1e6), leave: LEAVE.source })); await page.waitForTimeout(60); if (await broken()) errs.push('the page went empty');
        }
        check(`${n} random presses on the other pages without a crash`, errs.length === 0 && n > 10, errs.length ? `${errs[0]} after: ${log.slice(-6).join(' > ')}` : '');
    });
    await step('what was saved', async () => {
        const p = await get('one'); const bad = []; const look = (o, at) => { if (typeof o === 'number' && !Number.isFinite(o)) bad.push(at); else if (o && typeof o === 'object') for (const k in o) look(o[k], `${at}.${k}`); }; look(p, 'project');
        for (const c of p.clips) { if (!(c.end > c.start)) bad.push(`${c.id} has no length`); let last = -1; for (const s of c.segs ?? []) { if (!(s.end > s.start) || s.start < last - 0.001) bad.push(`${c.id} part ${JSON.stringify(s)}`); last = s.end; } for (const k of ['zooms', 'stickers']) for (const z of c[k] ?? []) if (!(z.end > z.start)) bad.push(`${c.id} ${k} ${JSON.stringify(z).slice(0, 80)}`); }
        check('the project is still healthy', bad.length === 0, bad.slice(0, 4).join(' | '));
        errs.length = 0; await begin(); await editor(0); await page.click('.ed-bigplay', { timeout: 8000 }).catch(() => {}); await page.waitForTimeout(1500); check('and opens and plays again', errs.length === 0 && !(await broken()), errs[0]);
    });
    await browser.close(); done();
})();
