import path from 'node:path';
import { getConfig, type Config } from '../../config';
import { trimSilence } from '../../media/encode';
import { WORDS_PER_SECOND } from '../../prompts';
import type { HealthStatus, SpeechResult, TTSProvider } from '../types';

/** Kokoro voices worth using (grades from the Kokoro model card). */
export const VOICES: { id: string; label: string }[] = [
    { id: 'af_heart', label: 'Heart — US female, warm (best, A)' },
    { id: 'af_bella', label: 'Bella — US female, energetic (A-)' },
    { id: 'af_nicole', label: 'Nicole — US female, soft' },
    { id: 'am_michael', label: 'Michael — US male (C+)' },
    { id: 'am_fenrir', label: 'Fenrir — US male, deep (C+)' },
    { id: 'am_puck', label: 'Puck — US male, lively (C+)' },
    { id: 'bf_emma', label: 'Emma — UK female' },
    { id: 'bm_george', label: 'George — UK male (C)' },
    { id: 'bm_fable', label: 'Fable — UK male (C)' }
];

type KokoroInstance = { generate(text: string, o: { voice: string; speed: number }): Promise<{ audio: Float32Array; sampling_rate: number }> };
const g = globalThis as unknown as { __storyforgeKokoro?: Promise<KokoroInstance> };

/**
 * Free local narration with Kokoro (runs on the CPU, no Python needed).
 * The model (~330 MB at full quality) downloads automatically the first time.
 */
export class KokoroTTS implements TTSProvider {
    readonly name = 'kokoro';
    constructor(private cfg: Config['tts']) {}

    private load(): Promise<KokoroInstance> {
        g.__storyforgeKokoro ??= (async () => {
            // Keep the downloaded voice model in storage/cache so reinstalling packages doesn't re-download it.
            const { env } = await import('@huggingface/transformers');
            env.cacheDir = path.join(getConfig().storageDir, 'cache', 'models');
            const { KokoroTTS: K } = await import('kokoro-js');
            return (await K.from_pretrained(this.cfg.kokoroModel, { dtype: this.cfg.kokoroDtype, device: 'cpu' })) as unknown as KokoroInstance;
        })().catch((err) => {
            g.__storyforgeKokoro = undefined;
            throw new Error(`Could not load the Kokoro voice model (the first run downloads ~330 MB from huggingface.co — check your internet). ${(err as Error).message}`);
        });
        return g.__storyforgeKokoro;
    }

    async speak(text: string, opts: { voice: string; speed: number }): Promise<SpeechResult> {
        const tts = await this.load();
        const audio = await tts.generate(text, { voice: opts.voice, speed: opts.speed });
        return { samples: trimSilence(audio.audio, audio.sampling_rate), sampleRate: audio.sampling_rate };
    }

    async health(): Promise<HealthStatus> {
        try {
            await import('kokoro-js');
            return { name: 'Kokoro (voice)', ok: true, detail: g.__storyforgeKokoro ? 'Loaded' : 'Installed (voice model downloads on first use, ~330 MB)' };
        } catch {
            return { name: 'Kokoro (voice)', ok: false, detail: 'Not installed. Run: npm install' };
        }
    }
}

/** Practice-mode voice: a soft blip on every word, so you can hear the timing. */
export class MockTTS implements TTSProvider {
    readonly name = 'mock';
    async speak(text: string, opts: { voice: string; speed: number }): Promise<SpeechResult> {
        const sampleRate = 24000;
        const words = text.split(/\s+/).filter(Boolean);
        const dur = Math.max(0.6, words.length / (WORDS_PER_SECOND * opts.speed));
        const samples = new Float32Array(Math.round(dur * sampleRate));
        const step = dur / Math.max(1, words.length);
        words.forEach((_, i) => {
            const start = Math.round(i * step * sampleRate);
            const len = Math.round(0.07 * sampleRate);
            const f = 520 + (i % 3) * 90;
            for (let k = 0; k < len && start + k < samples.length; k++) samples[start + k] = 0.25 * Math.sin((2 * Math.PI * f * k) / sampleRate) * (1 - k / len);
        });
        return { samples, sampleRate };
    }
}
