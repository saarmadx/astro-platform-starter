import { appFetch } from './appServer';
import { ENERGY_STEP, loudness } from './audio';
import { cleanWords, decode16k, NEEDS_F16, segmentsFromWords, speechBusy, STUCK, takeTurn, transcribeChunk, usingGpu } from './localAsr';
import { CHUNK_SECONDS, extractAudioChunks, extractAudioRanges } from './video';
import type { AsrQuality, AudioEvent, Clip, Project, Transcript, Word } from './types';

export type LocalResume = { words: Word[]; db: number[] | null; nextChunk: number };

function headers(accessCode: string): Record<string, string> {
    return accessCode ? { 'x-access-code': accessCode } : {};
}

async function readError(res: Response): Promise<string> {
    try {
        const data = await res.json();
        return data.error ?? `Request failed (${res.status})`;
    } catch {
        return `Request failed (${res.status})`;
    }
}

export async function transcribeVideo(
    file: File,
    duration: number,
    accessCode: string,
    onStatus: (label: string, ratio: number) => void,
    engine: { asr: 'local' | 'openai'; language: string; quality: AsrQuality } = { asr: 'local', language: 'english', quality: 'fast' },
    resume?: LocalResume,
    onChunkDone?: (state: LocalResume) => void,
    isCancelled: () => boolean = () => false
): Promise<Transcript> {
    if (engine.asr === 'local') return transcribeLocally(file, duration, onStatus, engine.language, engine.quality, resume, onChunkDone, isCancelled);
    // this service costs money: stop as soon as nobody wants the captions any more
    const stopIfCancelled = () => {
        if (isCancelled()) throw new Error('cancelled');
    };
    const PAD = 3; // the pieces overlap by 3s, so no word is cut in half
    const chunks = await extractAudioChunks(file, duration, (r) => onStatus('Extracting audio', r), CHUNK_SECONDS, PAD, false, isCancelled);
    const result: Transcript = { language: 'unknown', words: [], segments: [], energy: { step: ENERGY_STEP, db: [] } };
    for (let i = 0; i < chunks.length; i++) {
        stopIfCancelled();
        if ((await decode16k(chunks[i].blob)).length < 1600) continue; // the sound ended before the picture
        const own = { from: i * CHUNK_SECONDS, to: (i + 1) * CHUNK_SECONDS }; // the stretch this piece is responsible for
        try {
            // pad or trim so each chunk lines up exactly with its time offset
            const db = await loudness(chunks[i].blob);
            const skip = Math.round((own.from - chunks[i].offset) / ENERGY_STEP); // overlap at the start
            const expected = Math.round(own.from / ENERGY_STEP) - result.energy!.db.length;
            for (let k = 0; k < expected; k++) result.energy!.db.push(-90);
            result.energy!.db.push(...db.slice(skip, skip + Math.round(CHUNK_SECONDS / ENERGY_STEP)));
        } catch {
            result.energy = undefined; // loudness is a bonus signal; carry on without it
        }
        stopIfCancelled();
        onStatus(`Transcribing part ${i + 1} of ${chunks.length}`, i / chunks.length);
        const form = new FormData();
        form.append('file', new File([chunks[i].blob], `chunk_${i}.mp3`, { type: 'audio/mpeg' }));
        form.append('language', engine.language);
        const res = await appFetch('/api/transcribe', { method: 'POST', body: form, headers: headers(accessCode) });
        if (!res.ok) throw new Error(await readError(res));
        const part = (await res.json()) as Transcript;
        const off = chunks[i].offset;
        if (result.language === 'unknown') result.language = part.language;
        if (result.energy && result.energy.db.length === 0) result.energy = undefined;
        result.words.push(...ownWords(part.words.map((w) => ({ ...w, start: w.start + off, end: w.end + off })), own, i === chunks.length - 1));
    }
    result.segments = segmentsFromWords(result.words);
    onStatus('Transcribed', 1);
    return result;
}

/** Words whose middle falls in the piece's own stretch (the overlap belongs to the neighbour). */
const ownWords = (words: Word[], own: { from: number; to: number }, last: boolean) =>
    words.filter((w) => {
        const mid = (w.start + w.end) / 2;
        return mid >= own.from && (mid < own.to || last);
    });

