// The app's own server (the black window) is gone when a video starts, then comes back.   node server-gone.cjs <app folder> <free port> <assets>
const { chromium } = require('playwright'); const { spawn } = require('child_process'); const fs = require('fs'); const [dir, port, S] = process.argv.slice(2); const U = `http://localhost:${port}/studio`;
const env = { PATH: process.env.PATH, HOME: process.env.HOME }; const wait = (ms) => new Promise((r) => setTimeout(r, ms)); let bad = 0;
const check = (n, ok, i = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${i ? `  (${i})` : ''}`); };
const start = () => spawn('node', ['node_modules/astro/bin/astro.mjs', 'dev', '--port', port, '--ignore-lock'], { cwd: dir, env, stdio: 'ignore' });
const up = async () => { for (let i = 0; i < 150; i++) { try { await fetch(U); return; } catch { await wait(200); } } };
const stop = async (s) => { const gone = new Promise((r) => s.once('exit', r)); s.kill('SIGKILL'); await gone; };
(async () => {
    let s = start(); await up(); const b = await chromium.launch(); const c = await b.newContext({ viewport: { width: 1300, height: 760 } }); const page = await c.newPage(); page.setDefaultTimeout(20000);
    // it went away before the page could get the video engine ready (afterwards it isn't needed: see keeps-going.cjs)
    let blocked = true; await c.route(/^https?:..[^/]+.ffmpeg./, (r) => (blocked ? r.abort('connectionrefused') : r.continue()));
    await c.route('**/api/transcribe', (r) => r.fulfill({ json: JSON.parse(fs.readFileSync(S + '/ui/demo_tx.json')) }));
    const text = () => page.locator('body').innerText(); const see = async (re, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (re.test(await text())) return true; await wait(200); } return false; };
    try {
        await page.goto(U); await page.waitForSelector('[data-pill="more"]', { timeout: 60000 }); await wait(2000);
        await page.setInputFiles('main input[type=file][multiple]', S + '/ui/demo.mp4'); await page.waitForSelector('text=click to change');
        await page.click('[data-pill="more"]'); await page.click('summary:has-text("Caption settings")'); await page.click('text=OpenAI (paid, faster)'); await page.click('[data-pill="pick"]'); await page.click('button:has-text("Laugh detector")');
        await stop(s); await page.click('[data-upload-bar] button');
        const told = await see(/start-windows\.bat/, 12000); const t1 = await text(); await wait(300); if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
        check('says what to do, in plain words', told && !/Failed to fetch/.test(t1), t1.replace(/\s+/g, ' ').slice(-220));
        blocked = false; s = start(); await up(); check('carries on by itself once the app runs again', await see(/[1-9]\d* clips?\b/, 45000), (await text()).replace(/\s+/g, ' ').slice(0, 160)); check('and the message goes away', !(await page.locator('[data-app-gone]').count()));
    } catch (e) { check('finished', false, e.message.slice(0, 200)); }
    await b.close(); await stop(s); process.exit(bad ? 1 : 0);
})();
