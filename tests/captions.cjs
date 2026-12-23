// Captions must not go blank while someone talks. Runs the real caption worker with a pretend speech
// model, so it is quick and always the same.  node captions.cjs <assets folder>
// (captions-real.cjs checks the real speech model; it needs the internet and takes minutes.)
const { chromium } = require('playwright');
let failed = 0;
const check = (name, ok, more = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${more ? ` (${more})` : ''}`); if (!ok) failed++; };
// The pretend library. Sound louder than 0.3 counts as talking. The first listen answers what the case
// says; later (closer) listens "hear" one word every 0.4 s, or what the case says.
const FAKE = `
export const env = {};
export class Tensor { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } }
export const AutoModel = { from_pretrained: async () => async ({ input }) => { let s = 0; for (const v of input.data) s += Math.abs(v); return { output: { data: [s / input.data.length > 0.15 ? 0.95 : 0.02] }, stateN: {} }; } };
export async function pipeline() {
    const c = JSON.parse(self.CASE); let n = 0; const LABEL = 7;
    const asr = async (audio, opts) => {
        const len = audio.length / 16000; const first = n++ === 0; const close = !!opts.logits_processor;
        let banned = true;
        if (close && c.broken) throw new Error('pretend failure');
        if (close) for (let i = 0; i < 4; i++) { const data = new Float32Array(50).fill(0); if (!c.unsure && !(c.unsureAt || []).includes(n)) data[3] = 12; opts.logits_processor[0]([[0n]], [{ data }]); banned = banned && data[LABEL] === -Infinity; }
        const frames = []; asr.model._extract_token_timestamps(null, null, Math.floor(audio.length / 160));
        self.postMessage({ type: 'heard', len, first, close, banned, columns: asr.model.columns });
        let chunks = [];
        if (first) chunks = c.first;
        else if (c.close) chunks = c.close;
        else for (let t = 0.3; t < ((c.halfAt || []).includes(n) ? len / 2 : len - 0.4); t += 0.4) chunks.push([' close' + n + Math.round(t * 10), t, t + 0.35]);
        return { text: chunks.map((x) => x[0]).join(''), chunks: chunks.map(([text, a, b]) => ({ text, timestamp: [a, b] })) };
    };
    asr.model = { generation_config: { suppress_tokens: [LABEL] }, _extract_token_timestamps(o, h, f) { this.columns = f; } };
    return asr;
}`;
const talk = (a, b, step = 0.4, name = 'word') => { const out = []; for (let t = a, i = 0; t < b - 0.2; t += step, i++) out.push([` ${name}${i}`, +t.toFixed(2), +(t + step * 0.9).toFixed(2)]); return out; };
(async () => {
    const browser = await chromium.launch();
    const context = await browser.newContext();
    await context.route(/huggingface_transformers\.js/, (r) => r.fulfill({ contentType: 'text/javascript', body: FAKE }));
    const page = await context.newPage();
    await page.goto('http://localhost:4321/studio');
    /** voice = where someone talks; returns the words and what was listened to */
    const run = (seconds, voice, c) => page.evaluate(async ([seconds, voice, c]) => {
        const audio = new Float32Array(seconds * 16000);
        for (let i = 0; i < audio.length; i++) { const t = i / 16000; audio[i] = Math.sin(i * 0.9) * (voice.some(([a, b]) => t >= a && t < b) ? 0.6 : 0.02); }
        const url = new URL('/src/lib/whisper.worker.ts', location.href).href;
        const boot = URL.createObjectURL(new Blob([`self.CASE = ${JSON.stringify(JSON.stringify(c))}; const early = []; self.onmessage = (e) => early.push(e); await import(${JSON.stringify(url)}); for (const e of early) self.onmessage(e);`], { type: 'text/javascript' }));
        const w = new Worker(boot, { type: 'module' });
        const heard = [];
        return await new Promise((ok) => {
            w.onerror = (e) => ok({ error: e.message });
            w.onmessage = (e) => { const m = e.data; if (m.type === 'heard') heard.push(m); if (m.type === 'error') ok({ error: m.message }); if (m.type === 'result') { w.terminate(); ok({ heard, words: m.chunks.map((x) => ({ text: x.text.trim(), start: x.timestamp[0], end: x.timestamp[1] })) }); } };
            w.postMessage({ id: 1, audio, model: 'pretend.en', language: 'english', precise: false });
        });
    }, [seconds, voice, c]);
    /** longest time without a new word while someone talks */
    const blank = (r, voice) => { let worst = 0; for (const [a, b] of voice) { let last = a; for (const w of [...r.words.filter((x) => x.end > a && x.start < b), { start: b, end: b }]) { worst = Math.max(worst, w.start - last); last = Math.max(last, w.end); } } return +worst.toFixed(1); };

    let r = await run(28, [[0, 28]], { first: [...talk(0, 5), ...talk(20, 28, 0.4, 'late')] });
    if (r.error) { console.log('CRASH', r.error); process.exit(1); }
    check('a skipped stretch gets captions', blank(r, [[0, 28]]) < 1, `longest blank ${blank(r, [[0, 28]])} s`);
    check('words that were already right stay', talk(0, 5).every(([t]) => r.words.some((w) => w.text === t.trim())));
    check('words stay in order', r.words.every((w, i) => !i || w.start >= r.words[i - 1].start));

    r = await run(20, [[0, 6], [7.2, 9.2], [10, 20]], { first: [...talk(0, 6), ...talk(10, 20, 0.4, 'late')] });
    check('a skipped 2-second line gets captions', r.words.some((w) => w.start > 7 && w.start < 9.3 && /close/.test(w.text)));

    r = await run(20, [[0, 6], [7.2, 8.2], [10, 20]], { first: [...talk(0, 6), ...talk(10, 20, 0.4, 'late')], close: [[' No!', 0.4, 0.8]] });
    check('a short reply is kept', r.words.some((w) => w.text === 'No!'));

    r = await run(20, [[0, 20]], { first: [...talk(0, 6), [' stretched', 6, 14], ...talk(14, 20, 0.4, 'late')] });
    check('a word stretched over other talking does not hide it', blank(r, [[0, 20]]) < 1 && r.words.filter((w) => /close/.test(w.text)).length > 8);

    const sentence = "I'll be with you if you can't believe it's a very long life".split(' ');
    const stuck = []; for (let k = 0, t = 10; k < 6; k++) for (const w of sentence) { stuck.push([' ' + w, t, t + 0.18]); t += 0.21; }
    r = await run(28, [[0, 28]], { first: [...talk(0, 10), ...stuck] });
    check('a sentence repeated over and over is replaced by what was said', !r.words.some((w) => w.text === 'believe') && blank(r, [[0, 28]]) < 1);

    r = await run(20, [[0, 20]], { first: [...talk(0, 10), ...[0, 1, 2, 3, 4].map((i) => [' no', 10 + i * 0.5, 10.4 + i * 0.5]), ...talk(12.5, 20, 0.4, 'late')] });
    check('a real chant is kept', r.words.filter((w) => w.text === 'no').length === 5);

    r = await run(20, [[0, 20]], { first: [...talk(0, 6), ...talk(12, 20, 0.4, 'late')], unsure: true });
    check('guesses are not written', !r.words.some((w) => /close/.test(w.text)));

    // listen 2 is the older whole-gap listen, 3 the first closer one
    r = await run(20, [[0, 20]], { first: [...talk(0, 6), ...talk(12, 20, 0.4, 'late')], unsureAt: [2, 3] });
    check('an unsure listen is tried again', blank(r, [[0, 20]]) < 1, `longest blank ${blank(r, [[0, 20]])} s`);

    r = await run(20, [[0, 6], [8, 14], [16, 20]], { first: [...talk(0, 6), ...talk(16, 20, 0.4, 'late')], halfAt: [2, 3] });
    check('the rest of a half-filled stretch is listened to as well', blank(r, [[8, 14]]) < 1, `longest blank ${blank(r, [[8, 14]])} s`);

    r = await run(20, [[0, 20]], { first: [...talk(0, 6), ...talk(12, 20, 0.4, 'late')], broken: true });
    check('a failed extra listen keeps the captions already there', !r.error && r.words.length === talk(0, 6).length + talk(12, 20).length, r.error || '');

    r = await run(20, [[0, 6]], { first: talk(0, 6), close: [[' Thank', 0.3, 0.6], [' you.', 0.6, 0.9]] });
    check('nothing is written where nobody talks', r.words.every((w) => w.start < 6.2));

    const closer = r.heard.filter((h) => !h.first);
    check('sound labels are blocked in closer listens', closer.length > 0 && closer.every((h) => h.close && h.banned));
    check('word times are read from the right part of the table', r.heard.every((h) => h.columns <= h.len * 50 + 1), r.heard.map((h) => `${h.len.toFixed(1)} s: ${h.columns}`).join(', '));
    r = await run(20, [[0, 20]], { first: talk(0, 20) });
    check('no extra listening when nothing is missing', r.heard.length === 1, `${r.heard.length} listen(s)`);
    await browser.close();
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('CRASH', e.message.slice(0, 300)); process.exit(1); });
