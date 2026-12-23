// A 35-minute video start to finish with the real free captions; the app's window is closed halfway and opened again.
//   node long-video.cjs <app folder> <free port> <video with speech>      (about 12 minutes, needs internet for the speech model; QUICK=1 pretends the captions, 1 minute)
const { chromium } = require('playwright'); const { spawn } = require('child_process'); const [dir, port, V] = process.argv.slice(2); const U = `http://localhost:${port}/studio`;
const env = { PATH: process.env.PATH, HOME: process.env.HOME }; const wait = (ms) => new Promise((r) => setTimeout(r, ms)); let bad = 0; const T0 = Date.now(); const at = () => `${((Date.now() - T0) / 60000).toFixed(1)} min`;
const check = (n, ok, i = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  (${at()}${i !== '' ? `, ${i}` : ''})`); };
const start = () => spawn('node', ['node_modules/astro/bin/astro.mjs', 'dev', '--port', port, '--ignore-lock'], { cwd: dir, env, stdio: 'ignore' });
const up = async () => { for (let i = 0; i < 150; i++) { try { await fetch(U); return; } catch { await wait(200); } } };
(async () => {
    let s = start(); await up(); const b = await chromium.launch(); const page = await b.newPage({ viewport: { width: 1366, height: 900 } }); page.setDefaultTimeout(20000); if (process.env.QUICK) await page.route('**/api/transcribe', (r) => r.fulfill({ json: { language: 'english', words: Array.from({ length: 1100 }, (_, i) => ({ text: i % 10 === 9 ? 'road.' : 'driving', start: i * 0.54, end: i * 0.54 + 0.4 })), segments: Array.from({ length: 110 }, (_, i) => ({ start: i * 5.4, end: i * 5.4 + 5.2, text: 'driving driving driving down the road.' })) } })); const errs = []; page.on('pageerror', (e) => errs.push(e.message));
    const get = () => page.evaluate(() => new Promise((r) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const a = o.result.transaction('projects').objectStore('projects').getAll(); a.onsuccess = () => r(a.result[0] && { status: a.result[0].status, part: a.result[0].partial?.nextChunk, words: a.result[0].transcript?.words, visual: a.result[0].visual, clips: a.result[0].clips }); }; }));
    const until = async (f, min) => { const t = Date.now(); while (Date.now() - t < min * 60000) { const p = await get(); if (p?.status === 'error') return null; if (p && f(p)) return p; await wait(1000); } return null; };
    const fail = async () => (await page.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 300);
    try {
        await page.goto(U); await page.waitForSelector('[data-pill="more"]', { timeout: 60000 }); await wait(1500);
        await page.setInputFiles('main input[type=file][multiple]', V); await page.waitForSelector('text=click to change');
        await page.click('[data-pill="more"]'); await page.click('summary:has-text("Caption settings")'); await page.locator(process.env.QUICK ? 'text=OpenAI (paid, faster)' : 'button:has-text("Fastest")').first().click(); await page.click('[data-upload-bar] button');
        let p; if (!process.env.QUICK) { p = await until((x) => x.part >= 5, 12); check('captioning is going', !!p, p ? `part ${p.part}` : await fail());
        const gone = new Promise((r) => s.once('exit', r)); s.kill('SIGKILL'); await gone; await wait(25000); s = start(); await up();
        p = await until((x) => x.words, 20); check('captions finish though the app was closed in between', !!p, p ? `${p.words.length} words, last one at ${Math.round(p.words.at(-1).end)} s` : await fail());
        check('the whole video has captions', !!p && p.words.at(-1).end > 2000); }
        p = await until((x) => x.status === 'awaiting-paste', 8); check('then it asks for Claude’s answer', !!p, p ? `${p.visual?.length} picture moments` : await fail());
        await page.locator('textarea[aria-label^="Claude\'s answer"]').first().fill('Here you go:\n```json\n' + JSON.stringify([{ title: 'First', start: 60, end: 85, score: 80, hook: 'x' }, { title: 'Late', start: '30:10', end: '30:40', score: 91, hook: 'y' }]) + '\n```'); await page.click('text=Create my clips');
        p = await until((x) => x.status === 'ready' && x.clips.length === 2, 3); check('makes the clips from the answer', !!p, p ? p.clips.map((c) => `${c.start}-${c.end}`).join() : await fail());
        await page.locator('[role=button].panel').first().click(); await page.waitForTimeout(3000); await page.screenshot({ path: V + '.png' });
        const dl = page.waitForEvent('download', { timeout: 240000 }); await page.click('.ed-export'); await page.click('button:has-text("Export MP4")');
        const d = await dl; await d.saveAs(V + '.clip.mp4'); const len = +require('child_process').execSync(`ffprobe -v error -show_entries format=duration -of csv=p=0 "${V}.clip.mp4"`).toString();
        check('and exports the late one', d.suggestedFilename().endsWith('.mp4') && Math.abs(len - 30) < 1, `${len.toFixed(1)} s`);
    } catch (e) { check('finished', false, e.message.split('\n')[0].slice(0, 200)); }
    check('no page errors', !errs.length, errs.join('|').slice(0, 200)); await b.close(); s.kill('SIGKILL'); process.exit(bad ? 1 : 0);
})();
