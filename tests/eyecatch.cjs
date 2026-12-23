// The picture scan on a real video: finds an explosion, sudden action and a jump on camera; ignores a white page,
// a normal cut and ordinary driving. Then the whole app makes a clip of the explosion though nobody laughs.
const { chromium } = require('playwright'); const { execSync } = require('child_process'); const fs = require('fs');
const S = process.argv[2], U = `http://localhost:${process.argv[3] || 4321}`; let bad = 0, n = 0;
const check = (name, ok, i = '') => { n++; if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${i !== '' ? `  (${i})` : ''}`); };
const V = S + '/eye.mp4', src = S + '/ui/demo.mp4';
// demo.mp4: driving through a city with a facecam top right (x .74-.99, y .04-.35 of the picture)
const filters = [
    '[0:v]scale=640:360,setsar=1,split=3[b][s][f]',
    // 88-92 s: the picture is thrown around (a crash)
    "[s]crop=480:270:x='80+80*sin(n*2.1)':y='45+45*cos(n*2.9)',scale=640:360[sh]",
    "[b][sh]overlay=enable='between(t,88,92)'[v1]",
    // 105-107 s: only the facecam moves
    "[f]crop=160:112:474:14,scroll=vertical=0.11:horizontal=0.07[cam]",
    "[v1][cam]overlay=474:14:enable='between(t,105,107)'[v2]",
    // 30-31.4 s: an explosion; 58-70 s: a white web page; 78 s: an ordinary cut to a darker place
    "[v2]drawbox=x=120:y=100:w=300:h=200:color=0xFFA030:t=fill:enable='between(t,30,31.4)',drawbox=x=190:y=140:w=160:h=110:color=0xFFF6E0:t=fill:enable='between(t,30,31.4)',drawbox=x=0:y=0:w=440:h=360:color=white:t=fill:enable='between(t,58,70)',eq=brightness=-0.18:enable='between(t,78,86)'[out]"
].join(';');
execSync(`ffmpeg -loglevel error -y -i "${src}" -filter_complex "${filters}" -map "[out]" -map 0:a? -c:v libx264 -preset veryfast -crf 26 -g 60 -c:a aac -shortest "${V}"`);
(async () => {
    const b = await chromium.launch(); const c = await b.newContext({ viewport: { width: 1366, height: 768 } }); const page = await c.newPage(); page.setDefaultTimeout(30000); const errs = []; page.on('pageerror', (e) => errs.push(e.message));
    const words = []; const line = 'now we are driving down this road and it is a nice day today'.split(' '); for (let i = 0, t = 1; t < 118; i++, t += 0.45) words.push({ text: line[i % line.length] + (i % line.length === line.length - 1 ? '.' : ''), start: t, end: t + 0.38 });
    let sent = null;
    await c.route('**/api/transcribe', (r) => r.fulfill({ json: { language: 'english', words, segments: Array.from({ length: Math.ceil(words.length / line.length) }, (_, i) => words.slice(i * line.length, (i + 1) * line.length)).map((s) => ({ start: s[0].start, end: s.at(-1).end, text: s.map((w) => w.text).join(' ') })) } }));
    await page.goto(U + '/studio'); await page.waitForSelector('[data-pill="more"]'); await page.waitForTimeout(1200);
    await page.setInputFiles('main input[type=file][multiple]', V); await page.waitForSelector('text=click to change');
    const r = await page.evaluate(async () => { const m = await import('/src/lib/eyecatch.ts'); const f = await import('/src/lib/faces.ts'); const file = document.querySelector('main input[type=file][multiple]').files[0]; const url = URL.createObjectURL(file); const v = await f.openVideo(url); const t0 = performance.now(); const out = await m.scanPicture(v, v.duration, { x: 0.74, y: 0.04, w: 0.25, h: 0.31 }, () => {}); return { ...out, ms: performance.now() - t0, d: v.duration }; }).catch((e) => ({ visual: [], screens: [], err: e.message }));
    // harder decoys, as measurements: 20 minutes each of videos where nothing special happens
    const decoy = await page.evaluate(async () => {
        const m = await import('/src/lib/eyecatch.ts'); let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
        const run = (f) => m.visualMoments(Array.from({ length: 1200 }, (_, i) => ({ t: i + 0.5, change: 0, flash: 0, face: 0.01 + rnd() * 0.02, ...f(i) }))).length / 20;
        return { 'fast game': run(() => ({ change: 0.05 + rnd() * 0.09, flash: rnd() * 0.02 })), 'quick cutting': run((i) => ({ change: i % 3 === 0 ? 0.2 + rnd() * 0.15 : 0.02 + rnd() * 0.02 })), 'constant gunfire': run(() => ({ change: 0.05 + rnd() * 0.05, flash: rnd() < 0.4 ? rnd() * 0.12 : 0 })), 'scene cuts': run(() => ({ change: rnd() < 0.05 ? 0.4 : 0.02 + rnd() * 0.02 })) };
    });
    for (const [k, v] of Object.entries(decoy)) check(`${k}: almost nothing marked`, v <= 0.25, `${v.toFixed(2)} a minute`);
    const near = (kind, a, z) => r.visual.some((m) => m.kind === kind && m.t >= a && m.t <= z); const list = r.err ?? r.visual.map((m) => `${m.kind}@${m.t}:${m.strength}`).join(' ');
    check('sees the explosion', near('flash', 29.5, 32), list); check('sees the crash', near('action', 87, 92.6)); check('sees the jump on camera', near('face', 104.5, 108)); check('a cut is not a reaction on camera', !r.visual.some((m) => m.kind === 'face' && (m.t < 104 || m.t > 108)));
    check('white page and cut are not a flash', !r.visual.some((m) => m.kind === 'flash' && (m.t < 29 || m.t > 33)));
    check('nothing made up while just driving', !r.visual.some((m) => m.t < 28 || (m.t > 34 && m.t < 56) || (m.t > 94 && m.t < 104)), list); check('no WASTED screen made up', r.screens.length === 0);
    console.log(`      scan: ${Math.round(r.ms)} ms for ${Math.round(r.d)} s of video`);
    // the whole app, laugh detector, nobody laughs
    await page.click('[data-pill="more"]'); check('on by itself', await page.locator('input[data-eye-scan]').isChecked()); await page.click('summary:has-text("Caption settings")'); await page.click('text=OpenAI (paid, faster)'); await page.click('[data-pill="pick"]'); await page.click('button:has-text("Laugh detector")');
    await page.click('[data-upload-bar] button');
    const get = () => page.evaluate(() => new Promise((res) => { const o = indexedDB.open('clipsmith', 1); o.onsuccess = () => { const a = o.result.transaction('projects').objectStore('projects').getAll(); a.onsuccess = () => res(a.result[0]); }; }));
    let p; for (let i = 0; i < 160; i++) { p = await get(); if (p?.clips?.length || p?.status === 'error') break; await page.waitForTimeout(500); }
    const boom = (p?.clips ?? []).find((x) => x.start < 30 && x.end > 31); check('makes a clip of the explosion', !!boom, (p?.clips ?? []).map((x) => `${x.start.toFixed(0)}-${x.end.toFixed(0)} ${x.score} ${x.reason}`).join(' | ')); check('and says why', /explosion or bright flash/i.test(boom?.reason ?? ''));
    check('no page errors', !errs.length, errs.join('|').slice(0, 200)); console.log(`\n${n - bad}/${n} checks passed`); await b.close(); process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('CRASH', e.message.slice(0, 300)); process.exit(1); });
