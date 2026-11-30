import { OUT_FPS } from './media/camera';
import type { Shot, Word } from './types';

/**
 * Estimate when each word is spoken inside a line, from word length (longer words take longer,
 * punctuation adds a short pause). Good enough for word-by-word caption highlighting.
 */
export function estimateWordTimings(text: string, durationSec: number): Word[] {
    const words = text.split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const weight = (w: string) => w.replace(/[^\p{L}\p{N}]/gu, '').length + 2 + (/[,;:]$/.test(w) ? 3 : /[.!?…]$/.test(w) ? 5 : 0);
    const weights = words.map(weight);
    const total = weights.reduce((a, b) => a + b, 0);
    let t = 0;
    return words.map((word, i) => {
        const len = (weights[i] / total) * durationSec;
        const out = { word, start: round(t), end: round(t + len) };
        t += len;
        return out;
    });
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** Pause after each line, and extra hold on the final shot so the payoff lands. */
export const LINE_GAP = 0.12;
export const END_HOLD = 0.6;
export const MIN_SHOT = 1.2;

export interface TimedShot {
    shot: Shot;
    index: number;
    start: number;
    duration: number;
    /** Frames at OUT_FPS — durations are frame-exact so audio and video stay in sync. */
    frames: number;
}

/** Lay shots end to end: each lasts as long as its narration line (plus a short gap). */
export function buildTimeline(shots: Shot[]): { shots: TimedShot[]; total: number; words: Word[] } {
    let frameCursor = 0;
    const timed: TimedShot[] = [];
    const words: Word[] = [];
    shots.forEach((shot, index) => {
        const spoken = shot.voice?.durationSec ?? shot.durationSec;
        let dur = Math.max(MIN_SHOT, spoken + LINE_GAP);
        if (index === shots.length - 1) dur += END_HOLD;
        const frames = Math.round(dur * OUT_FPS);
        const start = frameCursor / OUT_FPS;
        timed.push({ shot, index, start, duration: frames / OUT_FPS, frames });
        const lineWords = shot.voice?.words ?? estimateWordTimings(shot.narration, shot.durationSec);
        for (const w of lineWords) words.push({ word: w.word, start: round(start + w.start), end: round(start + w.end) });
        frameCursor += frames;
    });
    return { shots: timed, total: frameCursor / OUT_FPS, words };
}
