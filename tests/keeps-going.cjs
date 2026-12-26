// The black window closes while the app is open: captions and exports still go on, and styles keep their look.
// Then it crashes: scripts/run.mjs starts it again.   node keeps-going.cjs <app folder> <free port> <assets>
const { spawn, execFileSync, spawnSync } = require('child_process'); const fs = require('fs');
const [dir, port, S] = process.argv.slice(2); process.env.APP_URL = `http://localhost:${port}/studio`;
const { say, clip, project, open, check, step, done } = require('./seed.cjs');
const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const V = `${S}/longish.mp4`;
if (!fs.existsSync(V)) execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=40', '-f', 'lavfi', '-i', 'sine=f=300:d=40', '-vf', 'drawbox=c=white@0.4:t=fill', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '300', '-pix_fmt', 'yuv420p', '-c:a', 'aac', V]);
const answers = async () => { try { return (await fetch(process.env.APP_URL, { signal: AbortSignal.timeout(3000) })).ok; } catch { return false; } };
const until = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await wait(150); } return false; };
const listener = () => execFileSync('lsof', ['-ti', `tcp:${port}`, '-s', 'tcp:listen']).toString().trim();
const start = () => spawn('node', ['scripts/run.mjs'], { cwd: dir, env: { PATH: process.env.PATH, HOME: process.env.HOME, OCEAN_FLOW_PORT: port }, stdio: 'ignore' });
(async () => {
    let app = start(); await until(answers, 40000);
    const old = listener(); process.kill(+old, 'SIGKILL'); await wait(500);
    check('after a crash it starts again by itself', (await until(answers, 20000)) && listener() !== old);
    const words = say([[2.2, 'one two three'], [9.2, 'four five six'], [22, 'seven eight nine']]);
    const segs = [[2, 4], [9, 11], [21.5, 24]].map(([start, end], i) => ({ id: `s${i}`, start, end }));
    const { browser, page, errs, openProject } = await open([project('one', V, words, [clip('a', 2, 24, { segs, zooms: [{ start: 9, end: 10, scale: 1.3 }] }), clip('b', 26, 32)])]);
    await openProject('Project one', V); await wait(9000); // time to get everything ready
    const gone = new Promise((r) => app.once('exit', r)); app.kill('SIGTERM'); await gone; await wait(500);
    check('the black window is really closed', !(await answers()));
    await step('captions', async () => {
        const seen = []; const text = () => page.locator('main').innerText();
        await page.click('button:has-text("Redo captions")'); const t0 = Date.now(); await page.click('button:has-text("Just the clips (fast)")');
        const past = await until(async () => { const t = await text(); const m = t.match(/(Extracting audio of the clips[^\n]*|Making \w+ captions[^\n]*|Downloading the[^\n]*|Redoing captions failed[^\n]*)/); if (m && seen.at(-1) !== m[1]) seen.push(m[1]); return m && !/Extracting/.test(m[1]); }, 30000);
        check('the sound of the clips is read without the black window', past && !/engine|missing/i.test(seen.at(-1)), `${Date.now() - t0} ms: ${seen.join(' > ')}`.slice(0, 300));
    });
    await step('styles', async () => {
        const f = await page.evaluate(() => { const l = [...document.fonts]; return { all: l.length, ok: l.filter((x) => x.status === 'loaded').length }; });
        check('every caption style has its own font', f.all > 5 && f.ok === f.all, JSON.stringify(f));
    });
    await step('export', async () => {
        const got = page.waitForEvent('download', { timeout: 60000 }); got.catch(() => {}); await page.locator('[data-export-one]').first().click();
        const d = await got; const out = `${S}/gone.mp4`; await d.saveAs(out);
        const len = +execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out]).toString();
        const black = (spawnSync('ffmpeg', ['-hide_banner', '-i', out, '-vf', 'blackdetect=d=0.03:pix_th=0.1', '-an', '-f', 'null', '-']).stderr.toString().match(/black_start/g) ?? []).length;
        check('a clip exports without it too, with no black at the cuts', len > 5 && black === 0, `${len} s, black: ${black}`);
    });
    check('no errors on the page', errs.length === 0, errs.slice(0, 2).join(' | '));
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    await browser.close(); app.kill(); done(); process.exit(0);
})();
