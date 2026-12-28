import { camBox, composition, replayZoom } from './layouts';
import { lookFilters, lookFrames } from './looks';
import { FFmpeg, FFFSType } from '@ffmpeg/ffmpeg';
import { appFetch, appUp } from './appServer';
import { bleepSpans } from './censor';
import { buildAss, captionSize, captionY, displayWords, emojiEvents, groupWords } from './captions';
import { drawFreezeText, drawHookTitleText, drawReplayBadge, drawSticker, emojiPng, pipBox, pipMaskPngs, textOverlayPng, WATERMARK_CYCLE, WATERMARK_SECONDS, watermarkMargins, watermarkPng, zoomTarget } from './draw';
import { allShakes, allSfx, allZooms, replayLength, replayMidpoint, teaserLength } from './fx';
import { sfxWav } from './sfx';
import { chatStates, drawChatBox, type ChatMsg } from './chatOverlay';
import { coverBox, cropPath, cropWindow, frameWindow, outputSize, posAt, type Box, type PathPoint } from './geometry';
import { followClip, followMissing } from './follow';
import { FONT_FILES, getTemplate, perLine } from './templates';
import { keptSegments, outputDuration, segAt, segmentsOf, styleAt, toOutput, toOutputClamped, toSource } from './timeline';
import type { Brand, Clip, Project, StyleSettings, Word, Zoom } from './types';

// All video work happens in the user's browser with ffmpeg.wasm, so videos never have to be
// uploaded to a server. Only small audio chunks are sent off for transcription.
//
// Speed: one ffmpeg.wasm engine uses one processor core. To export faster, a clip is cut into
// pieces that several engines render at the same time (one per core), then joined. The sound is
// rendered once in a single pass, so there are no clicks where pieces meet.

type Engine = {
    ff: Promise<FFmpeg>;
    mounted: File | null;
    progress: number;
    /** seconds of output this job makes (0 = not tracked) */
    expected: number;
    /** jobs run so far, and jobs running now */
    uses: number;
    active: number;
    /** when it last said something */
    heard: number;
};
/** An engine that has run this many jobs is replaced by a fresh one before the next job.
 *  The video engine slowly wears out: after ~60 jobs in a row on a big video (e.g. reading the
 *  audio of a long stream piece by piece) it can crash the whole tab. A fresh engine never does. */
const ENGINE_JOBS = 15;
const pool: (Engine | undefined)[] = [];
let progressListener: (() => void) | null = null;
/** Reading the sound for captions has an engine of its own, so it never gets in the way of an export. */
const AUDIO_ENGINE = 8; // render engines are 0 to 3
let audioListener: (() => void) | null = null;
const heardFrom = (index: number) => (index === AUDIO_ENGINE ? audioListener : progressListener)?.();
const INPUT_DIR = '/input';

/** How many engines to run at once (leave one core for the page itself). */
export function parallelism(): number {
    const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
    return Math.max(1, Math.min(4, cores - 1));
}

/** The engine's files, loaded once and kept, so a fresh engine halfway through a long video doesn't need them again. */
let engineFiles: Promise<{ worker?: string; core: string; wasm: string; fonts: [string, Uint8Array][] }> | null = null;
function loadEngineFiles() {
    const get = async (url: string) => {
        for (let attempt = 0; ; attempt++) {
            const res = await appFetch(url);
            if (!res.ok) throw new Error(`A part of Ocean Flow is missing (${url}). Close it, open start-windows.bat again, then try once more.`);
            try {
                return await res.arrayBuffer();
            } catch (e) {
                if (attempt >= 2) throw e; // the app stopped halfway through the file: get it again
            }
        }
    };
    const blobUrl = async (url: string, type: string) => URL.createObjectURL(new Blob([await get(url)], { type }));
    engineFiles ??= (async () => ({
        // (missing while an older black window still runs: then the app's own copy is used)
        worker: await blobUrl('/ffmpeg/worker.js', 'text/javascript').catch(() => undefined),
        core: await blobUrl('/ffmpeg/ffmpeg-core.js', 'text/javascript'),
        wasm: await blobUrl('/ffmpeg/ffmpeg-core.wasm', 'application/wasm'),
        fonts: await Promise.all(FONT_FILES.map(async (f): Promise<[string, Uint8Array]> => [f, new Uint8Array(await get(`/fonts/${f}`))]))
    }))().catch((e) => {
        engineFiles = null;
        throw e;
    });
    return engineFiles;
}

/** Loads the engine's files ahead of time, so from then on video work doesn't need the black window at all. */
export const prepareEngine = () => void loadEngineFiles().catch(() => {});

/** The engine froze: it was stopped, and a fresh one can try again. */
export const ENGINE_STUCK = 'The video engine stopped responding. Please try again.';
/** An engine that is working reports about twice a second; this long without a word means it hangs. */
const SILENCE_MS = 120_000;
const TICK_MS = 5000;
const START_MS = 60_000;

/** A new engine. One that doesn't start (it never says why) is dropped and tried again. */
async function createEngine(index: number): Promise<FFmpeg> {
    for (let attempt = 1; ; attempt++) {
        const ff = new FFmpeg();
        let timer = 0;
        try {
            const late = new Promise<never>((_, no) => (timer = window.setTimeout(() => no(new Error(ENGINE_STUCK)), START_MS)));
            return await Promise.race([startEngine(ff, index), late]);
        } catch (e) {
            ff.terminate();
            if (attempt >= 3 || (e as Error).message !== ENGINE_STUCK) throw e;
        } finally {
            clearTimeout(timer);
        }
    }
}

async function startEngine(ff: FFmpeg, index: number): Promise<FFmpeg> {
    ff.on('progress', ({ progress }) => {
        const e = pool[index];
        if (e) e.heard = Date.now();
        // ffmpeg's own number is relative to the whole source file, which is useless for a piece
        // of a long video; render jobs track their real progress from the log instead
        if (e && !e.expected) e.progress = Math.min(1, Math.max(0, progress));
        heardFrom(index);
    });
    ff.on('log', ({ message }) => {
        const e = pool[index];
        if (e) e.heard = Date.now();
        const m = e?.expected ? message.match(/time=\s*(\d+):(\d+):(\d+(?:\.\d+)?)/) : null;
        if (e && m) {
            e.progress = Math.min(0.99, Math.max(0, (+m[1] * 3600 + +m[2] * 60 + +m[3]) / e.expected));
            heardFrom(index);
        }
        if ((globalThis as { __clipsmithDebug?: boolean }).__clipsmithDebug) console.log(`[ffmpeg ${index}]`, message);
    });
    const files = await loadEngineFiles();
    await ff.load({ classWorkerURL: files.worker, coreURL: files.core, wasmURL: files.wasm });
    await ff.createDir('/fonts');
    for (const [f, data] of files.fonts) await ff.writeFile(`/fonts/${f}`, data.slice()); // a copy: the engine takes what it is given
    return ff;
}

function engineAt(i: number): Engine {
    let e = pool[i];
    if (!e) {
        const ff = loadEngineFiles().then(async (files) => {
            if (!files.worker) await appUp();
            return createEngine(i);
        }); // the files may have to wait for the app; the start itself may not
        const engine: Engine = { ff, mounted: null, progress: 0, expected: 0, uses: 0, active: 0, heard: 0 };
        e = engine;
        pool[i] = e;
        ff.then((f) => {
            // count every job this engine runs, wherever it comes from
            const exec = f.exec.bind(f);
            f.exec = async (...a: Parameters<FFmpeg['exec']>) => {
                engine.active++;
                engine.heard = Date.now();
                let hung = false;
                let last = 0;
                let quiet = 0; // counted in ticks, so a PC that was asleep isn't mistaken for a hang
                const watch = setInterval(() => {
                    quiet = engine.heard === last ? quiet + 1 : 0;
                    last = engine.heard;
                    if (quiet * TICK_MS < SILENCE_MS) return;
                    hung = true;
                    clearInterval(watch);
                    if (pool[i] === engine) pool[i] = undefined; // the next job gets a fresh one
                    f.terminate();
                }, TICK_MS);
                try {
                    return await exec(...a);
                } catch (err) {
                    throw hung ? new Error(ENGINE_STUCK) : err;
                } finally {
                    clearInterval(watch);
                    engine.active--;
                    engine.uses++;
                }
            };
        }).catch(() => (pool[i] = undefined));
    }
    return e;
}

/** Replace a worn-out engine with a fresh one (only while it is idle). */
async function freshen(i: number) {
    const e = pool[i];
    if (!e || e.uses < ENGINE_JOBS || e.active > 0) return;
    await dropEngine(i);
}

/** Stop an engine; the next job gets a fresh one. */
async function dropEngine(i: number) {
    const e = pool[i];
    if (!e) return;
    pool[i] = undefined;
    try {
        (await e.ff).terminate();
    } catch {
        /* already gone */
    }
}

