// New captions for a project that may have been edited while they were being made: words you fixed or
// moved in the meantime win over the new ones, and so does a shift of all captions.
import { sentencesOf } from './localAsr';
import type { Transcript, Word } from './types';

/** All words `by` seconds later (or earlier). */
export function shiftTranscript(t: Transcript, by: number): Transcript {
    if (!by) return t;
    const move = <T extends { start: number; end: number }>(x: T): T => ({ ...x, start: Math.max(0, x.start + by), end: Math.max(0.05, x.end + by) });
    return { ...t, words: t.words.map(move), segments: t.segments.map(move) };
}

const keyOf = (w: Word, shift = 0) => `${w.text}|${(w.start - shift).toFixed(2)}|${(w.end - shift).toFixed(2)}`;

/**
 * `before`: the transcript when the work began, `now`: as it is at this moment, `fresh`: the new one.
 * `shift`: seconds all captions were moved since the work began.
 */
export function mergeRecaption(before: Transcript | undefined, now: Transcript | undefined, fresh: Transcript, shift = 0): Transcript {
    if (!before || !now || now.words === before.words) return fresh;
    const had = new Set(before.words.map((w) => keyOf(w)));
    const has = new Set(now.words.map((w) => keyOf(w, shift)));
    const mine = now.words.filter((w) => !had.has(keyOf(w, shift)));
    // the stretches that were changed: where new words are now, and where the replaced ones were
    const spans = [...mine, ...before.words.filter((w) => !has.has(keyOf(w))).map((w) => ({ start: w.start + shift, end: w.end + shift }))]
        .map((w) => ({ start: w.start, end: w.end }))
        .sort((a, b) => a.start - b.start);
    const changed: { start: number; end: number }[] = [];
    for (const s of spans) {
        const last = changed[changed.length - 1];
        if (last && s.start <= last.end + 0.05) last.end = Math.max(last.end, s.end);
        else changed.push({ ...s });
    }
    const inside = (w: Word) =>
        changed.some((s) => {
            const both = Math.min(w.end, s.end) - Math.max(w.start, s.start);
            return both > 0.3 * Math.max(0.05, w.end - w.start);
        });
    const moved = shift ? fresh.words.map((w) => ({ ...w, start: Math.max(0, w.start + shift), end: Math.max(0.05, w.end + shift) })) : fresh.words;
    const words = [...moved.filter((w) => !inside(w)), ...now.words.filter(inside)].sort((a, b) => a.start - b.start);
    return { ...fresh, words, segments: sentencesOf({ words, segments: shiftTranscript(fresh, shift).segments }) };
}