/** Free: Whisper runs in this browser. Slower than OpenAI, but costs nothing. */
async function transcribeLocally(
    file: File,
    duration: number,
    onStatus: (label: string, ratio: number) => void,
    language: string,
    quality: AsrQuality,
    resume?: LocalResume,
    onChunkDone?: (state: LocalResume) => void,
    isCancelled: () => boolean = () => false
): Promise<Transcript> {
    const stopIfCancelled = () => {
        if (isCancelled()) throw new Error('cancelled');
    };
    const STEP = 120;
    const PAD = 3; // each piece overlaps its neighbours by 3s so no word is cut in half at a boundary
    const chunks = await extractAudioChunks(file, duration, (r) => onStatus('Extracting audio', r * 0.15), STEP, PAD, true, isCancelled);
    stopIfCancelled();
    const first = resume && resume.nextChunk < chunks.length ? resume.nextChunk : 0;
    const result: Transcript = {
        language,
        words: first ? [...resume!.words] : [],
        segments: [],
        energy: first ? (resume!.db ? { step: ENERGY_STEP, db: [...resume!.db] } : undefined) : { step: ENERGY_STEP, db: [] }
    };
    const started = Date.now();
    for (let i = first; i < chunks.length; i++) {
        stopIfCancelled();
        const audio = await decode16k(chunks[i].blob);
        if (audio.length < 1600) {
            // the sound ended before the picture: nothing to hear here
            onChunkDone?.({ words: result.words, db: result.energy ? result.energy.db : null, nextChunk: i + 1 });
            continue;
        }
        const own = { from: i * STEP, to: (i + 1) * STEP }; // the stretch this piece is responsible for
        try {
            const db = await loudness(chunks[i].blob);
            const skip = Math.round((own.from - chunks[i].offset) / ENERGY_STEP); // overlap at the start
            const keep = db.slice(skip, skip + Math.round(STEP / ENERGY_STEP));
            const expected = Math.round(own.from / ENERGY_STEP) - result.energy!.db.length;
            for (let k = 0; k < expected; k++) result.energy!.db.push(-90);
            result.energy!.db.push(...keep);
        } catch {
            result.energy = undefined;
        }
        const ratio = 0.15 + (0.85 * i) / chunks.length;
        let label = `Making captions (free, on your PC): part ${i + 1} of ${chunks.length}`;
        if (usingGpu === true) label += ' · using your graphics card';
        if (usingGpu === false) label += ' · using your processor (slower)';
        if (i > first) {
            const perChunk = (Date.now() - started) / (i - first);
            const mins = Math.ceil((perChunk * (chunks.length - i)) / 60000);
            label += ` · about ${mins} min left`;
        }
        onStatus(label, ratio);
        let words: Word[] = [];
        for (let attempt = 0; attempt < 2; attempt++) {
            const done = await takeTurn(isCancelled);
            try {
                stopIfCancelled();
                words = await transcribeChunk(audio, chunks[i].offset, language, quality, (loaded, total) => {
                    if (total <= 0) return;
                    if (loaded >= total * 0.999) onStatus('Getting the speech model ready (can take a minute)', ratio);
                    else onStatus(`Downloading the free speech model, first time only (${Math.round(loaded / 1048576)} of ${Math.round(total / 1048576)} MB)`, ratio);
                });
                break;
            } catch (e) {
                const msg = (e as Error).message;
                // "Best" can't run on this PC or got stuck: carry on with "Accurate"
                if (quality === 'best' && (msg === NEEDS_F16 || msg === STUCK) && attempt === 0) {
                    quality = 'accurate';
                    onStatus('“Best” is too heavy for this PC, switching to “Accurate” captions', ratio);
                    continue;
                }
                if (msg === STUCK) throw new Error('Captioning stopped responding. Try a faster caption setting (Accurate, Balanced or Fastest).');
                throw e;
            } finally {
                done();
            }
        }
        result.words.push(...ownWords(words, own, i === chunks.length - 1));
        onChunkDone?.({ words: result.words, db: result.energy ? result.energy.db : null, nextChunk: i + 1 });
    }
    result.words = cleanWords(result.words);
    result.segments = segmentsFromWords(result.words);
    onStatus('Captions ready', 1);
    return result;
}