export function getFFmpeg(): Promise<FFmpeg> {
    return engineAt(0).ff;
}

/** Mount the source video into an engine without copying it into memory (works for big files). */
async function mountOn(i: number, file: File): Promise<{ ff: FFmpeg; input: string }> {
    await freshen(i);
    const e = engineAt(i);
    const ff = await e.ff;
    if (e.mounted !== file) {
        if (e.mounted) {
            await ff.unmount(INPUT_DIR).catch(() => {});
            await ff.deleteDir(INPUT_DIR).catch(() => {});
        }
        await ff.createDir(INPUT_DIR).catch(() => {});
        await ff.mount(FFFSType.WORKERFS, { files: [file] }, INPUT_DIR);
        e.mounted = file;
    }
    return { ff, input: `${INPUT_DIR}/${file.name}` };
}

export const CHUNK_SECONDS = 600;

/** Audio for the speech model. The free (local) captions get lossless FLAC: squeezing the voice into a
 *  tiny MP3 made the most accurate model drop punctuation and capitals and lose detail. The paid
 *  service gets a small MP3 to upload. */
const audioCodec = (lossless: boolean) => (lossless ? ['-c:a', 'flac'] : ['-b:a', '32k']);

// one piece at a time, also when two videos are captioned at once
let audioChain: Promise<unknown> = Promise.resolve();
function audioTurn<T>(job: () => Promise<T>): Promise<T> {
    const run = audioChain.then(job);
    audioChain = run.catch(() => undefined);
    return run;
}
/** Everything is read: give the engine's memory back. */
const closeAudio = () => audioTurn(() => dropEngine(AUDIO_ENGINE));

/** One stretch of the video's sound. If the engine freezes, a fresh one tries once more. */
const audioPiece = (file: File, start: number, seconds: number, lossless: boolean, onProgress?: (ratio: number) => void): Promise<Blob> =>
    audioTurn(async () => {
        audioListener = onProgress ? () => onProgress(pool[AUDIO_ENGINE]?.progress ?? 0) : null;
        try {
            return await audioPieceNow(file, start, seconds, lossless);
        } finally {
            audioListener = null;
        }
    });
async function audioPieceNow(file: File, start: number, seconds: number, lossless: boolean): Promise<Blob> {
    for (let attempt = 1; ; attempt++) {
        try {
            const { ff, input } = await mountOn(AUDIO_ENGINE, file);
            const out = `/piece.${lossless ? 'flac' : 'mp3'}`;
            const code = await ff.exec(['-ss', String(start), '-t', String(seconds), '-i', input, '-vn', '-ac', '1', '-ar', '16000', ...audioCodec(lossless), '-y', out]);
            if (code !== 0) throw await audioError(file);
            const data = await ff.readFile(out);
            await ff.deleteFile(out);
            return new Blob([data as Uint8Array<ArrayBuffer>], { type: lossless ? 'audio/flac' : 'audio/mpeg' });
        } catch (e) {
            if (attempt >= 2 || (e as Error).message !== ENGINE_STUCK) throw e;
        }
    }
}

/** Extract small mono mp3 audio chunks for transcription (each `pad` seconds longer at both ends). */
export async function extractAudioChunks(
    file: File,
    duration: number,
    onProgress: (ratio: number) => void,
    chunkSeconds = CHUNK_SECONDS,
    pad = 0,
    lossless = false,
    isCancelled: () => boolean = () => false
): Promise<{ offset: number; blob: Blob }[]> {
    const count = Math.max(1, Math.ceil(duration / chunkSeconds));
    const chunks: { offset: number; blob: Blob }[] = [];
    try {
        for (let i = 0; i < count; i++) {
            if (isCancelled()) throw new Error('cancelled');
            const offset = Math.max(0, i * chunkSeconds - pad);
            chunks.push({ offset, blob: await audioPiece(file, offset, chunkSeconds + pad + (i * chunkSeconds - offset), lossless, (r) => onProgress((i + r) / count)) });
        }
    } finally {
        void closeAudio();
    }
    onProgress(1);
    return chunks;
}

/** Audio of chosen stretches only (e.g. the clips), as 16 kHz mono mp3 pieces. */
export async function extractAudioRanges(file: File, ranges: { start: number; end: number }[], onProgress: (ratio: number) => void): Promise<{ offset: number; blob: Blob }[]> {
    const out: { offset: number; blob: Blob }[] = [];
    try {
        for (let i = 0; i < ranges.length; i++) {
            const r = ranges[i];
            onProgress(i / ranges.length);
            out.push({ offset: r.start, blob: await audioPiece(file, r.start, r.end - r.start, true) });
        }
    } finally {
        void closeAudio();
    }
    onProgress(1);
    return out;
}

// ---------- helpers ----------

/** ffmpeg expression for a piecewise-linear crop path (pixels), in part time `t`. */
function cropExpr(points: PathPoint[], maxX: number, side: 'x' | 'y' = 'x'): string {
    const px = points.map((p) => ({ t: p.t, x: (p[side] ?? 0.5) * maxX }));
    if (px.every((p) => Math.abs(p.x - px[0].x) < 0.05)) return px[0].x.toFixed(1);
    // halved again and again, so a long path stays quick to work out for every picture
    const between = (from: number, to: number): string => {
        if (to < from) return px[px.length - 1].x.toFixed(1);
        if (from === to) {
            const a = px[from - 1];
            const b = px[from];
            const span = Math.max(0.001, b.t - a.t);
            return `${a.x.toFixed(1)}+(${(b.x - a.x).toFixed(2)})*(t-${a.t.toFixed(3)})/${span.toFixed(3)}`;
        }
        const mid = (from + to) >> 1;
        return `if(lt(t,${px[mid].t.toFixed(3)}),${between(from, mid)},${between(mid + 1, to)})`;
    };
    const end = px[px.length - 1];
    return `clip(if(lt(t,${px[0].t.toFixed(3)}),${px[0].x.toFixed(1)},if(lt(t,${end.t.toFixed(3)}),${between(1, px.length - 1)},${end.x.toFixed(1)})),0,${maxX.toFixed(1)})`;
}

/** The points that matter for a piece of `len` seconds (with one before and one after it). */
function pathPart(points: PathPoint[], len: number): PathPoint[] {
    let a = 0;
    while (a + 1 < points.length && points[a + 1].t <= 0) a++;
    let b = points.length - 1;
    while (b > a && points[b - 1].t >= len) b--;
    return points.slice(a, b + 1);
}

/**
 * Crop + scale for a window that moves. Cropping goes in steps of 2 pixels, which would show as little
 * jerks once enlarged, so it is cut a bit too big first and the rest is moved in the finished size.
 */
function movingCrop(points: PathPoint[], vw: number, vh: number, cw: number, ch: number, W: number, H: number): string {
    const axis = (side: 'x' | 'y', full: number, size: number, target: number) => {
        const free = Math.max(0, full - size);
        const pos = cropExpr(points, free, side);
        const room = free >= 6 && pos.includes('t') ? 4 : 0;
        if (!room) return { size: even(size), at: /^[\d.]+$/.test(pos) ? `${Math.round(+pos)}` : pos, scaled: target, rest: '0' };
        const big = even(size) + room;
        const first = `min(2*floor((${pos})/2),${2 * Math.floor((full - big) / 2)})`;
        const k = target / size;
        return { size: big, at: first, scaled: even(big * k), rest: `max(0,((${pos})-${first})*${k.toFixed(5)})` };
    };
    const x = axis('x', vw, cw, W);
    const y = axis('y', vh, ch, H);
    const second = x.rest === '0' && y.rest === '0' ? '' : `,crop=w=${W}:h=${H}:x='${x.rest}':y='${y.rest}'`;
    return `crop=w=${x.size}:h=${y.size}:x='${x.at}':y='${y.at}',scale=${x.scaled}:${y.scaled}:flags=bicubic${second}`;
}

