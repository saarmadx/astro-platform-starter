import type { Word } from '../types';
import { OUT_H, OUT_W } from './camera';

/**
 * Word-by-word captions as an ASS subtitle file (burned in by FFmpeg/libass):
 * big bold uppercase text in the lower third, 1–3 words at a time, the spoken word highlighted in yellow.
 */

const HIGHLIGHT = '&H0000D7FF&'; // yellow (#FFD700) in ASS &HBBGGRR order
const MAX_WORDS = 3;

function ts(sec: number): string {
    const cs = Math.max(0, Math.round(sec * 100));
    const h = Math.floor(cs / 360000);
    const m = Math.floor((cs % 360000) / 6000);
    const s = Math.floor((cs % 6000) / 100);
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}

/** Text safe for ASS: strip override braces/backslashes, uppercase. */
function clean(word: string): string {
    return word.replace(/[{}\\]/g, '').toUpperCase();
}

/** Group words into short caption chunks, breaking at punctuation and pauses. */
export function chunkWords(words: Word[]): Word[][] {
    const chunks: Word[][] = [];
    let cur: Word[] = [];
    words.forEach((w, i) => {
        cur.push(w);
        const next = words[i + 1];
        const pause = next ? next.start - w.end > 0.35 : true;
        if (cur.length >= MAX_WORDS || /[.!?,;:…]$/.test(w.word) || pause) {
            chunks.push(cur);
            cur = [];
        }
    });
    if (cur.length) chunks.push(cur);
    return chunks;
}

export function buildASS(words: Word[], font: string): string {
    const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${OUT_W}
PlayResY: ${OUT_H}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Caption,${font},92,&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,1,0,1,7,4,2,70,70,560,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
    const lines: string[] = [];
    for (const chunk of chunkWords(words)) {
        chunk.forEach((w, i) => {
            const start = w.start;
            // Keep the chunk on screen until the next word in it starts (or this word ends).
            const end = i < chunk.length - 1 ? chunk[i + 1].start : Math.max(w.end, w.start + 0.25);
            const text = chunk.map((x, j) => (j === i ? `{\\c${HIGHLIGHT}\\fscx108\\fscy108}${clean(x.word)}{\\r}` : clean(x.word))).join(' ');
            // A tiny "pop" when a new chunk appears.
            const pop = i === 0 ? '{\\fscx85\\fscy85\\t(0,80,\\fscx100\\fscy100)}' : '';
            lines.push(`Dialogue: 0,${ts(start)},${ts(end)},Caption,,0,0,0,,${pop}${text}`);
        });
    }
    return header + lines.join('\n') + '\n';
}