/** The stretches of video the clips use (plus room to trim or extend), merged and sorted. */
export function clipRanges(clips: Clip[], duration: number, margin = 8): { start: number; end: number }[] {
    const spans = clips
        .map((c) => ({ start: Math.max(0, c.start - margin), end: Math.min(duration, c.end + margin) }))
        .sort((a, b) => a.start - b.start);
    const out: { start: number; end: number }[] = [];
    for (const s of spans) {
        const last = out[out.length - 1];
        if (last && s.start <= last.end + 2) last.end = Math.max(last.end, s.end);
        else out.push({ ...s });
    }
    return out;
}

/**
 * Free Accurate captions for only some stretches (the clips), merged into the transcript:
 * words inside those stretches are replaced, everything else is kept. Much faster than
 * re-captioning a whole long video.
 */
export async function recaptionRanges(
    file: File,
    transcript: Transcript,
    ranges: { start: number; end: number }[],
    language: string,
    onStatus: (label: string, ratio: number) => void,
    isCancelled: () => boolean = () => false,
    quality: 'accurate' | 'best' = 'accurate'
): Promise<Transcript> {
    let name = quality === 'best' ? 'Best' : 'Accurate';
    const pieces = await extractAudioRanges(file, ranges, (r) => onStatus(`Extracting audio of the clips (${Math.min(ranges.length, Math.floor(r * ranges.length) + 1)} of ${ranges.length})`, r * 0.1));
    const fresh: Word[] = [];
    const total = ranges.reduce((a, r) => a + r.end - r.start, 0);
    let done = 0;
    if (speechBusy()) onStatus('Waiting for a moment: another video is being captioned, this one is next', 0.1);
    const giveBack = await takeTurn(isCancelled);
    try {
        for (let i = 0; i < pieces.length; i++) {
            if (isCancelled()) throw new Error('cancelled');
            const len = ranges[i].end - ranges[i].start;
            onStatus(`Making ${name} captions for the clips: ${Math.round((done / total) * 100)}%${usingGpu === true ? ' · using your graphics card' : usingGpu === false ? ' · using your processor' : ''}`, 0.1 + (0.9 * done) / total);
            const audio = await decode16k(pieces[i].blob);
            const hear = () =>
                transcribeChunk(audio, pieces[i].offset, language, quality, (loaded, tot) => {
                    if (tot > 0 && loaded < tot * 0.999) onStatus(`Downloading the ${name} speech model, first time only (${Math.round(loaded / 1048576)} of ${Math.round(tot / 1048576)} MB)`, 0.1);
                });
            const words = await hear()
                .catch((e: Error) => {
                    // "Best" can't run on this PC or got stuck: carry on with "Accurate"
                    if (quality !== 'best' || (e.message !== NEEDS_F16 && e.message !== STUCK)) throw e;
                    quality = 'accurate';
                    name = 'Accurate';
                    onStatus('“Best” is too heavy for this PC, switching to “Accurate” captions', 0.1);
                    return hear();
                })
                .catch((e: Error) => {
                    throw e.message === STUCK ? new Error('The speech model stopped responding. Your captions were not changed. Restart Ocean Flow and try again.') : e;
                });
            fresh.push(...words.filter((w) => w.start >= ranges[i].start && w.start < ranges[i].end));
            done += len;
        }
    } finally {
        giveBack();
    }
    const inside = (t: number) => ranges.some((r) => t >= r.start && t < r.end);
    const words = cleanWords([...transcript.words.filter((w) => !inside(w.start)), ...fresh]);
    onStatus('Captions ready', 1);
    return { ...transcript, words, segments: segmentsFromWords(words) };
}

export async function findClips(
    transcript: Transcript,
    /** everything noticed in the sound, the chat and the picture */
    events: AudioEvent[],
    options: Project['options'],
    accessCode: string
): Promise<Clip[]> {
    const res = await appFetch('/api/highlights', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers(accessCode) },
        body: JSON.stringify({ segments: transcript.segments, events, duration: transcript.segments.at(-1)?.end ?? 0, ...options })
    });
    if (!res.ok) throw new Error(await readError(res));
    const data = (await res.json()) as { clips: Omit<Clip, 'id'>[] };
    return data.clips.map((c, i) => ({
        ...c,
        keywords: c.keywords ?? [],
        emojis: c.emojis ?? [],
        id: `clip-${i}-${Math.round(c.start)}`
    }));
}
