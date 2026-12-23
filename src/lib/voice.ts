// Finds where someone is talking, even over loud game sound, with a tiny voice detector
// (Silero VAD, MIT licence, stored with the app in public/models/silero-vad).
// Runs in the caption worker. If it can't start, captions work as before without it.
import { AutoModel, env, Tensor } from '@huggingface/transformers';

type Vad = (inputs: Record<string, Tensor>) => Promise<{ output: Tensor; stateN: Tensor }>;
let vad: Vad | null | undefined;

async function load(): Promise<Vad | null> {
    if (vad !== undefined) return vad;
    const local = env.allowLocalModels;
    const path = env.localModelPath;
    try {
        env.allowLocalModels = true;
        env.localModelPath = '/models/';
        vad = (await AutoModel.from_pretrained('silero-vad', { config: { model_type: 'custom' }, dtype: 'fp32', device: 'wasm', local_files_only: true } as unknown as Parameters<typeof AutoModel.from_pretrained>[1])) as unknown as Vad;
    } catch (e) {
        console.warn('voice detector unavailable:', e instanceof Error ? e.message : e);
        vad = null;
    } finally {
        env.allowLocalModels = local;
        env.localModelPath = path;
    }
    return vad;
}

/** Seconds per value of `voiceTrack`. */
export const VOICE_STEP = 512 / 16000;

/** How sure it is that someone talks (0..1), every 32 ms of 16 kHz audio. Null if the detector can't run. */
export async function voiceTrack(audio: Float32Array): Promise<Float32Array | null> {
    const model = await load();
    if (!model) return null;
    try {
        const n = Math.floor(audio.length / 512);
        const out = new Float32Array(n);
        const sr = new Tensor('int64', [16000n], []);
        let state = new Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
        for (let i = 0; i < n; i++) {
            // each look also gets the 4 ms before it
            const input = new Float32Array(576);
            if (i) input.set(audio.subarray(i * 512 - 64, i * 512));
            input.set(audio.subarray(i * 512, (i + 1) * 512), 64);
            const r = await model({ input: new Tensor('float32', input, [1, 576]), sr, state });
            state = r.stateN;
            out[i] = (r.output.data as Float32Array)[0];
        }
        return out;
    } catch (e) {
        console.warn('voice detector stopped:', e instanceof Error ? e.message : e);
        vad = null;
        return null;
    }
}

/** 1 where someone talks: starts when it is sure, ends when it clearly stops; blips are ignored, short breaths are bridged. */
export function voiceMask(track: Float32Array): Uint8Array {
    const n = track.length;
    const mask = new Uint8Array(n);
    let on = false;
    for (let i = 0; i < n; i++) {
        on = on ? track[i] > 0.3 : track[i] > 0.5;
        mask[i] = on ? 1 : 0;
    }
    const runs = (value: number, max: number, set: number) => {
        for (let i = 0; i < n; ) {
            let j = i;
            while (j < n && mask[j] === mask[i]) j++;
            if (mask[i] === value && j - i <= max && i > 0 && j < n) mask.fill(set, i, j);
            i = j;
        }
    };
    runs(0, 9, 1); // breaths up to 0.3 s
    runs(1, 6, 0); // blips up to 0.2 s
    return mask;
}

/** Talking (0.7 s or more) that no word covers: [start, end] in seconds. */
export function uncovered(mask: Uint8Array, words: { text: string; start: number; end: number }[], from = 0, to = mask.length * VOICE_STEP): [number, number][] {
    const left = mask.slice();
    const a = Math.max(0, Math.round(from / VOICE_STEP));
    const b = Math.min(left.length, Math.round(to / VOICE_STEP));
    for (const w of words) {
        // a word the model stretched over seconds of talking doesn't count as captions for all of it
        const end = Math.min(w.end, w.start + 0.45 + 0.09 * w.text.trim().length);
        left.fill(0, Math.max(0, Math.floor((w.start - 0.25) / VOICE_STEP)), Math.min(left.length, Math.ceil((end + 0.25) / VOICE_STEP)));
    }
    const out: [number, number][] = [];
    for (let i = a; i < b; ) {
        if (!left[i]) {
            i++;
            continue;
        }
        let j = i;
        while (j < b && left[j]) j++;
        out.push([i * VOICE_STEP, j * VOICE_STEP]);
        i = j;
    }
    // parts of the same sentence belong together, unless a word sits between them
    const joined: [number, number][] = [];
    for (const [x, y] of out) {
        const last = joined[joined.length - 1];
        if (last && x - last[1] < 0.6 && !words.some((w) => w.start > last[1] - 0.25 && w.start < x)) last[1] = y;
        else joined.push([x, y]);
    }
    return joined.filter(([x, y]) => y - x >= 0.7);
}
