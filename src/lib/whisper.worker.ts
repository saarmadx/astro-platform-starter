// Runs the Whisper speech-recognition model inside the browser (free, on your own PC).
// The model downloads once from Hugging Face and is then cached by the browser.
import { pipeline, env } from '@huggingface/transformers';
import { cutLoops } from './loops';
import { uncovered, voiceMask, voiceTrack, VOICE_STEP } from './voice';

env.allowLocalModels = false;

type Chunk = { text: string; timestamp: [number, number | null] };
type AsrFn = (audio: Float32Array, opts: Record<string, unknown>) => Promise<{ text: string; chunks?: Chunk[] }>;

type Timer = (outputs: unknown, heads: unknown, frames?: number | null, precision?: number) => unknown;
type WhisperParts = AsrFn & { model?: { _extract_token_timestamps?: Timer; generation_config?: { suppress_tokens?: number[] | null } } };

let asr: AsrFn | null = null;
/** The model's own list of things that are not speech (brackets, music notes…). */
let labels: number[] = [];

/**
 * The speech library (3.8.1) reads word times from a table with 50 columns per second, but cuts that
 * table to the sound's length at 100 per second. Words in a short piece could then be timed after the
 * sound had ended, up to twice too late, and were lost. This hands it the right length.
 */
function fixWordTimes(fn: WhisperParts) {
    const model = fn.model;
    const original = model?._extract_token_timestamps;
    if (!model || typeof original !== 'function') return;
    model._extract_token_timestamps = function (outputs, heads, frames, precision) {
        return original.call(this, outputs, heads, frames ? Math.ceil(frames / 2) : frames, precision);
    };
}

/** Watches one listen: how sure the model is of its words, and (if asked) keeps it from writing sound labels. */
function listener(noLabels: boolean) {
    let sum = 0;
    let n = 0;
    const watch = (_ids: unknown, logits: { data: Float32Array }[]) => {
        const d = logits[0].data;
        if (noLabels) for (const t of labels) d[t] = -Infinity;
        let top = -Infinity;
        for (let i = 0; i < d.length; i++) if (d[i] > top) top = d[i];
        let z = 0;
        for (let i = 0; i < d.length; i++) z += Math.exp(d[i] - top);
        sum -= Math.log(z);
        n++;
        return logits;
    };
    return { watch, sure: () => (n ? sum / n : -Infinity) };
}
/** Below this the words are a guess (the limit Whisper itself uses). */
const SURE = -1;

let loadedModel = '';

const post = (msg: unknown) => (self as unknown as Worker).postMessage(msg);

async function load(model: string, precise: boolean) {
    if (asr && loadedModel === model) return;
    const progress_callback = (p: { status: string; file?: string; progress?: number; loaded?: number; total?: number }) => {
        if (p.status === 'progress') post({ type: 'download', file: p.file, loaded: p.loaded ?? 0, total: p.total ?? 0 });
    };
    let useGpu = false;
    let f16 = false;
    try {
        const nav = navigator as Navigator & { gpu?: { requestAdapter: () => Promise<{ features: Set<string> } | null> } };
        const adapter = nav.gpu ? await nav.gpu.requestAdapter() : null;
        useGpu = !!adapter;
        f16 = !!adapter?.features.has('shader-f16');
    } catch {
        useGpu = false;
    }
    const large = model.includes('large');
    // the large "best" model needs a graphics card with half-precision support; without one it runs
    // on the processor (slower, but the same words)
    if (large && !f16) useGpu = false;
    try {
        // graphics card: full-precision encoder; full-precision decoder too in the accurate modes
        // (the very large "best" model keeps a compressed decoder so it fits in memory)
        type Dt = 'fp16' | 'fp32' | 'q4';
        const gpuDtype: Record<string, Dt> = large ? { encoder_model: 'fp16', decoder_model_merged: 'q4' } : { encoder_model: 'fp32', decoder_model_merged: precise ? 'fp32' : 'q4' };
        asr = (await pipeline('automatic-speech-recognition', model, useGpu
            ? { device: 'webgpu', dtype: gpuDtype, progress_callback }
            : { device: 'wasm', dtype: 'q8', progress_callback })) as unknown as AsrFn;
    } catch (err) {
        if (!useGpu || large) throw err;
        // graphics card route failed: fall back to the processor
        asr = (await pipeline('automatic-speech-recognition', model, { device: 'wasm', dtype: 'q8', progress_callback })) as unknown as AsrFn;
        useGpu = false;
    }
    fixWordTimes(asr as WhisperParts);
    labels = (asr as WhisperParts).model?.generation_config?.suppress_tokens ?? [];
    loadedModel = model;
    post({ type: 'ready', gpu: useGpu });
}

