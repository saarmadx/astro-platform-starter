import { describe, expect, it } from 'vitest';
import { buildASS, chunkWords } from './media/captions';
import { encodeWAV, trimSilence } from './media/encode';
import { OUT_FPS, zoompanExpr } from './media/camera';
import { clipFrames } from './providers/video/workflows';
import { buildTimeline, estimateWordTimings } from './timeline';
import type { Shot } from './types';

const shot = (narration: string, extra: Partial<Shot> = {}): Shot => ({
    id: Math.random().toString(36).slice(2),
    narration,
    visual: 'v',
    action: '',
    camera: 'push-in',
    durationSec: 2,
    characterIds: [],
    keyframes: [],
    clips: [],
    sfx: 'none',
    ...extra
});

describe('estimateWordTimings', () => {
    it('spans the whole line in order, longer words take longer', () => {
        const w = estimateWordTimings('Your heart beats incredibly fast.', 2);
        expect(w[0].start).toBe(0);
        expect(w.at(-1)!.end).toBeCloseTo(2, 2);
        for (let i = 1; i < w.length; i++) expect(w[i].start).toBeCloseTo(w[i - 1].end, 3);
        expect(w[3].end - w[3].start).toBeGreaterThan(w[0].end - w[0].start);
    });
});

describe('buildTimeline', () => {
    it('places shots back to back using narration length, frame-exact', () => {
        const shots = [
            shot('One two three.', { voice: { path: 'a.wav', durationSec: 1.5, words: [], text: 'One two three.', voiceId: 'x', speed: 1 } }),
            shot('Hi.', { voice: { path: 'b.wav', durationSec: 0.4, words: [{ word: 'Hi.', start: 0, end: 0.4 }], text: 'Hi.', voiceId: 'x', speed: 1 } })
        ];
        const t = buildTimeline(shots);
        expect(t.shots[0].start).toBe(0);
        expect(t.shots[0].frames).toBe(Math.round((1.5 + 0.12) * OUT_FPS));
        expect(t.shots[1].start).toBeCloseTo(t.shots[0].frames / OUT_FPS, 5);
        expect(t.shots[1].duration).toBeCloseTo(1.2 + 0.6, 1); // minimum shot + end hold
        expect(t.words.at(-1)).toMatchObject({ word: 'Hi.', start: t.shots[1].start });
        expect(t.total).toBeCloseTo(t.shots[1].start + t.shots[1].duration, 5);
    });
});

describe('captions', () => {
    it('chunks at punctuation and max 3 words', () => {
        const words = estimateWordTimings('This is wild. Your bones are stronger than steel', 3);
        expect(chunkWords(words).map((c) => c.map((w) => w.word).join(' '))).toEqual(['This is wild.', 'Your bones are', 'stronger than steel']);
    });
    it('writes one event per word with the current word highlighted', () => {
        const ass = buildASS(estimateWordTimings('Look {closer} now', 1.5), 'Arial Black');
        const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
        expect(events).toHaveLength(3);
        expect(events[0]).toMatch(/^Dialogue: 0,0:00:00\.00,/);
        expect(events[1]).toContain(String.raw`{\c&H0000D7FF&\fscx108\fscy108}CLOSER{\r}`);
        expect(ass).toContain('Style: Caption,Arial Black,92');
        expect(ass).not.toContain('{closer}');
    });
});

describe('audio helpers', () => {
    it('trims silence and writes a valid WAV header', () => {
        const s = new Float32Array(24000);
        for (let i = 6000; i < 12000; i++) s[i] = 0.5;
        const t = trimSilence(s, 24000);
        expect(t.length).toBeLessThan(8000);
        const wav = encodeWAV(t, 24000);
        expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
        expect(wav.readUInt32LE(24)).toBe(24000);
        expect(wav.length).toBe(44 + t.length * 2);
    });
});

describe('video helpers', () => {
    it('uses 8n+1 frames, capped by the max clip length', () => {
        expect(clipFrames(2, 24, 5)).toBe(49);
        expect((clipFrames(3.3, 24, 5) - 1) % 8).toBe(0);
        expect(clipFrames(20, 24, 5)).toBe(121);
    });
    it('has a camera expression for every move', () => {
        for (const m of ['push-in', 'pull-out', 'orbit', 'macro', 'cutaway', 'pan', 'tilt', 'tracking', 'static'] as const) {
            const e = zoompanExpr(m, 90);
            expect(e.z && e.x && e.y).toBeTruthy();
        }
    });
});
