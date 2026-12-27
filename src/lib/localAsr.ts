// Free transcription: decodes each audio chunk and runs Whisper in a web worker.
import { appUp } from './appServer';
import { cutLoops } from './loops';
import type { Segment, Word } from './types';

import type { AsrQuality } from './types';
export type { AsrQuality };

/** true when the graphics card is used (much faster), false for the processor, null before loading */
export let usingGpu: boolean | null = null;

export const LANGUAGES: { id: string; label: string }[] = [
    { id: 'english', label: 'English' },
    { id: 'spanish', label: 'Spanish' },
    { id: 'portuguese', label: 'Portuguese' },
    { id: 'french', label: 'French' },
    { id: 'german', label: 'German' },
    { id: 'italian', label: 'Italian' },
    { id: 'dutch', label: 'Dutch' },
    { id: 'turkish', label: 'Turkish' },
    { id: 'russian', label: 'Russian' },
    { id: 'arabic', label: 'Arabic' },
    { id: 'persian', label: 'Persian' },
    { id: 'hindi', label: 'Hindi' },
    { id: 'urdu', label: 'Urdu' },
    { id: 'indonesian', label: 'Indonesian' },
    { id: 'japanese', label: 'Japanese' },
    { id: 'korean', label: 'Korean' },
    { id: 'chinese', label: 'Chinese' }
];

export function modelFor(language: string, quality: AsrQuality): string {
    // "best": Whisper large-v3-turbo, the most accurate model that runs in a browser. This build of
    // it can time single words (the plain build can't, so its captions were only roughly timed).
    if (quality === 'best') return 'onnx-community/whisper-large-v3-turbo_timestamped';
    const size = quality === 'accurate' ? 'small' : quality === 'fastest' ? 'tiny' : 'base';
    return language === 'english' ? `Xenova/whisper-${size}.en` : `Xenova/whisper-${size}`;
}

let worker: Worker | null = null;
let nextId = 1;
const pending = new Set<(e: Error) => void>();

function stopWorker() {
    worker?.terminate();
    worker = null;
    for (const reject of pending) reject(new Error('cancelled'));
    pending.clear();
}

// There is one speech model for all videos, so caption jobs take turns with it. A whole video keeps its
// turn until it is done (swapping models takes long); only a quick job (just the clips) may go in between.
type Turn = { gone: () => boolean; stop: () => void };
let holder: Turn | null = null;
const waiting: { turn: Turn; go: () => void; quick: boolean }[] = [];

/** Is another caption job using the speech model right now? */
export const speechBusy = () => holder !== null;
/** Is a quick job waiting, that a long one should let go first? */
export const quickWaiting = () => waiting.some((w) => w.quick);

/**
 * Waits until the speech model is free. Call the result when done with it. `gone`: nobody wants this job any more.
 * `kind`: a quick job goes before whole videos; one that stepped aside for it is the next whole video again.
 */
export function takeTurn(gone: () => boolean, kind: 'quick' | 'whole' | 'back' = 'whole'): Promise<() => void> {
    return new Promise((resolve, reject) => {
        const turn: Turn = { gone, stop: () => reject(new Error('cancelled')) };
        const go = () => {
            holder = turn;
            resolve(() => {
                if (holder !== turn) return;
                holder = null;
                const next = Math.max(0, waiting.findIndex((w) => w.quick));
                waiting.splice(next, 1)[0]?.go();
            });
        };
        const me = { turn, go, quick: kind === 'quick' };
        if (holder && kind === 'back') waiting.unshift(me);
        else if (holder) waiting.push(me);
        else go();
    });
}

/** Stops the caption jobs nobody wants any more, right away. Those of other videos carry on. */
export function stopUnwanted() {
    for (const x of waiting.filter((w) => w.turn.gone())) {
        waiting.splice(waiting.indexOf(x), 1);
        x.turn.stop();
    }
    if (holder?.gone() && pending.size) stopWorker();
}

/** Error codes the caller can react to. */
export const STUCK = 'stuck';
export const NEEDS_F16 = 'needs-f16';

/** the models this worker has loaded, the newest last */
let models: string[] = [];
function getWorker(): Worker {
    if (!worker) {
        worker = new Worker(new URL('./whisper.worker.ts', import.meta.url), { type: 'module' });
        models = [];
    }
    return worker;
}