const SR = 16000;

/**
 * Cuts the audio into pieces of at most 30 seconds (Whisper's window), each cut placed at the
 * quietest moment between 18 and 29.5 seconds so no word is split. Each piece is then timed on
 * its own: letting the library stitch 30-second windows together shifts word times by seconds.
 */
export function windows(audio: Float32Array, maxS = 29.5, minS = 18): [number, number][] {
    const frame = 320; // 20 ms
    const n = Math.floor(audio.length / frame);
    const energy = new Float32Array(n);
    for (let f = 0; f < n; f++) {
        let s = 0;
        for (let i = f * frame; i < (f + 1) * frame; i++) s += audio[i] * audio[i];
        energy[f] = s / frame;
    }
    // loudness over 300 ms around each frame, so a cut lands in a real pause, not between syllables
    const smooth = new Float32Array(n);
    for (let f = 0; f < n; f++) {
        let s = 0;
        let c = 0;
        for (let k = Math.max(0, f - 7); k <= Math.min(n - 1, f + 7); k++) {
            s += energy[k];
            c++;
        }
        smooth[f] = s / c;
    }
    const out: [number, number][] = [];
    let pos = 0;
    while (pos < audio.length) {
        if (audio.length - pos <= maxS * SR) {
            out.push([pos, audio.length]);
            break;
        }
        const a = Math.floor((pos + minS * SR) / frame);
        const b = Math.floor((pos + maxS * SR) / frame);
        let cut = b;
        for (let f = a; f <= b; f++) if (smooth[f] < smooth[cut]) cut = f;
        const at = cut * frame;
        out.push([pos, at]);
        pos = at;
    }
    return out;
}

/**
 * Whisper often starts a word that follows a pause too early, inside the silence. This moves such
 * starts to where the voice actually begins, and trims ends that run on into silence.
 * Loudness is compared with this piece's own background level, so it also works over game sound.
 */
