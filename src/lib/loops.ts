// The speech model sometimes gets stuck repeating a word or phrase ("okay okay okay…").
type W = { text: string; start: number; end: number };

const normWord = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

// phrases the speech model loops when it hears music or noise but no one talking
const STOCK_LOOP = /^(thank you|thanks for watching|thank you for watching|you|bye|please subscribe|subscribe|i'm sorry|so|oh)$/;

/**
 * Repeats that can't be real speech are cut down to two copies; real chants ("no no no no") stay.
 * With dropStuck, a sentence the model got badly stuck on is dropped completely, so the caller can
 * listen to that stretch again (there is usually other talking under it).
 */
export function cutLoops<T extends W>(input: T[], dropStuck = false): T[] {
    let words = input;
    // collapse repeated phrases of 1 to 24 words occurring 3+ times in a row
    for (let n = 1; n <= 24; n++) {
        const out: T[] = [];
        let i = 0;
        while (i < words.length) {
            const phrase = words.slice(i, i + n).map((w) => normWord(w.text)).join(' ');
            let reps = 1;
            if (phrase && i + n <= words.length) {
                while (i + (reps + 1) * n <= words.length && words.slice(i + reps * n, i + (reps + 1) * n).map((w) => normWord(w.text)).join(' ') === phrase) reps++;
            }
            // A real chant ("NO NO NO NO", "go go go go") is kept. Only a loop that can't be real speech is
            // cut to two copies: the model's stock filler ("Thank you." over music), words squeezed into
            // almost no time, or the same phrase looping on and on.
            const run = words.slice(i, i + reps * n);
            const perWord = (run[run.length - 1]?.end - run[0]?.start) / Math.max(1, run.length);
            // single words chanted ("no no no no") and short two-word chants ("let's go" x4) are kept
            const glitch = reps >= 3 && (STOCK_LOOP.test(phrase) || perWord < 0.12 || reps * n >= 16 || n >= 3 || (n === 2 && reps >= 5));
            if (glitch) {
                const stuck = n >= 3 && reps * n >= 16;
                if (!(dropStuck && stuck)) out.push(...words.slice(i, i + 2 * n)); // keep two copies, like natural speech
                i += reps * n;
            } else {
                out.push(words[i]);
                i++;
            }
        }
        words = out;
    }
    return words;
}