/** Loads the speech engine's own code ahead of time, while the app is surely running. */
export function prepareSpeech() {
    if (worker) return;
    const w = getWorker();
    const failed = () => {
        if (worker === w && !pending.size) worker = null; // it is made again when it's needed
    };
    w.addEventListener('error', failed);
}

/** 16 kHz mono samples for Whisper. */
export async function decode16k(blob: Blob): Promise<Float32Array> {
    const Ctx = window.OfflineAudioContext || (window as unknown as { webkitOfflineAudioContext: typeof OfflineAudioContext }).webkitOfflineAudioContext;
    const ctx = new Ctx(1, 16000, 16000);
    // the sound can end before the picture: then the last piece holds nothing (or nearly nothing)
    if (blob.size < EMPTY_BYTES) return new Float32Array(0);
    try {
        const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
        return buf.getChannelData(0);
    } catch (e) {
        if (blob.size < 12_000) return new Float32Array(0); // only a file header, no sound in it
        throw e;
    }
}
/** A sound file smaller than this has no sound in it (0.1 s is about 400 bytes at the lowest quality). */
const EMPTY_BYTES = 400;

/** Transcribe one chunk; times are offset to the chunk's place in the video. */
export async function transcribeChunk(
    audio: Float32Array,
    offset: number,
    language: string,
    quality: AsrQuality,
    onDownload: (loaded: number, total: number) => void
): Promise<Word[]> {
    if (audio.length < 1600) return []; // less than 0.1 s: nobody says anything in it
    const model = modelFor(language, quality);
    // going back to an earlier model: start afresh, so the ones before don't stay in memory
    if (models.includes(model) && models[models.length - 1] !== model) stopWorker();
    if (!worker) await appUp(); // the speech engine's own code comes from the app
    const w = getWorker();
    if (!models.includes(model)) models.push(model);
    const id = nextId++;
    const downloads: Record<string, { loaded: number; total: number }> = {};
    return new Promise((resolve, reject) => {
        // watchdog: if nothing happens for a long time (e.g. a model too big for this PC), give up
        let lastActivity = Date.now();
        const limitMs = 10 * 60_000; // a 30 s piece can take minutes for the big model on a slow processor
        const watchdog = setInterval(() => {
            if (Date.now() - lastActivity > limitMs) finish(new Error(STUCK));
        }, 5000);
        const finish = (err: Error | null, words?: Word[]) => {
            clearInterval(watchdog);
            pending.delete(cancel);
            w.removeEventListener('message', onMsg);
            w.removeEventListener('error', onErr);
            if (err) {
                if (err.message === STUCK) stopWorker();
                reject(err);
            } else resolve(words!);
        };
        const cancel = (e: Error) => finish(e);
        pending.add(cancel);
        const onMsg = (e: MessageEvent) => {
            lastActivity = Date.now();
            const m = e.data;
            if (m.type === 'ready') {
                usingGpu = !!m.gpu;
                return;
            }
            if (m.type === 'progress') return; // a piece of this chunk finished (keeps the watchdog quiet)
            if (m.type === 'download') {
                downloads[m.file] = { loaded: m.loaded, total: m.total };
                const all = Object.values(downloads);
                onDownload(all.reduce((a, d) => a + d.loaded, 0), all.reduce((a, d) => a + d.total, 0));
                return;
            }
            if (m.id !== id) return;
            if (m.type === 'error') {
                if (m.message === NEEDS_F16) return finish(new Error(NEEDS_F16));
                return finish(new Error(`Free captioning failed: ${m.message}. Make sure you are online the first time (the speech model needs to download), and use Chrome or Edge.`));
            }
            const words: Word[] = [];
            for (const c of m.chunks as { text: string; timestamp: [number, number | null] }[]) {
                const text = c.text.trim();
                if (!text) continue;
                const start = c.timestamp[0] + offset;
                const end = Math.max((c.timestamp[1] ?? c.timestamp[0] + 0.3) + offset, start + 0.05);
                if (m.level === 'segment') {
                    // phrase timings only: spread the words across the phrase by length
                    const parts = text.split(/\s+/);
                    const totalLen = parts.reduce((a, w) => a + w.length + 1, 0);
                    let t = start;
                    for (const w of parts) {
                        const d = ((end - start) * (w.length + 1)) / totalLen;
                        words.push({ text: w, start: t, end: t + d });
                        t += d;
                    }
                } else words.push({ text, start, end });
            }
            finish(null, words);
        };
        const onErr = () => {
            worker = null;
            finish(new Error('The free speech engine could not start. Use Chrome or Edge, then refresh the page.'));
        };
        w.addEventListener('message', onMsg);
        w.addEventListener('error', onErr);
        w.postMessage({ id, audio, model, language, precise: quality === 'accurate' || quality === 'best' }, [audio.buffer]);
    });
}

