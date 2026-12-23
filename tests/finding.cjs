// How good is the clip finder? Made-up streams with planted great moments and decoys.
//   node finding.cjs                    checks the finder in ../src against its pass marks
//   node finding.cjs a.cjs b.cjs         compares bundled versions of it
const MODES = ['funny', 'gaming', 'viral'];
function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const CALM = ['so today we are driving over to the other side of the map.', 'i need to buy some food before the next mission starts.', 'and then we turn left at the lights near the shop.', 'chat says the new update comes out next week.', 'because the car is still in the garage from yesterday.', 'this road is pretty long but the view is nice.', 'and i was thinking about the plan for later.', 'let me check the map one more time here.', 'but first we have to pick up the package.', 'he lives in the house next to the beach.'];
const HOOKS = ['watch this i am about to jump over the whole bridge.', 'wait what happens if i press this button?', 'look at this guy he has no idea.', "you won't believe what this guy just told me.", 'do you know why nobody ever comes back from there?'];
const PEAK = ['oh my god no way!', 'what the hell was that!', 'no no no no!', 'are you kidding me!'];
const PUNCH = ['and that is how my grandma got banned from the casino.', 'he looked at me and said that is not even my horse.', 'turns out i was talking to the wall the whole time.'];
function stream(seed, len = 1200) {
    const r = rng(seed), pick = (a) => a[Math.floor(r() * a.length)];
    const words = [], db = Array.from({ length: len * 4 }, () => -52 + r() * 5), truth = [], visual = [];
    const set = (a, b, level, wob = 4) => { for (let i = Math.floor(a * 4); i < b * 4 && i < db.length; i++) db[i] = level + (r() - 0.5) * wob; };
    const say = (t, text, level, pace = 0.32) => { const s = t; for (const w of text.split(' ')) { words.push({ text: w, start: t, end: t + pace * 0.85 }); t += pace; } set(s, t, level, 6); return t; };
    const plan = []; // when something happens
    const kinds = ['scream', 'boom', 'laugh', 'scream', 'boom', 'laugh', 'chuckle', 'chuckle', 'chuckle', 'chuckle', 'loudtalk', 'loudtalk', 'loudtalk', 'falseflash', 'falseflash'];
    kinds.sort(() => r() - 0.5).forEach((k, i) => plan.push({ k, at: 40 + (i * (len - 100)) / kinds.length + r() * 25 }));
    let t = 2;
    while (t < len - 20) {
        if (plan.length && t >= plan[0].at) {
            const { k } = plan.shift(); const from = t;
            if (k === 'chuckle') { t = say(t, pick(CALM), -26); set(t, t + 1, -21); t += 1.6; continue; }
            if (k === 'loudtalk') { for (let i = 0; i < 4; i++) t = say(t, pick(CALM), -17, 0.26) + 0.2; continue; }
            if (k === 'falseflash') { visual.push({ t: t + 1, kind: 'flash', strength: 0.35 + r() * 0.2 }); t = say(t, pick(CALM), -26); continue; }
            // a great moment: an opening line worth starting on, some setup, then the peak
            const hook = t; t = say(t, pick(HOOKS), -25) + 0.3;
            for (let i = 0; i < 2 + Math.floor(r() * 2); i++) t = say(t, pick(CALM), -26) + 0.3;
            let peak;
            if (k === 'laugh') { t = say(t, pick(PUNCH), -24); peak = t; set(t + 0.2, t + 3.4, -13); t += 3.8; }
            else if (k === 'scream') { t += 1; peak = t; t = say(t, pick(PEAK), -9, 0.28); t = say(t, pick(PEAK), -11, 0.28); t += 0.5; }
            else { peak = t; visual.push({ t: t + 0.4, kind: r() < 0.7 ? 'flash' : 'action', strength: 0.6 + r() * 0.4 }); t += 0.8; t = say(t, pick(['oh well that car is gone.', 'okay that was a big one.', 'that was my car.']), -22); }
            truth.push({ kind: k, hook, peak, end: t, from });
            continue;
        }
        t = say(t, pick(CALM), -27 + r() * 3) + (r() < 0.12 ? 3 + r() * 6 : 0.3 + r());
    }
    return { words, db, truth, visual, len };
}
module.exports = { stream };
if (require.main === module) {
    const N = 60, FIRST = +(process.env.SEED ?? 1001), out = {};
    const given = process.argv.slice(2).filter((f) => f.endsWith('.cjs'));
    if (!given.length) {
        const path = require('path'), root = path.join(__dirname, '..'), dir = require('fs').mkdtempSync(path.join(require('os').tmpdir(), 'finder-'));
        const contents = ["export { pickByLaughs } from './src/lib/freepick';", "export { projectEvents } from './src/lib/audio';", "export { segmentsFromWords } from './src/lib/localAsr';"].join('\n');
        require(require.resolve('esbuild', { paths: [root, path.join(root, 'node_modules/vite')] })).buildSync({ stdin: { contents, resolveDir: root, loader: 'ts' }, bundle: true, format: 'cjs', platform: 'node', external: ['@huggingface/transformers', '@ffmpeg/*'], define: { 'import.meta.url': '""' }, outfile: path.join(dir, 'now.cjs'), logLevel: 'error' });
        given.push(path.join(dir, 'now.cjs'));
    }
    for (const file of given) {
        const m = require(require('path').resolve(file)); const s = { found: 0, total: 0, clips: 0, good: 0, whole: 0, opens: 0, dangling: 0, top: 0, by: {}, ms: 0 };
        for (let seed = FIRST; seed < FIRST + N; seed++) for (const mode of MODES) {
            const v = stream(seed); const t = { language: 'english', words: v.words, segments: m.segmentsFromWords(v.words), energy: { step: 0.25, db: v.db } };
            const a = Date.now(); const clips = m.pickByLaughs(t, m.projectEvents({ transcript: t, visual: v.visual }), { minSeconds: 10, maxSeconds: 45, maxClips: 6, mode, modes: [mode] }, v.len); s.ms += Date.now() - a;
            const has = (c, x) => c.start <= x.peak && c.end >= x.peak + 1;
            for (const x of v.truth) { s.total++; s.by[x.kind] ??= [0, 0]; s.by[x.kind][1]++; if (clips.some((c) => has(c, x))) { s.found++; s.by[x.kind][0]++; } }
            for (const c of clips) { s.clips++; const x = v.truth.find((y) => has(c, y)); if (x) { s.good++; if (Math.abs(c.start - x.hook) < 0.6) s.opens++; if (c.end >= x.end - 0.6) s.whole++; } const w = v.words.find((q) => q.start >= c.start - 0.05); if (/^(and|but|because)$/.test(w.text)) s.dangling++; }
            if (clips[0] && v.truth.some((x) => has(clips[0], x))) s.top++;
        }
        const pc = (a, b) => `${Math.round((100 * a) / b)}%`;
        out[file] = { found: s.found / s.total, good: s.good / s.clips, opens: s.opens / s.good, boom: s.by.boom[0] / s.by.boom[1], loud: (s.by.scream[0] + s.by.laugh[0]) / (s.by.scream[1] + s.by.laugh[1]) };
        console.log(`${require('path').basename(file)}: great moments found ${pc(s.found, s.total)} (${Object.entries(s.by).map(([k, [a, b]]) => `${k} ${pc(a, b)}`).join(', ')}) | clips that are great moments ${pc(s.good, s.clips)} | #1 clip is one ${pc(s.top, N * MODES.length)} | start on the strong line ${pc(s.opens, s.good)} | start on "and/but/because" ${pc(s.dangling, s.clips)} | keep the ending ${pc(s.whole, s.good)} | ${Math.round(s.ms / N / MODES.length)} ms per video`);
    }
    if (process.argv.slice(2).every((f) => !f.endsWith('.cjs'))) {
        const r = Object.values(out)[0]; let bad = 0;
        const check = (n, v, min) => { if (v < min) bad++; console.log(`${v >= min ? 'PASS' : 'FAIL'}  ${n}  (${Math.round(v * 100)}%, needs ${min * 100}%)`); };
        check('finds the great moments', r.found, 0.88); check('finds explosions nobody shouts about', r.boom, 0.7); check('still finds screams and laughs', r.loud, 0.95); check('the clips it makes are great moments', r.good, 0.88); check('clips start on the strong line', r.opens, 0.6);
        process.exit(bad ? 1 : 0);
    }
}