export function snapToSpeech(words: Chunk[], piece: Float32Array): Chunk[] {
    const frame = 320; // 20 ms
    const n = Math.floor(piece.length / frame);
    if (n < 10) return words;
    const db = new Float32Array(n);
    for (let f = 0; f < n; f++) {
        let s = 0;
        for (let i = f * frame; i < (f + 1) * frame; i++) s += piece[i] * piece[i];
        db[f] = 10 * Math.log10(s / frame + 1e-12);
    }
    const sorted = Array.from(db).sort((x, y) => x - y);
    const floor = sorted[Math.floor(n * 0.15)];
    const loud = sorted[Math.floor(n * 0.9)];
    if (loud - floor < 8) return words; // can't tell voice from background here: leave the times alone
    const thr = floor + Math.max(6, (loud - floor) * 0.35);
    // voice = loud for at least 60 ms (ignores clicks)
    const active = new Uint8Array(n);
    for (let f = 0; f + 2 < n; f++) if (db[f] > thr && db[f + 1] > thr && db[f + 2] > thr) active[f] = active[f + 1] = active[f + 2] = 1;
    const at = (t: number) => Math.max(0, Math.min(n - 1, Math.round(t / 0.02)));
    const out = words.map((w) => ({ ...w, timestamp: [...w.timestamp] as [number, number | null] }));
    for (let i = 0; i < out.length; i++) {
        const w = out[i];
        const s0 = w.timestamp[0];
        const e0 = w.timestamp[1] ?? s0 + 0.3;
        const next = out[i + 1]?.timestamp[0];
        let f = at(s0);
        const moveTo = (frame: number) => {
            const ns = frame * 0.02;
            w.timestamp[0] = ns;
            w.timestamp[1] = Math.max(ns + 0.08, e0);
        };
        // no word lasts seconds. Whisper gives the first word of a piece a start of 0 (and stretches
        // others back over music or game noise) while its end is right: the word starts where the
        // voice last begins before that end.
        if (e0 - s0 > 1.5) {
            const fe = Math.min(n - 1, at(Math.min(e0, next ?? e0)));
            let last = -1;
            let run = 13; // the start of the stretch counts as a pause
            for (let k = f; k <= fe; k++) {
                if (!active[k]) run++;
                else {
                    if (run >= 13) last = k;
                    run = 0;
                }
            }
            if (last >= 0) {
                moveTo(last);
                continue;
            }
        }
        if (!(active[f] || active[Math.max(0, f - 2)] || active[Math.min(n - 1, f + 2)])) {
            // starts in silence: move to where the voice begins. The first word after a long gap can
            // be placed far too early, so it may move up to the next word; others at most 1.6 s.
            const reach = next === undefined ? s0 + 1.6 : next - s0 > 2 ? next : Math.min(s0 + 1.6, next + 0.4);
            const limit = Math.min(n - 1, at(reach));
            while (f < limit && !active[f]) f++;
            if (active[f]) moveTo(f);
            continue;
        }
        // starts a little late: the voice began up to 0.4 s earlier, right after a pause that comes
        // after the previous word, so that is where this word starts
        {
            // Whisper also stretches the previous word's end into the pause, so only its start counts
            const prevStart = i > 0 ? out[i - 1].timestamp[0] : -1;
            let onset = -1;
            let pauseStart = 0;
            for (let k = f; k >= Math.max(1, f - 20); k--) {
                if (active[k] && !active[k - 1]) {
                    let run = 0;
                    for (let j = k - 1; j >= 0 && !active[j] && run < 13; j--) run++;
                    if (run >= 13 && (k - run) * 0.02 >= prevStart + 0.1) {
                        onset = k;
                        pauseStart = k - run;
                    }
                    break;
                }
            }
            if (onset >= 0 && onset < f) {
                moveTo(onset);
                // the previous word ends where its voice stops, not inside the pause
                if (i > 0) {
                    let pe = pauseStart;
                    while (pe > 0 && !active[pe - 1]) pe--;
                    out[i - 1].timestamp[1] = Math.max(out[i - 1].timestamp[0] + 0.05, Math.min(out[i - 1].timestamp[1] ?? pe * 0.02, pe * 0.02 + 0.05));
                }
                continue;
            }
        }
        // starts in speech but stretches across a pause with voice after it: the speech before the
        // pause is the end of the previous word, so this word really starts after the pause
        const fe = Math.min(n - 1, at(Math.max(e0, next ?? e0)));
        let run = 0;
        for (let k = f; k <= fe; k++) {
            if (!active[k]) {
                run++;
                continue;
            }
            if (run >= 13) {
                // a pause of 260 ms or more ended at frame k. Move only if there is enough voice after
                // it (before the next word) to be this word; otherwise that voice is the next word's.
                let before = 0;
                for (let j = f; j < k - run; j++) before += active[j];
                let after = 0;
                for (let j = k; j <= fe; j++) after += active[j];
                if (after * 0.02 >= 0.15 && after >= before * 0.6) {
                    moveTo(k);
                    if (i > 0 && out[i - 1].timestamp[1] != null) out[i - 1].timestamp[1] = Math.max(out[i - 1].timestamp[1]!, s0, (k - run) * 0.02);
                }
                break;
            }
            run = 0;
        }
    }
    // words must stay in order and not overlap the next one
    for (let i = 1; i < out.length; i++) {
        if (out[i].timestamp[0] < out[i - 1].timestamp[0]) out[i].timestamp[0] = out[i - 1].timestamp[0];
        const prevEnd = out[i - 1].timestamp[1];
        if (prevEnd != null && prevEnd > out[i].timestamp[0]) out[i - 1].timestamp[1] = Math.max(out[i - 1].timestamp[0] + 0.05, out[i].timestamp[0]);
    }
    return out;
}

function rmsDb(a: Float32Array) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * a[i];
    return 10 * Math.log10(s / Math.max(1, a.length) + 1e-12);
}

