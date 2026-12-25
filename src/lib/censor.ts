// Swear filter for captions (and bleep timings for the audio).
import type { Word } from './types';

const ROOTS = ['fuck', 'shit', 'bitch', 'cunt', 'dick', 'cock', 'pussy', 'asshole', 'bastard', 'whore', 'slut', 'damn', 'piss', 'twat', 'wank', 'bollock', 'prick', 'nigg', 'fag', 'retard'];
const EXACT = new Set(['ass', 'arse', 'hell', 'crap', 'tits', 'dumbass', 'jackass', 'badass', 'smartass', 'fatass']);
/** innocent words that happen to contain one of the above ("cockpit", "wristwatch") */
const SAFE = /^(cock(pit|tail|roach|y$|ed$|ing$|ney|atoo|atiel|erel|le)|(pea|han|hitch|wood|shuttle|game|weather|stop|bab|pop|ad)cock|dick(ens|son|inson|ie)|(ben|rid)dick|benedick|prickl|pinprick|swank|snigger|nigg(le|ling|ard)|scunthorpe|retardant|(wrist|night|fort|art|dept|first|fast|short|sport)watch|pussy(cat|foot|willow)|pissarro|shiitake|shitake|fagin|fagott|leafage)/;

/** one bare word, letters only */
function swears(w: string): boolean {
    const s = w.toLowerCase();
    if (EXACT.has(s)) return true;
    return !SAFE.test(s) && ROOTS.some((r) => s.includes(r));
}

// "he'll" is "he" + "ll", never "hell"; "kick-ass" is "kick" + "ass"
const PARTS = /\p{L}+/gu;

export function isSwear(text: string): boolean {
    // the speech model often writes swears already starred out: "f***", "f**k", "s**t", "*****"
    const starred = text.toLowerCase().replace(/[^a-z*]/g, '');
    if (/\*/.test(starred) && /^[a-z]{0,2}\*{2,}[a-z]{0,4}$/.test(starred)) return true;
    return (text.match(PARTS) ?? []).some(swears);
}

/** "fucking" -> "f******" (keeps punctuation) */
export function censorText(text: string): string {
    return text.replace(PARTS, (m) => (swears(m) ? m[0] + '*'.repeat(Math.max(2, m.length - 1)) : m));
}

export function bleepSpans(words: Word[]): { start: number; end: number }[] {
    return words.filter((w) => isSwear(w.text)).map((w) => ({ start: w.start, end: Math.max(w.end, w.start + 0.15) }));
}
