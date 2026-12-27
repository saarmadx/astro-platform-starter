// "Words to know": names and special words the speech model can't know (a streamer's name,
// "Lambo", "Los Santos"...). After the captions are made, words that sound and look like one of
// them are replaced by the right spelling, keeping their timing.
import type { Transcript, Word } from './types';
import { sentencesOf } from './localAsr';

const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** A rough "sounds like" key: spellings that sound the same get the same key. */
export function soundKey(s: string): string {
    let k = letters(s)
        .replace(/ph/g, 'f')
        .replace(/ck|q|c(?=[aou])|c$/g, 'k')
        .replace(/c/g, 's')
        .replace(/z/g, 's')
        .replace(/x/g, 'ks')
        .replace(/gh/g, 'g')
        .replace(/wr/g, 'r')
        .replace(/kn/g, 'n')
        .replace(/dg/g, 'j')
        .replace(/th/g, 't')
        .replace(/v/g, 'f')
        .replace(/y/g, 'i');
    // a final "e" is silent (senate ~ cenat); a final vowel sound counts (lambo is not lamb)
    if (k.length > 3) k = k.replace(/e$/, '');
    const endsVowel = /[aeiou]$/.test(k);
    // vowels only matter at the start; doubled letters sound like one
    k = k.slice(0, 1) + k.slice(1).replace(/[aeiou]/g, '');
    return k.replace(/(.)\1+/g, '$1') + (endsVowel ? '~' : '');
}

function distance(a: string, b: string): number {
    const m = a.length;
    const n = b.length;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
        const cur = [i];
        for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = cur;
    }
    return prev[n];
}
const similar = (a: string, b: string) => 1 - distance(a, b) / Math.max(a.length, b.length, 1);

/** The list as typed: one name or phrase per line or comma. */
export function parseVocab(text: string): string[] {
    return [...new Set(text.split(/[\n,;]+/).map((t) => t.trim()).filter((t) => letters(t).length >= 3))].slice(0, 200);
}

/**
 * Replaces misheard versions of the words to know. A stretch of 1 to (words in the term + 1)
 * transcript words is replaced when it both looks and sounds like the term.
 * Returns the new words and how many were fixed.
 */
export function applyVocab(words: Word[], terms: string[]): { words: Word[]; fixed: number } {
    if (!terms.length) return { words, fixed: 0 };
    const list = terms
        .map((t) => ({ text: t, flat: letters(t), key: soundKey(t), n: t.split(/\s+/).length }))
        .filter((t) => t.flat.length >= 3)
        .sort((a, b) => b.flat.length - a.flat.length); // longer names first
    const out: Word[] = [];
    let fixed = 0;
    for (let i = 0; i < words.length; ) {
        let done = false;
        for (const t of list) {
            // the same number of words, one fewer or one more ("burn peanut", "lam bo", "los san tos")
            for (const span of [t.n, t.n + 1, t.n - 1, t.n + 2]) {
                if (span < 1 || i + span > words.length) continue;
                const run = words.slice(i, i + span);
                // never join words across a pause: they belong to different sentences
                if (run.some((w, k) => k > 0 && w.start - run[k - 1].end > 0.6)) continue;
                // "Linnell's": compare without the 's and put it back after
                const poss = /['’]s[.,!?;:…]*$/i.test(run[run.length - 1].text) && !/['’]s$/i.test(t.text) ? "'s" : '';
                const flat = letters(run.map((w) => w.text).join('').replace(/['’]s([.,!?;:…]*)$/i, '$1'));
                if (!flat) continue;
                if (flat === t.flat) {
                    // already right apart from spacing/case: just use the right spelling
                    if (run.map((w) => w.text).join(' ').replace(/[^\p{L}\p{N} ]/gu, '') === t.text) break;
                } else {
                    const look = similar(flat, t.flat);
                    const sound = soundKey(flat) === t.key ? 1 : similar(soundKey(flat), t.key);
                    // short names need to sound exactly alike, longer ones a little less
                    // the stretch must start with the term's first sound ("to Los Santos" keeps "to")
                    if (soundKey(run[0].text)[0] !== t.key[0]) continue;
                    const ok = sound === 1 ? look >= 0.5 : t.flat.length > 4 && look >= 0.72 && sound >= 0.8;
                    if (!ok || Math.abs(flat.length - t.flat.length) > Math.max(2, t.flat.length * 0.35)) continue;
                }
                const trail = (run[run.length - 1].text.match(/[.,!?;:…]+$/) ?? [''])[0];
                out.push({ text: t.text + poss + trail, start: run[0].start, end: run[run.length - 1].end });
                fixed++;
                i += span;
                done = true;
                break;
            }
            if (done) break;
        }
        if (!done) out.push(words[i++]);
    }
    return { words: out, fixed };
}

/** A transcript with the words to know spelled right (unchanged if there is nothing to fix). */
export function fixTranscript(t: Transcript, vocabText: string | undefined): Transcript {
    const terms = parseVocab(vocabText ?? '');
    if (!terms.length) return t;
    const r = applyVocab(t.words, terms);
    return r.fixed ? { ...t, words: r.words, segments: sentencesOf({ ...t, words: r.words }) } : t;
}