function dataUrlBytes(url: string): Uint8Array {
    const b64 = url.split(',')[1] ?? '';
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

const audioCache = new WeakMap<File, boolean>();

/** Does the video have a sound track? (read from ffmpeg's log) */
async function hasAudio(file: File, engine = 0): Promise<boolean> {
    const known = audioCache.get(file);
    if (known !== undefined) return known;
    for (let attempt = 1; attempt <= 2; attempt++) {
        let sound = false;
        let picture = false;
        try {
            const { ff, input } = await mountOn(engine, file);
            const onLog = ({ message }: { message: string }) => {
                if (/Stream #.*Audio:/.test(message)) sound = true;
                if (/Stream #.*Video:/.test(message)) picture = true;
            };
            ff.on('log', onLog);
            try {
                await ff.exec(['-hide_banner', '-i', input, '-t', '0.01', '-f', 'null', '-']);
            } finally {
                ff.off('log', onLog);
            }
        } catch {
            /* the engine crashed or froze; what it said before that still counts */
        }
        // it got as far as listing what is in the file: that is a real answer, worth remembering
        if (sound || picture) {
            audioCache.set(file, sound);
            return sound;
        }
        await dropEngine(engine); // try once more on a fresh one
    }
    // never guess "no sound": that would make silent exports
    throw new Error('Could not check the sound of this video. Please try again.');
}

/** Why the sound could not be read, in plain words. */
async function audioError(file: File): Promise<Error> {
    const sound = await hasAudio(file, AUDIO_ENGINE).catch(() => true);
    return new Error(sound ? 'Could not read the audio track. Is this a valid video file?' : 'This video has no sound. Ocean Flow finds clips and makes captions from the sound, so record it with audio on (in OBS: check that Desktop Audio and Mic are not muted).');
}

/** the blurred copy behind a picture: blurred and 20% darker, the same as the preview's `blur() brightness(0.8)` */
const BLUR = "boxblur=luma_radius=28:luma_power=2,lutyuv=y='16+(val-16)*0.8':u='128+(val-128)*0.8':v='128+(val-128)*0.8'";
const even = (v: number) => Math.max(2, Math.floor(v / 2) * 2);
const hex = (c: string) => '0x' + c.replace('#', '').slice(0, 6);
const f3 = (n: number) => n.toFixed(3);
const between = (spans: { start: number; end: number }[]) => spans.map((s) => `between(t,${s.start.toFixed(2)},${s.end.toFixed(2)})`).join('+') || '0';
export type Quality = 720 | 1080 | 1440;
/** frames per second of the render in progress (30, or 60 when asked for) */
let FPS = 30;
const snap = (t: number) => Math.round(t * FPS) / FPS;

/** Moves every event in an .ass file earlier by `offset` seconds (dropping ones that end before 0). */
function shiftAss(ass: string, offset: number): string {
    if (!offset) return ass;
    const toS = (t: string) => {
        const [h, m, s] = t.split(':');
        return +h * 3600 + +m * 60 + parseFloat(s);
    };
    const fmt = (v: number) => {
        const s = Math.max(0, v);
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const sec = Math.floor(s % 60);
        const cs = Math.floor((s - Math.floor(s)) * 100);
        return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
    };
    return ass
        .split('\n')
        .flatMap((line) => {
            const m = line.match(/^Dialogue: (\d+),([^,]+),([^,]+),(.*)$/);
            if (!m) return [line];
            const end = toS(m[3]) - offset;
            if (end <= 0) return [];
            return [`Dialogue: ${m[1]},${fmt(toS(m[2]) - offset)},${fmt(end)},${m[4]}`];
        })
        .join('\n');
}

export type RenderOptions = {
    file: File;
    clip: Clip;
    words: Word[];
    style: StyleSettings;
    brand: Brand;
    /** short side of the output in pixels */
    quality: Quality;
    /** 60 for smooth 60 fps (for 60 fps recordings); 30 otherwise */
    fps?: 30 | 60;
    videoWidth: number;
    videoHeight: number;
    speakers?: { t: number; speaker: number }[];
    music?: Project['music'];
    /** stream chat messages, shown on screen when the style asks for it */
    chat?: ChatMsg[];
    /** give the video a (silent) sound track even if nothing makes a sound, so it can be joined with others */
    needSound?: boolean;
    onProgress: (ratio: number) => void;
};

/** Pictures and captions every piece needs (made once, then copied into each engine). */
type Assets = { files: { path: string; data: Uint8Array }[]; ass: string };

async function prepareAssets(o: RenderOptions, W: number, H: number): Promise<Assets> {
    const { clip, style } = o;
    const tpl = getTemplate(style.template);
    const files: Assets['files'] = [];
    if (clip.hookTitle?.text.trim() && clip.hookTitle.seconds > 0) files.push({ path: '/title.png', data: await textOverlayPng(W, H, (ctx) => drawHookTitleText(ctx, clip.hookTitle!.text, style)) });
    if (clip.freeze && clip.freeze.seconds > 0 && clip.freeze.text.trim()) files.push({ path: '/freeze.png', data: await textOverlayPng(W, H, (ctx) => drawFreezeText(ctx, clip.freeze!.text, style)) });
    if (o.brand.logo) files.push({ path: '/logo.png', data: dataUrlBytes(o.brand.logo) });
    if (o.brand.watermark?.text.trim()) files.push({ path: '/wm.png', data: await watermarkPng(o.brand.watermark, W) });
    if (style.layout === 'pip' || segmentsOf(clip).some((sg) => sg.layout === 'pip')) {
        const m = await pipMaskPngs(style, W, H);
        files.push({ path: '/pipmask.png', data: m.mask }, { path: '/piprim.png', data: m.rim });
    }
    if (replayLength(clip) > 0) files.push({ path: '/replay.png', data: await textOverlayPng(W, H, (ctx) => drawReplayBadge(ctx)) });
    const chat = style.chatOverlay?.on ? chatStates(clip, o.chat) : [];
    for (let i = 0; i < chat.length; i++) files.push({ path: `/chat_${i}.png`, data: await textOverlayPng(W, H, (ctx) => drawChatBox(ctx, chat[i].lines, style)) });
    for (let i = 0; i < (clip.stickers ?? []).length; i++) files.push({ path: `/sticker_${i}.png`, data: await textOverlayPng(W, H, (ctx) => drawSticker(ctx, clip.stickers![i])) });
    for (const [i, l] of (clip.looks ?? []).entries()) for (const [k, paint] of lookFrames(l).entries()) files.push({ path: `/look_${i}_${k}.png`, data: await textOverlayPng(W, H, paint) });
    if (style.emojis && tpl.id !== 'none') {
        const groups = groupWords(displayWords(o.words, clip, style, o.speakers, true), perLine(style));
        const events = emojiEvents(clip, groups).slice(0, 10);
        const es = Math.round(captionSize(tpl, style, W) * 1.6);
        for (let i = 0; i < events.length; i++) {
            const scales = style.emojiAnim ? [0.6, 1.2, 1] : [1];
            for (let k = 0; k < scales.length; k++) files.push({ path: `/emoji_${i}_${k}.png`, data: await emojiPng(events[i].emoji, even(es * scales[k])) });
        }
    }
    return { files, ass: buildAss(o.words, clip, style, W, H, o.speakers) };
}

type Timing = { total: number; replay: number; freeze: number; full: number };

function timing(clip: Clip): Timing {
    const total = outputDuration(clip);
    const replay = replayLength(clip);
    const freeze = clip.freeze && clip.freeze.seconds > 0 ? clip.freeze.seconds : 0;
    return { total, replay, freeze, full: snap(total + replay + freeze) };
}

/** A zoom in a piece's own time (seconds from the piece start). */
type PieceZoom = Zoom;

/** Framing filters (crop / follow speaker / fit / facecam split) with zooms and shakes. */
function layout(
    o: RenderOptions,
    g: string[],
    v: string,
    W: number,
    H: number,
    zooms: PieceZoom[],
    shakeAll: string | null,
    cropPoints: PathPoint[],
    style: StyleSettings,
    addInput: (path: string) => string,
    /** a time (source seconds) inside this piece */
    at: number
): string {
    const vw = o.videoWidth;
    const vh = o.videoHeight;
    /**
     * zoompan for one picture (`region`: the main picture or the facecam). `area` is the part of the
     * source this picture shows (after cropping to fill), so a zoom aimed at a point (the eyes)
     * can be centred on it; `fitMap` is used instead for the "fit" layout.
     */
    const zp = (w: number, h: number, region: 'main' | 'cam' = 'main', area?: (z: PieceZoom) => Box, fitMap?: (px: number, py: number) => [number, number], canShake = true) => {
        const ft = `in/${FPS}`;
        const mine = zooms.filter((z) => {
            const t = zoomTarget(z, style);
            return t === 'both' || t === region;
        });
        // the facecam bubble never shook, so it still doesn't
        const shake = !canShake || (region === 'cam' && style.layout === 'pip') ? null : shakeAll;
        if (!mine.length && !shake) return '';
        let zexpr = '1';
        let xexpr = 'iw/2-(iw/zoom/2)';
        let yexpr = 'ih/2-(ih/zoom/2)';
        // where zooms overlap the first one wins, like in the preview: so it is wrapped around the others last.
        // (Also when it zooms the other picture: then this one stays as it is.)
        for (const z of mine.length ? [...zooms].reverse() : []) {
            const on = `between(${ft},${z.start.toFixed(2)},${z.end.toFixed(2)})`;
            if (!mine.includes(z)) {
                zexpr = `if(${on},1,${zexpr})`;
                continue;
            }
            const sc = z.ease ? `(1+${(z.scale - 1).toFixed(3)}*(3-2*min(1,max(0,(${ft}-${z.start.toFixed(2)})/${z.ease.toFixed(2)})))*pow(min(1,max(0,(${ft}-${z.start.toFixed(2)})/${z.ease.toFixed(2)})),2))` : z.scale.toFixed(3);
            zexpr = `if(${on},${sc},${zexpr})`;
            if (z.fx !== undefined && z.fy !== undefined && (area || fitMap)) {
                let lx: number;
                let ly: number;
                if (fitMap) [lx, ly] = fitMap(z.fx * vw, z.fy * vh);
                else {
                    const box = area!(z);
                    lx = (z.fx * vw - box.x) / box.w;
                    ly = (z.fy * vh - box.y) / box.h;
                }
                lx = Math.min(1, Math.max(0, lx));
                ly = Math.min(1, Math.max(0, ly));
                xexpr = `if(${on},${lx.toFixed(4)}*iw-iw/zoom/2,${xexpr})`;
                yexpr = `if(${on},${ly.toFixed(4)}*ih-ih/zoom/2,${yexpr})`;
            }
        }
        const zz = shake ? `if(${shake},max(1.1,${zexpr}),${zexpr})` : zexpr;
        const jx = shake ? `+if(${shake},iw*0.022*sin(in*2.7),0)` : '';
        const jy = shake ? `+if(${shake},ih*0.022*cos(in*3.1),0)` : '';
        return `,zoompan=z='${zz}':x='max(0,min(iw-iw/zoom,${xexpr}${jx}))':y='max(0,min(ih-ih/zoom,${yexpr}${jy}))':d=1:s=${w}x${h}:fps=${FPS}`;
    };
    // where the moving crop sits in the middle of a zoom (for aiming that zoom)
    const midCropX = (maxX: number, z: PieceZoom) => (cropPoints.length ? posAt(cropPoints, (z.start + z.end) / 2) : style.cropX) * maxX;
    const midCropY = (maxY: number, z: PieceZoom) => posAt(cropPoints, (z.start + z.end) / 2, 'y') * maxY;
    const comp = composition(style, W, H, vw, vh);
    if (style.layout === 'fit') {
        g.push(`[${v}]split[fa][fb]`);
        g.push(`[fa]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},${BLUR}[bg]`);
        g.push(`[fb]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg]`);
        const fit = Math.min(W / vw, H / vh);
        const fitMap = (px: number, py: number): [number, number] => [((W - vw * fit) / 2 + px * fit) / W, ((H - vh * fit) / 2 + py * fit) / H];
        g.push(`[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1${zp(W, H, 'main', undefined, fitMap)}[v0]`);
    } else if (style.layout === 'split') {
        const fc = style.facecam ?? { x: 0, y: 0, w: 0.3, h: 0.3 };
        const TH = even(H * (style.splitRatio ?? 0.4));
        const BH = H - TH;
        const ar = W / BH;
        const gw = even(Math.min(vw, vh * ar));
        const gh = even(Math.min(vh, vw / ar));
        g.push(`[${v}]split[fa][fb]`);
        g.push(`[fa]crop=${even(fc.w * vw)}:${even(fc.h * vh)}:${Math.round(fc.x * vw)}:${Math.round(fc.y * vh)},scale=${W}:${TH}:force_original_aspect_ratio=increase,crop=${W}:${TH},setsar=1${zp(W, TH, 'cam', () => coverBox({ x: Math.round(fc.x * vw), y: Math.round(fc.y * vh), w: even(fc.w * vw), h: even(fc.h * vh) }, W / TH))}[top]`);
        // the gameplay window stays put, or slides with the action
        g.push(`[fb]crop=w=${gw}:h=${gh}:x='${cropExpr(cropPoints, Math.max(0, vw - gw))}':y=${Math.round((vh - gh) / 2)},scale=${W}:${BH}:force_original_aspect_ratio=increase,crop=${W}:${BH},setsar=1${zp(W, BH, 'main', (z) => coverBox({ x: midCropX(Math.max(0, vw - gw), z), y: Math.round((vh - gh) / 2), w: gw, h: gh }, W / BH))}[bot]`);
        g.push(`[top][bot]vstack=inputs=2,drawbox=x=0:y=${TH - 2}:w=${W}:h=4:color=black:t=fill[v0]`);
    } else if (style.layout === 'pip') {
        // full gameplay with the facecam in a round (or rounded) bubble with a white rim
        const fc = style.facecam ?? { x: 0, y: 0, w: 0.3, h: 0.3 };
        const b = pipBox(style, W, H);
        const { cw, ch, y } = cropWindow(vw, vh, style.aspect);
        const mask = addInput('/pipmask.png');
        const rim = addInput('/piprim.png');
        g.push(`[${v}]split[fa][fb]`);
        g.push(`[fb]crop=w=${even(cw)}:h=${even(ch)}:x='${cropExpr(cropPoints, Math.max(0, vw - cw))}':y=${Math.round(y)},scale=${W}:${H}:flags=bicubic,setsar=1${zp(W, H, 'main', (z) => ({ x: midCropX(Math.max(0, vw - cw), z), y: Math.round(y), w: even(cw), h: even(ch) }))}[bg]`);
        g.push(`[fa]crop=${even(fc.w * vw)}:${even(fc.h * vh)}:${Math.round(fc.x * vw)}:${Math.round(fc.y * vh)},scale=${b.s}:${b.s}:force_original_aspect_ratio=increase,crop=${b.s}:${b.s},setsar=1${zp(b.s, b.s, 'cam', () => coverBox({ x: Math.round(fc.x * vw), y: Math.round(fc.y * vh), w: even(fc.w * vw), h: even(fc.h * vh) }, 1))},format=yuva420p[pc]`);
        g.push(`[${mask}]format=gray,scale=${b.s}:${b.s}[pm]`);
        g.push(`[pc][pm]alphamerge[pa]`);
        g.push(`[pa][${rim}]overlay=0:0:shortest=1[pip]`);
        g.push(`[bg][pip]overlay=${b.x}:${b.y}:shortest=1[v0]`);
    } else if (comp) {
        // several pictures on one frame: each is cropped, sized and zoomed, then laid in its box
        const { panels } = comp;
        const names = panels.map((_, i) => `[pn${i}]`).join('');
        const copies = panels.length + (comp.blur ? 1 : 0);
        g.push(copies > 1 ? `[${v}]split=${copies}${names}${comp.blur ? '[pnb]' : ''}` : `[${v}]null${names}`);
        if (comp.blur) g.push(`[pnb]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},${BLUR},setsar=1[on]`);
        panels.forEach((p, i) => {
            const b = p.box;
            const ar = b.w / b.h;
            let from: string;
            let area: (z: PieceZoom) => Box;
            if (p.kind === 'whole') {
                from = `scale=${b.w}:${b.h}:flags=bicubic`;
                area = () => ({ x: 0, y: 0, w: vw, h: vh });
            } else if (p.kind === 'cam') {
                const c = camBox(style, vw, vh);
                from = `crop=${c.w}:${c.h}:${c.x}:${c.y},scale=${b.w}:${b.h}:force_original_aspect_ratio=increase,crop=${b.w}:${b.h}`;
                area = () => coverBox(c, ar);
            } else {
                const gw = even(Math.min(vw, vh * ar));
                const gh = even(Math.min(vh, vw / ar));
                const maxX = Math.max(0, vw - gw);
                const y = Math.round((vh - gh) / 2);
                from = `crop=w=${gw}:h=${gh}:x='${cropExpr(cropPoints, maxX)}':y=${y},scale=${b.w}:${b.h}:force_original_aspect_ratio=increase:flags=bicubic,crop=${b.w}:${b.h}`;
                area = (z) => coverBox({ x: midCropX(maxX, z), y, w: gw, h: gh }, ar);
            }
            const move = p.zoom === 'still' ? '' : zp(b.w, b.h, p.zoom, area, undefined, false);
            // with no blurred copy behind them, the first picture is the ground the others are laid on
            const ground = !comp.blur && i === 0;
            g.push(`[pn${i}]${from},setsar=1${move}${ground && (b.w < W || b.h < H) ? `,pad=${W}:${H}:${b.x}:${b.y}:black` : ''}[${ground ? 'on' : `pp${i}`}]`);
        });
        let on = 'on';
        panels.forEach((p, i) => {
            if (!comp.blur && i === 0) return;
            const b = p.box;
            const r = p.border ?? 0;
            const rim = r ? `drawbox=x=${b.x - r}:y=${b.y - r}:w=${b.w + 2 * r}:h=${b.h + 2 * r}:color=white:t=fill` : 'null';
            g.push(`[${on}]${rim}[rim${i}]`, `[rim${i}][pp${i}]overlay=${b.x}:${b.y}:shortest=1[on${i}]`);
            on = `on${i}`;
        });
        const seams = comp.seams.map((s) => `drawbox=x=${s.x}:y=${s.y}:w=${s.w}:h=${s.h}:color=black:t=fill,`).join('');
        // a shake moves the finished picture as one, like the preview
        const whole = shakeAll ? `,zoompan=z='if(${shakeAll},1.1,1)':x='max(0,min(iw-iw/zoom,iw/2-iw/zoom/2+if(${shakeAll},iw*0.022*sin(in*2.7),0)))':y='max(0,min(ih-ih/zoom,ih/2-ih/zoom/2+if(${shakeAll},ih*0.022*cos(in*3.1),0)))':d=1:s=${W}x${H}:fps=${FPS}` : '';
        g.push(`[${on}]${seams}setsar=1${whole}[v0]`);
    } else {
        const { cw, ch } = frameWindow(o.clip, style, vw, vh, at);
        g.push(`[${v}]${movingCrop(cropPoints, vw, vh, cw, ch, W, H)},setsar=1${zp(W, H, 'main', (z) => ({ x: midCropX(Math.max(0, vw - cw), z), y: midCropY(Math.max(0, vh - ch), z), w: cw, h: ch }))}[v0]`);
    }
    return 'v0';
}

/** Logo, freeze text and progress bar: shared by the main pieces and the replay. */
function finishing(o: RenderOptions, g: string[], inputs: string[], v: string, n: number, W: number, H: number, ws: number, freezeAt: number | null, tm: Timing): { v: string; n: number } {
    const { style } = o;
    if (freezeAt !== null && o.clip.freeze?.text.trim()) {
        inputs.push('-i', '/freeze.png');
        g.push(`[${v}][${n}:v]overlay=0:0:enable='gte(t,${freezeAt.toFixed(2)})'[vfz]`);
        v = 'vfz';
        n++;
    }
    if (o.brand.logo) {
        inputs.push('-i', '/logo.png');
        const lw = Math.round(W * o.brand.logoSize);
        const m = Math.round(W * 0.04);
        g.push(`[${n}:v]scale=${lw}:-1[lg]`);
        g.push(`[${v}][lg]overlay=${o.brand.logoCorner.endsWith('l') ? m : `W-w-${m}`}:${o.brand.logoCorner.startsWith('t') ? m : `H-h-${m}`}[vl]`);
        v = 'vl';
        n++;
    }
    const wm = o.brand.watermark;
    if (wm?.text.trim()) {
        inputs.push('-i', '/wm.png');
        const { m, mb } = watermarkMargins(W, H);
        const xs = (c: string) => (c.endsWith('l') ? `${m}` : `W-w-${m}`);
        const ys = (c: string) => (c.startsWith('t') ? `${m}` : `H-h-${mb}`);
        let x: string;
        let y: string;
        if (wm.moving) {
            // jumps corner every few seconds, counted in the finished video's time like the preview
            const idx = `mod(floor((t+${ws.toFixed(3)})/${WATERMARK_SECONDS}),4)`;
            const pick = (f: (c: string) => string) => WATERMARK_CYCLE.reduceRight((acc, c, i) => `if(eq(${idx},${i}),${f(c)},${acc})`, f(WATERMARK_CYCLE[0]));
            x = pick(xs);
            y = pick(ys);
        } else {
            x = xs(wm.corner);
            y = ys(wm.corner);
        }
        g.push(`[${v}][${n}:v]overlay=x='${x}':y='${y}'[vwm]`);
        v = 'vwm';
        n++;
    }
    if (style.progressBar) {
        const bh = even(Math.max(4, H * 0.008));
        inputs.push('-f', 'lavfi', '-i', `color=c=${hex(style.highlight)}:s=${W}x${bh}:r=${FPS}`);
        g.push(`[${v}]drawbox=x=0:y=${H - bh}:w=${W}:h=${bh}:color=white@0.25:t=fill[vpb]`);
        g.push(`[vpb][${n}:v]overlay=x='-w+w*(t+${ws.toFixed(3)})/${tm.full.toFixed(3)}':y=${H - bh}:shortest=1[vp]`);
        v = 'vp';
        n++;
    }
    return { v, n };
}

/**
 * H.264 settings for uploading. TikTok and YouTube always re-compress, so the upload should carry as
 * much detail as possible: a low CRF (high quality) with the fast "ultrafast" preset measured 2.8x
 * faster than "veryfast" at CRF 22 and clearly better (SSIM 0.998 vs 0.987); files are bigger, which
 * is fine for uploads. Standard HD colour tags so phones and platforms show the colours right.
 */
export function videoCodecArgs(quality: Quality, fps: number): string[] {
    const crf = quality === 720 ? 19 : 17;
    const maxrate = quality === 720 ? 16 : quality === 1080 ? 30 : 45; // Mbit/s ceiling so files stay reasonable
    return [
        '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', String(crf),
        '-maxrate', `${maxrate}M`, '-bufsize', `${maxrate * 2}M`,
        '-pix_fmt', 'yuv420p', '-g', String(fps * 2),
        '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
        '-r', String(fps), '-video_track_timescale', '15360'
    ];
}
export const AUDIO_ARGS = ['-c:a', 'aac', '-b:a', '256k', '-ar', '48000'];

const encodeArgs = (o: RenderOptions, len: number, out: string) => ['-an', '-t', f3(len), ...videoCodecArgs(o.quality, FPS), '-y', out];

/**
 * Video-only command for the piece of the main clip between output times ws and we.
 * Every time value is shifted so the piece starts at 0.
 */
function videoPartCommand(o: RenderOptions, input: string, ws: number, we: number, W: number, H: number, freezeHere: boolean, out: string): string[] {
    const { clip, style } = o;
    const tm = timing(clip);
    const tpl = getTemplate(style.template);
    const segs = keptSegments(clip);
    const outT = (src: number) => toOutputClamped(clip, src, segs);
    const rel = (t: number) => t - ws;
    const partLen = we - ws;
    const videoEnd = Math.min(we, tm.total);

    // source ranges that land inside [ws, videoEnd)
    const pieces: { s: number; e: number }[] = [];
    let acc = 0;
    for (const s of segs) {
        const os = acc;
        const oe = acc + (s.end - s.start);
        acc = oe;
        const a = Math.max(os, ws);
        const b = Math.min(oe, videoEnd);
        if (b - a > 0.001) pieces.push({ s: s.start + (a - os), e: s.start + (b - os) });
    }
    if (!pieces.length) {
        const last = segs[segs.length - 1];
        pieces.push({ s: Math.max(last.start, last.end - 0.1), e: last.end });
    }
    const srcFrom = pieces[0].s;
    const srcTo = pieces[pieces.length - 1].e;
    const inputs: string[] = ['-ss', f3(srcFrom), '-t', f3(srcTo - srcFrom + 0.05), '-i', input];
    const g: string[] = [];
    let n = 1;
    pieces.forEach((p, i) => g.push(`[0:v]trim=start=${f3(p.s - srcFrom)}:end=${f3(p.e - srcFrom)},setpts=PTS-STARTPTS[vs${i}]`));
    let v = 'vs0';
    if (pieces.length > 1) {
        g.push(`${pieces.map((_, i) => `[vs${i}]`).join('')}concat=n=${pieces.length}:v=1:a=0[vcat]`);
        v = 'vcat';
    }
    g.push(`[${v}]fps=${FPS},setsar=1[vf]`);
    v = 'vf';

    const zooms: PieceZoom[] = allZooms(clip)
        .map((z) => ({ ...z, start: rel(outT(z.start)), end: rel(outT(z.end)) }))
        .filter((z) => z.end > 0 && z.start < partLen && z.end - z.start > 0.05);
    const shakeTimes = allShakes(clip).filter((s) => s.kind !== 'flash').map((s) => rel(outT(s.t))).filter((a) => a > -0.5 && a < partLen);
    const shake = shakeTimes.length ? shakeTimes.map((a) => `between(in/${FPS},${a.toFixed(2)},${(a + 0.45).toFixed(2)})`).join('+') : null;
    // every piece has a single framing (pieces are split where a part's layout changes)
    const middle = toSource(clip, (ws + Math.max(ws, Math.min(we, tm.total) - 0.01)) / 2, segs);
    const ls = styleAt(clip, style, middle);
    const cropPoints = pathPart(cropPath(clip, ls, o.videoWidth, o.videoHeight).map((p) => ({ ...p, t: rel(outT(Math.max(clip.start, p.t))) })), partLen);
    const addInput = (path: string) => {
        inputs.push('-loop', '1', '-i', path);
        return `${n++}:v`;
    };
    v = layout(o, g, v, W, H, zooms, shake, cropPoints, ls, addInput, middle);

    for (const [i, s] of allShakes(clip).filter((s) => s.kind !== 'shake').entries()) {
        const a = rel(outT(s.t));
        if (a < -0.2 || a > partLen) continue;
        g.push(`[${v}]drawbox=x=0:y=0:w=iw:h=ih:color=white@0.6:t=fill:enable='between(t,${a.toFixed(2)},${(a + 0.09).toFixed(2)})'[vfl${i}]`);
        v = `vfl${i}`;
    }
    // effects placed on the timeline: under the captions and texts
    for (const [i, l] of (clip.looks ?? []).entries()) {
        const a = rel(outT(l.start));
        const b = rel(outT(l.end));
        if (b <= 0 || a >= partLen || b - a < 0.02) continue;
        const fx = lookFilters(l, a, b, ws, W);
        if (fx.filters.length) {
            g.push(`[${v}]${fx.filters.join(',')}[vlk${i}]`);
            v = `vlk${i}`;
        }
        fx.frames.forEach((on, k) => {
            inputs.push('-i', `/look_${i}_${k}.png`);
            g.push(`[${v}][${n++}:v]overlay=0:0:enable='${on}'[vlk${i}_${k}]`);
            v = `vlk${i}_${k}`;
        });
    }
    if (freezeHere && tm.freeze) {
        g.push(`[${v}]tpad=stop_mode=clone:stop_duration=${(tm.freeze + 0.2).toFixed(2)}[vz]`);
        v = 'vz';
    }
    g.push(`[${v}]subtitles=/subs.ass:fontsdir=/fonts[vs]`);
    v = 'vs';

    const overlayImage = (path: string, enable: string, label: string, pos = '0:0') => {
        inputs.push('-i', path);
        g.push(`[${v}][${n}:v]overlay=${pos}${enable ? `:enable='${enable}'` : ''}[${label}]`);
        v = label;
        n++;
    };
    if (clip.hookTitle?.text.trim() && clip.hookTitle.seconds > 0 && ws < clip.hookTitle.seconds) {
        overlayImage('/title.png', `between(t,0,${rel(Math.min(tm.total, clip.hookTitle.seconds)).toFixed(2)})`, 'vt');
    }
    // stream chat box: one picture per change, each shown while it is current
    if (style.chatOverlay?.on)
        chatStates(clip, o.chat).forEach((cs, i) => {
            const a = rel(cs.from);
            const b = rel(cs.to);
            if (b <= 0 || a >= partLen) return;
            overlayImage(`/chat_${i}.png`, `between(t,${Math.max(0, a).toFixed(3)},${b.toFixed(3)})`, `vch${i}`);
        });
    (clip.stickers ?? []).forEach((st, i) => {
        const a = rel(outT(st.start));
        const b = rel(outT(st.end));
        if (b <= 0 || a >= partLen || b - a < 0.05) return;
        overlayImage(`/sticker_${i}.png`, `between(t,${a.toFixed(2)},${b.toFixed(2)})`, `vst${i}`);
    });
    if (style.emojis && tpl.id !== 'none') {
        const groups = groupWords(displayWords(o.words, clip, style, o.speakers, true), perLine(style));
        const events = emojiEvents(clip, groups).slice(0, 10);
        const size = Math.round(captionSize(tpl, style, W));
        const es = Math.round(size * 1.6);
        const centerY = Math.round(captionY(style) * H - size * 0.6 - es * 0.6);
        events.forEach((ev, i) => {
            const frames = style.emojiAnim
                ? [
                      { from: ev.start, to: ev.start + 0.06, bob: false },
                      { from: ev.start + 0.06, to: ev.start + 0.16, bob: false },
                      { from: ev.start + 0.16, to: ev.end, bob: true }
                  ]
                : [{ from: ev.start, to: ev.end, bob: false }];
            frames.forEach((f, k) => {
                const a = rel(f.from);
                const b = rel(f.to);
                if (b <= 0 || a >= partLen) return;
                const y = f.bob ? `${centerY}-h/2+${(es * 0.06).toFixed(1)}*sin(3*PI*(t-${a.toFixed(2)}))` : `${centerY}-h/2`;
                overlayImage(`/emoji_${i}_${k}.png`, `between(t,${a.toFixed(2)},${b.toFixed(2)})`, `ve${i}_${k}`, `x=(W-w)/2:y='${y}'`);
            });
        });
    }
    const mid = replayMidpoint(clip);
    const fin = finishing(o, g, inputs, v, n, W, H, mid !== null && ws >= mid - 0.001 ? ws + tm.replay : ws, freezeHere && tm.freeze ? rel(tm.total) : null, tm);
    return [...inputs, '-filter_complex', g.join(';'), '-map', `[${fin.v}]`, ...encodeArgs(o, partLen, out)];
}

/** The instant replay: a moment slowed down and zoomed in, played after the clip (then the freeze ending). */
function replayCommand(o: RenderOptions, input: string, W: number, H: number, out: string): string[] {
    const { clip, style } = o;
    const tm0 = timing(clip);
    const mid = replayMidpoint(clip);
    // in the middle of the clip the freeze ending belongs to the clip's last piece, not to the replay
    const tm = mid === null ? tm0 : { ...tm0, freeze: 0 };
    const r = clip.replay!;
    const len = tm.replay + tm.freeze;
    const inputs: string[] = ['-ss', f3(r.start), '-t', f3(r.end - r.start + 0.05), '-i', input];
    const g: string[] = [`[0:v]trim=start=0:end=${f3(r.end - r.start)},setpts=(PTS-STARTPTS)/${r.speed.toFixed(3)},fps=${FPS},setsar=1[vr]`];
    let n = 1;
    const rs = styleAt(clip, style, r.start);
    const pos = cropPath(clip, rs, o.videoWidth, o.videoHeight);
    const way = pathPart(pos.map((p) => ({ ...p, t: (p.t - r.start) / r.speed })), (r.end - r.start) / r.speed);
    const addInput = (path: string) => {
        inputs.push('-loop', '1', '-i', path);
        return `${n++}:v`;
    };
    // layouts made of several pictures zoom as one picture in the replay, like the preview
    const several = !!composition(rs, W, H, o.videoWidth, o.videoHeight);
    let v = layout(o, g, 'vr', W, H, several ? [] : [{ start: 0, end: 100000, scale: 1.18 }], null, way, rs, addInput, r.start);
    if (several && replayZoom(rs.layout) > 1) {
        g.push(`[${v}]zoompan=z=${replayZoom(rs.layout)}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=${FPS}[vrz]`);
        v = 'vrz';
    }
    if (tm.freeze) {
        g.push(`[${v}]tpad=stop_mode=clone:stop_duration=${(tm.freeze + 0.2).toFixed(2)}[vz]`);
        v = 'vz';
    }
    inputs.push('-i', '/replay.png');
    g.push(`[${v}][${n}:v]overlay=0:0:enable='lt(t,${tm.replay.toFixed(2)})'[vrb]`);
    v = 'vrb';
    n++;
    const fin = finishing(o, g, inputs, v, n, W, H, mid ?? tm.total, tm.freeze ? tm.replay : null, tm0);
    return [...inputs, '-filter_complex', g.join(';'), '-map', `[${fin.v}]`, ...encodeArgs(o, len, out)];
}

/** The whole soundtrack in one pass: cuts, bleeps, replay, freeze silence, sound effects, music. */
function audioCommand(o: RenderOptions, input: string, out: string, sfxFiles: { path: string; at: number }[], musicPath: string | null, hasSource: boolean): string[] {
    const { clip, style } = o;
    const tm = timing(clip);
    const segs = keptSegments(clip);
    const g: string[] = [];
    const inputs: string[] = [];
    let n = 0;
    let a: string;
    if (hasSource) {
        inputs.push('-ss', f3(clip.start), '-t', f3(clip.end - clip.start), '-i', input);
        n = 1;
        a = '0:a';
        if (segs.length > 1 || segs[0].start > clip.start + 0.01 || segs[0].end < clip.end - 0.01) {
            segs.forEach((s, i) => g.push(`[0:a]atrim=start=${f3(s.start - clip.start)}:end=${f3(s.end - clip.start)},asetpts=PTS-STARTPTS[as${i}]`));
            g.push(`${segs.map((_, i) => `[as${i}]`).join('')}concat=n=${segs.length}:v=0:a=1[acat]`);
            a = 'acat';
        }
        g.push(`[${a}]aresample=48000,aformat=channel_layouts=stereo[amain]`);
        a = 'amain';
        if (style.censor === 'bleep') {
            const spans = bleepSpans(o.words.filter((w) => w.end > clip.start && w.start < clip.end))
                // a swear that is partly cut away still gets its bleep on the part you hear
                .map((s) => ({ start: toOutputClamped(clip, s.start, segs), end: toOutputClamped(clip, s.end, segs) }))
                .filter((s) => s.end - s.start > 0.02);
            if (spans.length) {
                inputs.push('-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000'); // note: sine plays at 1/8 volume by default
                g.push(`[${a}]volume=volume=0:enable='${between(spans)}'[am]`);
                g.push(`[${n}:a]volume=1.8,volume=volume=0:enable='lt(${between(spans)},1)',aformat=channel_layouts=stereo[bp]`);
                g.push(`[am][bp]amix=inputs=2:duration=first:dropout_transition=0,volume=2[ab]`);
                a = 'ab';
                n++;
            }
        }
        if (tm.replay > 0 && clip.replay) {
            const r = clip.replay;
            // read by itself: the replayed moment may start before the clip (after trimming it)
            inputs.push('-ss', f3(r.start), '-t', f3(r.end - r.start), '-i', input);
            g.push(`[${n++}:a]asetpts=PTS-STARTPTS,atempo=${Math.max(0.5, Math.min(2, r.speed)).toFixed(3)},aresample=48000,aformat=channel_layouts=stereo[arep]`);
            const mid = replayMidpoint(clip);
            if (mid === null) g.push(`[${a}][arep]concat=n=2:v=0:a=1[awr]`);
            else {
                // right after the moment: clip sound up to there, the replay, then the rest of the clip
                const at = snap(mid);
                g.push(`[${a}]asplit=2[am1][am2]`);
                g.push(`[am1]atrim=end=${f3(at)},asetpts=PTS-STARTPTS[ab1]`);
                g.push(`[am2]atrim=start=${f3(at)},asetpts=PTS-STARTPTS[ab2]`);
                g.push(`[ab1][arep][ab2]concat=n=3:v=0:a=1[awr]`);
            }
            a = 'awr';
        }
    } else {
        inputs.push('-f', 'lavfi', '-t', f3(tm.full), '-i', 'anullsrc=r=48000:cl=stereo');
        n = 1;
        a = '0:a';
    }
    g.push(`[${a}]apad=whole_dur=${f3(tm.full)}[apad]`);
    a = 'apad';

    // sound effects: each delayed to its moment and padded to full length so the mix level never jumps
    if (sfxFiles.length) {
        const vol = (style.sfxVolume ?? 0.8).toFixed(2);
        const labels: string[] = [];
        sfxFiles.forEach((s, i) => {
            inputs.push('-i', s.path);
            const ms = Math.max(0, Math.round(s.at * 1000));
            g.push(`[${n}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${ms}|${ms},volume=${vol},apad=whole_dur=${f3(tm.full)}[sx${i}]`);
            labels.push(`[sx${i}]`);
            n++;
        });
        g.push(`[${a}]${labels.join('')}amix=inputs=${labels.length + 1}:duration=first:dropout_transition=0,volume=${labels.length + 1}[asfx]`);
        a = 'asfx';
    }

    // background music: looped, and ducked under speech if asked
    if (musicPath && o.music) {
        inputs.push('-stream_loop', '-1', '-i', musicPath);
        g.push(`[${n}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${o.music.volume.toFixed(2)}[mus]`);
        if (o.music.duck) {
            g.push(`[${a}]asplit=2[voice][sc]`);
            g.push(`[mus][sc]sidechaincompress=threshold=0.02:ratio=12:attack=20:release=400[duck]`);
            g.push(`[voice][duck]amix=inputs=2:duration=first:dropout_transition=0,volume=2[amus]`);
        } else g.push(`[${a}][mus]amix=inputs=2:duration=first:dropout_transition=0,volume=2[amus]`);
        a = 'amus';
        n++;
    }
    return [...inputs, '-filter_complex', g.join(';'), '-map', `[${a}]`, '-t', f3(tm.full), ...AUDIO_ARGS, '-y', out];
}

/**
 * Builds the finished clip: removes cut parts, frames it (crop / speaker tracking / fit / facecam
 * split), zooms, shakes, captions, title, stickers, emoji, logo, progress bar, replay, freeze,
 * bleeps, sound effects and music. The clip is rendered as pieces in parallel and joined.
 */
// one render at a time, whoever asks (export queue, compilation...): renders share the engines
// and the frame rate setting, so two at once would spoil each other
let renderChain: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
    const run = renderChain.then(job);
    renderChain = run.catch(() => undefined);
    return run;
}
export function renderClip(o: RenderOptions): Promise<Blob> {
    return inTurn(async () => {
        o = await withFollow(o);
        return teaserLength(o.clip) && (await hasAudio(o.file)) ? renderWithTeaser(o) : renderClipNow(o);
    });
}

/** A clip with the follow layout that was never opened in the editor: find the eyes and mouth now. */
async function withFollow(o: RenderOptions): Promise<RenderOptions> {
    if (!followMissing(o.clip, o.style).length) return o;
    const url = URL.createObjectURL(o.file);
    try {
        // a long clip may need more than one go
        for (let i = 0; i < 4 && followMissing(o.clip, o.style).length; i++) o = { ...o, clip: { ...o.clip, ...(await followClip(url, o.clip, o.style)) } };
        return o;
    } catch {
        return o; // stays in the middle
    } finally {
        URL.revokeObjectURL(url);
    }
}

/** The hook-first opening as a clip of its own: the peak moment, ending on a rewind flash and whoosh. */
function teaserClip(clip: Clip, withSound: boolean): Clip {
    const t = clip.teaser!;
    const seg = segAt(clip, t.start);
    const inside = (x: number) => x >= t.start && x < t.end;
    return {
        ...clip,
        start: t.start,
        end: t.end,
        segs: [{ id: 'teaser', start: t.start, end: t.end, layout: seg?.layout, cropX: seg?.cropX, splitRatio: seg?.splitRatio }],
        cuts: [],
        splits: [],
        replay: undefined,
        freeze: undefined,
        hookTitle: undefined,
        teaser: undefined,
        transition: undefined,
        zooms: (clip.zooms ?? []).filter((z) => z.end > t.start && z.start < t.end),
        sfx: [...(clip.sfx ?? []).filter((x) => inside(x.t)), ...(withSound ? [{ t: Math.max(t.start, t.end - 0.4), kind: 'whoosh' as const }] : [])],
        shakes: [...(clip.shakes ?? []).filter((x) => inside(x.t)), { t: Math.max(t.start, t.end - 0.12), kind: 'flash' as const }],
        stickers: (clip.stickers ?? []).filter((st) => st.end > t.start && st.start < t.end)
    };
}

/** Hook-first: the peak moment first, then the whole clip as usual (rendered exactly as without it). */
async function renderWithTeaser(o: RenderOptions): Promise<Blob> {
    const teaserLen = teaserLength(o.clip);
    const share = Math.min(0.3, teaserLen / (teaserLen + outputDuration(o.clip)) + 0.05);
    const report = o.onProgress;
    const sound = true; // only used for videos with sound (see renderClip): both pieces then have a sound track
    // no progress bar in the opening (it would fill up in two seconds)
    const teaser = await renderClipNow({ ...o, clip: teaserClip(o.clip, sound), style: { ...o.style, progressBar: false }, onProgress: (r) => report(r * share) });
    const main = await renderClipNow({ ...o, onProgress: (r) => report(share + r * (1 - share) * 0.97) });
    const joined = await joinVideosNow([new Uint8Array(await teaser.arrayBuffer()), new Uint8Array(await main.arrayBuffer())]);
    report(1);
    return joined;
}

async function renderClipNow(o: RenderOptions): Promise<Blob> {
    const { clip, style } = o;
    const { W, H } = outputSize(style.aspect, o.quality);
    if (keptSegments(clip).length === 0) throw new Error('Everything in this clip is cut. Restore part of it in the timeline.');
    FPS = o.fps ?? 30;
    const tm = timing(clip);
    const hasSource = await hasAudio(o.file);
    const assets = await prepareAssets(o, W, H);

    // main part (+ freeze when there's no replay): first split where a part's framing changes,
    // then split long stretches so every processor core gets a piece
    // the freeze ending rides on the clip's last piece, unless the replay plays at the very end
    const mainLen = snap(tm.total + (tm.replay && replayMidpoint(clip) === null ? 0 : tm.freeze));
    const runs: { start: number; end: number; key: string }[] = [];
    let acc = 0;
    for (const sg of segmentsOf(clip)) {
        const key = `${sg.layout ?? style.layout}|${sg.cropX ?? style.cropX}|${sg.splitRatio ?? style.splitRatio}|${frameWindow(clip, styleAt(clip, style, sg.start), o.videoWidth, o.videoHeight, (sg.start + sg.end) / 2).cw.toFixed(1)}`;
        const len = sg.end - sg.start;
        const last = runs[runs.length - 1];
        if (last && last.key === key) last.end = acc + len;
        else runs.push({ start: acc, end: acc + len, key });
        acc += len;
    }
    runs[runs.length - 1].end = mainLen;
    const target = Math.max(4, mainLen / parallelism());
    const bounds: number[] = [0];
    for (const r of runs) {
        const n = Math.max(1, Math.floor((r.end - r.start) / target));
        for (let k = 1; k <= n; k++) {
            const b = snap(k === n ? r.end : r.start + ((r.end - r.start) * k) / n);
            if (b - bounds[bounds.length - 1] >= 1 / FPS) bounds.push(b);
        }
    }
    bounds[bounds.length - 1] = mainLen;
    // a replay right after the moment: the clip is cut there and the replay goes in between
    const mid = replayMidpoint(clip);
    const midAt = mid === null ? null : snap(mid);
    if (midAt !== null && !bounds.some((b) => Math.abs(b - midAt) < 1 / FPS)) {
        bounds.push(midAt);
        bounds.sort((a, b) => a - b);
    }
    const nParts = bounds.length - 1;
    const freezeOnPart = (i: number) => (!tm.replay || midAt !== null) && i === nParts - 1;
    const jobList: { kind: 'part' | 'replay'; i: number }[] = Array.from({ length: nParts }, (_, i) => ({ kind: 'part' as const, i }));
    if (tm.replay) jobList.push({ kind: 'replay', i: nParts });
    const engines = Math.max(1, Math.min(parallelism(), jobList.length));
    let finished = 0;

    const report = () => {
        let active = 0;
        for (let e = 0; e < engines; e++) {
            const pr = pool[e]?.progress ?? 0;
            if (pr < 1) active += pr;
        }
        o.onProgress(Math.min(0.95, ((finished + active) / jobList.length) * 0.9));
    };
    progressListener = report;

    const runJob = async (engine: number, make: (input: string) => string[], ass: string | null, out: string, seconds: number): Promise<Uint8Array> => {
        const { ff, input } = await mountOn(engine, o.file);
        engineAt(engine).progress = 0;
        engineAt(engine).expected = Math.max(0.5, seconds);
        // writeFile hands the bytes over to the engine (the buffer is moved, not copied), so give each engine its own copy
        for (const f of assets.files) await ff.writeFile(f.path, f.data.slice());
        if (ass !== null) await ff.writeFile('/subs.ass', new TextEncoder().encode(ass));
        const code = await ff.exec(make(input));
        if (code !== 0) throw new Error('Rendering failed. Try 720p, or turn off some effects, then try again.');
        const data = (await ff.readFile(out)) as Uint8Array<ArrayBuffer>;
        await ff.deleteFile(out);
        engineAt(engine).progress = 1;
        engineAt(engine).expected = 0;
        finished++;
        report();
        return data;
    };

    try {
        // a small job queue: each engine takes the next piece when it's free
        const parts: Uint8Array[] = new Array(jobList.length);
        let next = 0;
        await Promise.all(
            Array.from({ length: engines }, async (_, e) => {
                while (next < jobList.length) {
                    const job = jobList[next++];
                    if (job.kind === 'part') {
                        const i = job.i;
                        parts[i] = await runJob(e, (input) => videoPartCommand(o, input, bounds[i], bounds[i + 1], W, H, freezeOnPart(i), `/part_${i}.mp4`), shiftAss(assets.ass, bounds[i]), `/part_${i}.mp4`, bounds[i + 1] - bounds[i] + (freezeOnPart(i) ? tm.freeze : 0));
                    } else parts[job.i] = await runJob(e, (input) => replayCommand(o, input, W, H, '/replay.mp4'), null, '/replay.mp4', tm.replay + (midAt === null ? tm.freeze : 0));
                }
            })
        );

        // sound in one pass, then join everything on the first engine (no re-encoding)
        const { ff, input } = await mountOn(0, o.file);
        const sfx: { path: string; at: number }[] = [];
        for (const [i, s] of allSfx(clip).entries()) {
            let at = toOutput(clip, s.t);
            if (at === null) continue;
            if (midAt !== null && at >= midAt) at += tm.replay; // after a mid replay, sounds come that much later
            const path = `/sfx_${i}.wav`;
            await ff.writeFile(path, await sfxWav(s.kind));
            sfx.push({ path, at });
        }
        let musicPath: string | null = null;
        if (o.music?.blob) {
            musicPath = '/music.' + (o.music.name.split('.').pop() || 'mp3');
            await ff.writeFile(musicPath, new Uint8Array(await o.music.blob.arrayBuffer()));
        }
        const withAudio = hasSource || sfx.length > 0 || !!musicPath || !!o.needSound;
        if (withAudio) {
            const code = await ff.exec(audioCommand(o, input, '/audio.m4a', sfx, musicPath, hasSource));
            if (code !== 0) throw new Error('Could not process the sound. Try turning off the bleep, sound effects or music, then export again.');
        }
        const list: string[] = [];
        // join order: the clip's pieces, with the replay at the end or right after the moment
        const order = midAt === null ? parts.map((_, i) => i) : [...Array.from({ length: nParts }, (_, i) => i).filter((i) => bounds[i] < midAt - 0.001), nParts, ...Array.from({ length: nParts }, (_, i) => i).filter((i) => bounds[i] >= midAt - 0.001)];
        for (let k = 0; k < order.length; k++) {
            await ff.writeFile(`/join_${k}.mp4`, parts[order[k]]);
            list.push(`file '/join_${k}.mp4'`);
        }
        await ff.writeFile('/join.txt', new TextEncoder().encode(list.join('\n')));
        const out = '/out.mp4';
        const code = await ff.exec([
            '-f', 'concat', '-safe', '0', '-i', '/join.txt',
            ...(withAudio ? ['-i', '/audio.m4a', '-map', '0:v', '-map', '1:a'] : []),
            '-c', 'copy', '-t', f3(tm.full), '-movflags', '+faststart', '-y', out
        ]);
        for (let i = 0; i < parts.length; i++) await ff.deleteFile(`/join_${i}.mp4`).catch(() => {});
        for (const s of sfx) await ff.deleteFile(s.path).catch(() => {});
        if (musicPath) await ff.deleteFile(musicPath).catch(() => {});
        if (code !== 0) throw new Error('Could not join the video pieces. Please try again.');
        const data = (await ff.readFile(out)) as Uint8Array<ArrayBuffer>;
        await ff.deleteFile(out);
        if (withAudio) await ff.deleteFile('/audio.m4a').catch(() => {});
        o.onProgress(1);
        return new Blob([data], { type: 'video/mp4' });
    } finally {
        progressListener = null;
        for (let e = 0; e < pool.length; e++) if (pool[e]) pool[e]!.expected = 0;
        FPS = 30;
    }
}

/** Renders a title card (number + title) as a short video piece, for compilations. */
export function renderCard(png: Uint8Array, seconds: number, quality: Quality, withAudio: boolean): Promise<Uint8Array> {
    return inTurn(() => renderCardNow(png, seconds, quality, withAudio));
}
async function renderCardNow(png: Uint8Array, seconds: number, quality: Quality, withAudio: boolean): Promise<Uint8Array> {
    const ff = await getFFmpeg();
    await ff.writeFile('/card.png', png);
    const code = await ff.exec([
        '-loop', '1', '-t', f3(seconds), '-i', '/card.png',
        ...(withAudio ? ['-f', 'lavfi', '-t', f3(seconds), '-i', 'anullsrc=r=48000:cl=stereo'] : []),
        ...videoCodecArgs(quality, 30),
        ...(withAudio ? AUDIO_ARGS : []),
        '-t', f3(seconds), '-y', '/card.mp4'
    ]);
    if (code !== 0) throw new Error('Could not make the title card.');
    const data = (await ff.readFile('/card.mp4')) as Uint8Array;
    await ff.deleteFile('/card.mp4');
    return data;
}

/** Joins finished clips (and title cards) into one video without re-encoding. */
export function joinVideos(parts: Uint8Array[]): Promise<Blob> {
    return inTurn(() => joinVideosNow(parts));
}
async function joinVideosNow(parts: Uint8Array[]): Promise<Blob> {
    const ff = await getFFmpeg();
    const list: string[] = [];
    for (let i = 0; i < parts.length; i++) {
        await ff.writeFile(`/comp_${i}.mp4`, parts[i]);
        list.push(`file '/comp_${i}.mp4'`);
    }
    await ff.writeFile('/comp.txt', new TextEncoder().encode(list.join('\n')));
    const code = await ff.exec(['-f', 'concat', '-safe', '0', '-i', '/comp.txt', '-c', 'copy', '-movflags', '+faststart', '-y', '/comp.mp4']);
    for (let i = 0; i < parts.length; i++) await ff.deleteFile(`/comp_${i}.mp4`).catch(() => {});
    if (code !== 0) throw new Error('Could not join the clips.');
    const data = (await ff.readFile('/comp.mp4')) as Uint8Array<ArrayBuffer>;
    await ff.deleteFile('/comp.mp4');
    return new Blob([data], { type: 'video/mp4' });
}