/** Builds sentence-like segments from words (breaks at punctuation, pauses, or length). */
export function segmentsFromWords(words: Word[]): Segment[] {
    const segs: Segment[] = [];
    let cur: Word[] = [];
    const flush = () => {
        if (cur.length) segs.push({ start: cur[0].start, end: cur[cur.length - 1].end, text: cur.map((w) => w.text).join(' ') });
        cur = [];
    };
    for (let i = 0; i < words.length; i++) {
        const w = words[i];
        if (cur.length && w.start - cur[cur.length - 1].end > 0.8) flush();
        cur.push(w);
        if (/[.!?]$/.test(w.text) || cur.length >= 28) flush();
    }
    flush();
    return segs;
}

/**
 * The sentences of a transcript, with the words as they are now (every fix you made). Paid captions have
 * no full stops in their separate words: there the sentence breaks of the service itself are kept.
 */
export function sentencesOf(t: { words: Word[]; segments: Segment[] }): Segment[] {
    const stop = /[.!?…]+["'”’)]*$/;
    if (!t.segments.length || t.words.filter((w) => stop.test(w.text)).length * 40 >= t.words.length) return segmentsFromWords(t.words);
    const groups: Word[][] = t.segments.map(() => []);
    let k = 0;
    for (const w of t.words) {
        while (k + 1 < t.segments.length && (w.start + w.end) / 2 >= t.segments[k + 1].start) k++;
        groups[k].push(w);
    }
    const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    return groups.flatMap((ws, i) => {
        if (!ws.length) return [];
        const text = ws.map((w) => w.text).join(' ');
        const was = t.segments[i].text.trim();
        return [{ start: ws[0].start, end: ws[ws.length - 1].end, text: plain(text) === plain(was) ? was : text.replace(stop, '') + (was.match(stop)?.[0] ?? '') }];
    });
}

/**
 * Cleans up common speech-model glitches: the model sometimes gets stuck repeating a word
 * or phrase ("okay okay okay…", "give it to me give it to me…") with near-zero timings, and
 * occasionally returns times that run backwards. Real speech rarely repeats a phrase more
 * than a few times in a row, so long repeat runs are cut down to 2.
 */
export function cleanWords(input: Word[]): Word[] {
    // drop broken timings and sort
    let words = input
        .filter((w) => w.text.trim() && isFinite(w.start) && isFinite(w.end))
        .map((w) => ({ ...w, end: Math.max(w.end, w.start + 0.05) }))
        .sort((a, b) => a.start - b.start);

    // the model splits hyphenated words into pieces that start with a dash ("up -guards"):
    // join them back into one word ("up-guards"), keeping the first piece's start
    const joined: Word[] = [];
    for (const w of words) {
        const prev = joined[joined.length - 1];
        if (prev && /^-\S/.test(w.text.trim()) && w.start - prev.end < 0.6) joined[joined.length - 1] = { ...prev, text: prev.text.trimEnd() + w.text.trim(), end: Math.max(prev.end, w.end) };
        else joined.push(w);
    }
    words = joined;

    words = cutLoops(words);

    // a word can't start before the previous one has started
    for (let i = 1; i < words.length; i++) {
        if (words[i].start < words[i - 1].start) words[i] = { ...words[i], start: words[i - 1].start };
        if (words[i - 1].end > words[i].start + 0.5) words[i - 1] = { ...words[i - 1], end: Math.max(words[i - 1].start + 0.05, words[i].start) };
    }
    return words;
}