// what the model "hears" in music or noise when nobody talks
const STOCK = /^(thank you|thanks for watching|thank you for watching|please subscribe|subscribe|you|bye|bye bye|okay|oh|so|uh|um|hmm|wow|music|applause)[.!?,]*$/i;
/** Is a second listen's result real speech, not the model filling silence or music with stock words? */
function plausible(words: Chunk[]): boolean {
    if (words.length < 2) return false;
    const text = words.map((w) => w.text.trim()).join(' ');
    if (STOCK.test(text)) return false;
    // the same word over and over in a few seconds is the model looping
    const uniq = new Set(words.map((w) => w.text.trim().toLowerCase().replace(/[^a-z']/g, '')));
    return uniq.size >= Math.min(3, words.length);
}

// what the model writes over noise; never trusted as a short reply, even where the detector hears a voice
const FILLER = /^(thank you|thanks for watching|thank you for watching|please subscribe|subscribe|you|bye|bye bye|music|applause|the|a|i|and)[.!?,]*$/i;
/** A short reply ("No!", "What?") where the voice detector is sure that someone talks. */
function shortReply(words: Chunk[], seconds: number): boolean {
    const text = words.map((w) => w.text.trim()).join(' ');
    return words.length > 0 && !FILLER.test(text) && seconds <= 1 + words.length * 0.9;
}

const plain = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');
const timed = (c: Chunk) => ({ text: c.text, start: c.timestamp[0], end: c.timestamp[1] ?? c.timestamp[0] + 0.3, chunk: c });

self.onmessage = async (e: MessageEvent) => {
    const { id, audio, model, language, precise, debug, win, noRecover } = e.data as { id: number; audio: Float32Array; model: string; language: string; precise: boolean; debug?: boolean; win?: [number, number]; noRecover?: boolean };
    const recover = !noRecover;
    try {
        await load(model, precise);
        const englishOnly = model.endsWith('.en');
        const opts = englishOnly ? {} : { language, task: 'transcribe' };
        let level: 'word' | 'segment' = 'word';
        const chunks: Chunk[] = [];
        const parts = win ? windows(audio, win[0], win[1]) : windows(audio);
        const track = recover ? await voiceTrack(audio) : null;
        const mask = track && voiceMask(track);
        for (let k = 0; k < parts.length; k++) {
            const [a, b] = parts[k];
            const piece = audio.subarray(a, b);
            const off = a / SR;
            const len = (b - a) / SR;
            post({ type: 'progress', id, done: k, total: parts.length });
            if (rmsDb(piece) < -60) continue; // silence: nothing to hear (and Whisper would invent words)
            // one listen: words of this stretch, timed, sound labels dropped (times relative to `p`)
            const listen = async (p: Float32Array, closely = false): Promise<Chunk[]> => {
                const plen = p.length / SR;
                post({ type: 'progress', id, done: k, total: parts.length }); // still working (a slow PC can take minutes per listen)
                let out: { chunks?: Chunk[]; text?: string };
                if (level === 'word') {
                    try {
                        const ear = closely ? listener(true) : null;
                        out = await asr!(p, { ...opts, return_timestamps: 'word', ...(ear ? { logits_processor: [ear.watch] } : {}) });
                        if (ear && ear.sure() < SURE) out = { text: `(not sure) ${out.text}`, chunks: [] };
                    } catch (err) {
                        if (closely) return []; // an extra listen that fails changes nothing
                        console.warn('word timing unavailable:', err instanceof Error ? err.message : err);
                        // some models can't time single words: phrase timings instead (words spread across each phrase)
                        level = 'segment';
                        out = await asr!(p, { ...opts, return_timestamps: true });
                    }
                } else out = await asr!(p, { ...opts, return_timestamps: true });
                if (debug) post({ type: 'debug', id, window: [off, off + plen], db: rmsDb(p), text: out.text, chunks: out.chunks?.length ?? 0 });
                const heard = level === 'word' ? snapToSpeech(out.chunks ?? [], p) : out.chunks ?? [];
                return heard.filter((c) => {
                    // sound labels like [BLANK_AUDIO], [wind], (music) are not speech
                    if (/^\s*[\[(*♪]|[\])*♪]\s*$/.test(c.text)) return false;
                    const st = c.timestamp[0];
                    return st != null && isFinite(st) && st <= plen + 0.5; // nothing can start after the piece ends
                });
            };
            let found = (await listen(piece)).map((c) => ({ text: c.text, timestamp: [c.timestamp[0], c.timestamp[1] == null ? null : Math.min(c.timestamp[1], len)] as [number, number | null] }));
            // With loud game music the model often stops early or skips a sentence inside a 30 s piece.
            // Stretches of 2.5 s or more with no words get a second, closer listen of their own.
            if (level === 'word' && recover) {
                // stuck on one sentence, over and over: that isn't what was said, so hear that stretch again
                found = cutLoops(found.map(timed), true).map((w) => w.chunk);
                const gaps: [number, number][] = [];
                let prev = 0;
                for (const c of [...found, { text: '', timestamp: [len, len] as [number, number | null] }]) {
                    const st = c.timestamp[0];
                    if (st - prev >= 2.5) gaps.push([Math.max(0, prev - 0.2), Math.min(len, st + 0.2)]);
                    prev = Math.max(prev, c.timestamp[1] ?? st);
                }
                // A long gap is listened to in pieces of at most ~8 s (cut at quiet moments): given the whole
                // gap, the model skips to the speech at its end again. At most 6 second listens per piece,
                // the longest stretches first (keeps it quick in long quiet stretches).
                const pieces: [number, number][] = [];
                for (const [ga, gb] of gaps) {
                    if (gb - ga <= 9) pieces.push([ga, gb]);
                    else for (const [x, y] of windows(piece.subarray(Math.floor(ga * SR), Math.floor(gb * SR)), 8, 4)) pieces.push([ga + x / SR, ga + y / SR]);
                }
                pieces.sort((x, y) => y[1] - y[0] - (x[1] - x[0]));
                for (const [ga, gb] of pieces.slice(0, 6)) {
                    const sub = piece.subarray(Math.floor(ga * SR), Math.floor(gb * SR));
                    if (sub.length < SR * 1.5 || rmsDb(sub) < -50) continue;
                    const extra = await listen(sub, true);
                    if (!plausible(extra)) continue;
                    for (const c of extra) {
                        const st = c.timestamp[0] + ga;
                        // keep only what falls in the gap (the edges belong to the words around it)
                        if (st < ga + 0.15 && ga > 0) continue;
                        if (st > gb - 0.1 && gb < len) continue;
                        // a found word must end inside the gap, before the next real word
                        found.push({ text: c.text, timestamp: [st, c.timestamp[1] == null ? null : Math.min(len, gb, c.timestamp[1] + ga)] });
                    }
                }
                found.sort((x, y) => x.timestamp[0] - y.timestamp[0]);
            }
            // Someone talks but no words are there: listen closely to just that stretch. Repeats the model
            // got stuck on are cut first, because they'd hide the talking underneath.
            if (level === 'word' && mask) {
                found = cutLoops(found.map(timed)).map((w) => w.chunk);
                const tried: [number, number][] = [];
                for (let listens = 0; listens < 12; ) {
                    const hole = uncovered(mask, found.map((c) => ({ ...timed(c), start: c.timestamp[0] + off, end: (c.timestamp[1] ?? c.timestamp[0] + 0.3) + off })), off, off + len)
                        .map(([x, y]) => [x - off, y - off] as [number, number])
                        .find(([x, y]) => !tried.some(([p, q]) => Math.min(y, q) - Math.max(x, p) > (y - x) * 0.5 && y - x > (q - p) * 0.75)); // (what is left of a half-filled stretch is new)
                    if (!hole) break;
                    tried.push(hole);
                    const [ha, hb] = hole;
                    const cuts: [number, number][] = hb - ha <= 9 ? [[ha, hb]] : windows(piece.subarray(Math.floor(ha * SR), Math.floor(hb * SR)), 8, 4).map(([x, y]) => [ha + x / SR, ha + y / SR]);
                    for (const [x, y] of cuts) {
                        const talk = mask.subarray(Math.floor((x + off) / VOICE_STEP), Math.ceil((y + off) / VOICE_STEP)).reduce((n, v) => n + v, 0) * VOICE_STEP;
                        // Over loud game sound a slightly different cut can decide whether the model gets it,
                        // so an unsure listen is tried again with more, then less, sound around it.
                        let extra: Chunk[] = [];
                        let from = 0;
                        let to = len;
                        for (const margin of [0.25, 0.7, 0.05]) {
                            listens++;
                            from = Math.max(0, x - margin);
                            to = Math.min(len, y + margin);
                            const start = from;
                            const inside = (c: Chunk) => c.timestamp[0] + start >= x - 0.3 && c.timestamp[0] + start <= y;
                            extra = cutLoops((await listen(piece.slice(Math.floor(from * SR), Math.floor(to * SR)), true)).filter(inside).map(timed)).map((w) => w.chunk);
                            if (plausible(extra) || shortReply(extra, talk)) break;
                            extra = [];
                        }
                        if (!extra.length) continue;
                        const add = extra.map((c) => ({ text: c.text, timestamp: [c.timestamp[0] + from, Math.min(to, (c.timestamp[1] ?? c.timestamp[0] + 0.3) + from)] as [number, number | null] }));
                        // a word at the edge that was already found is not said twice
                        const near = (c: Chunk) => found.some((f) => plain(f.text) === plain(c.text) && Math.abs(f.timestamp[0] - c.timestamp[0]) < 0.7);
                        while (add.length && near(add[0])) add.shift();
                        while (add.length && near(add[add.length - 1])) add.pop();
                        found.push(...add);
                    }
                    found.sort((x, y) => x.timestamp[0] - y.timestamp[0]);
                    // a word stretched over the hole ends where the next one starts
                    for (let i = 1; i < found.length; i++) {
                        const p = found[i - 1].timestamp;
                        if (p[1] != null && p[1] > found[i].timestamp[0]) p[1] = Math.max(p[0] + 0.05, found[i].timestamp[0]);
                    }
                }
            }
            for (const c of found) chunks.push({ text: c.text, timestamp: [c.timestamp[0] + off, c.timestamp[1] == null ? null : c.timestamp[1] + off] });
        }
        post({ type: 'result', id, level, chunks });
    } catch (err) {
        post({ type: 'error', id, message: err instanceof Error ? err.message : String(err) });
    }
};
