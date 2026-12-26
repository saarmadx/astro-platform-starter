import { outputSize } from './geometry';
import { captionSpot } from './layouts';
import { censorText } from './censor';
import { assFontScale, getTemplate, perLine, TITLE_FONT, DEFAULT_SPEAKER_COLORS, type CaptionTemplate } from './templates';
import { replayLength, replayMidpoint } from './fx';
import { keptSegments, toOutput, toOutputClamped } from './timeline';
import type { Clip, Span, StyleSettings, Word } from './types';

export function wordsInRange(words: Word[], start: number, end: number): Word[] {
    return words.filter((w) => w.end > start && w.start < end);
}

/** A pause this long (seconds) always starts a new caption, so words never show long before they are said. */
const PAUSE = 0.9;

/** Group words into short caption lines, breaking early at punctuation and at pauses. */
export function groupWords<T extends Word & { afterPause?: boolean }>(words: T[], perLine: number): T[][] {
    const groups: T[][] = [];
    let cur: T[] = [];
    for (const w of words) {
        if (cur.length && w.afterPause) {
            groups.push(cur);
            cur = [];
        }
        cur.push(w);
        if (cur.length >= perLine || /[.!?,;:]$/.test(w.text)) {
            groups.push(cur);
            cur = [];
        }
    }
    if (cur.length) groups.push(cur);
    return groups;
}

/** When each caption group is on screen. */
export function groupTimes(groups: Word[][]): { start: number; end: number }[] {
    return groups.map((g, i) => {
        const next = groups[i + 1];
        const end = next ? Math.min(next[0].start, g[g.length - 1].end + 0.6) : g[g.length - 1].end + 0.4;
        return { start: g[0].start, end: Math.max(end, g[0].start + 0.2) };
    });
}

/** Shortest time a caption can be squeezed to when the one next to it is moved. */
const MIN_CAPTION = 0.2;

/**
 * Moves one caption earlier or later by `delta` seconds. It stays inside its own part of the video, and
 * the captions next to it are squeezed to make room, so they never overlap or disappear.
 * Returns the new word list, or null when this caption can't be moved (it runs across a cut).
 */
export function moveCaption(words: Word[], groups: DWord[][], i: number, delta: number, segs: Span[]): Word[] | null {
    const g = groups[i];
    if (!g?.length || !words[g[0].index] || !words[g[g.length - 1].index]) return null;
    const startOf = (x: DWord[]) => words[x[0].index].start;
    const endOf = (x: DWord[]) => words[x[x.length - 1].index].end;
    const partOf = (w: Word) => segs.findIndex((s) => (w.start + w.end) / 2 >= s.start && (w.start + w.end) / 2 <= s.end);
    const part = partOf(words[g[0].index]);
    const whole = (x?: DWord[]) => !!x && x.every((w) => words[w.index] && partOf(words[w.index]) === part);
    if (part < 0 || !whole(g)) return null;
    const seg = segs[part];
    const prev = groups[i - 1];
    const next = groups[i + 1];
    const s = startOf(g);
    const e = endOf(g);
    const lo = Math.min(s, Math.max(seg.start, prev ? (whole(prev) ? startOf(prev) + MIN_CAPTION : endOf(prev)) : 0));
    const hi = Math.max(e, Math.min(seg.end, next ? (whole(next) ? endOf(next) - MIN_CAPTION : startOf(next)) : Infinity));
    const d = Math.max(lo - s, Math.min(hi - e, delta));
    const out = [...words];
    for (const w of g) out[w.index] = { ...words[w.index], start: words[w.index].start + d, end: words[w.index].end + d };
    /** spread a neighbour's words over the time that is left for it */
    const squeeze = (x: DWord[], from: number, to: number) => {
        const a = startOf(x);
        const k = (to - from) / Math.max(0.01, endOf(x) - a);
        for (const w of x) out[w.index] = { ...words[w.index], start: from + (words[w.index].start - a) * k, end: from + (words[w.index].end - a) * k };
    };
    if (whole(prev) && endOf(prev) > s + d) squeeze(prev, startOf(prev), s + d);
    if (whole(next) && startOf(next) < e + d) squeeze(next, e + d, endOf(next));
    return out;
}

export const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

export function isKeyword(clip: Clip, w: Word) {
    const n = norm(w.text);
    return n.length > 0 && clip.keywords.some((k) => norm(k) === n);
}

export function speakerAt(speakers: { t: number; speaker: number }[] | undefined, t: number): number {
    if (!speakers?.length) return 0;
    let s = 0;
    for (const x of speakers) if (x.t <= t + 0.01) s = x.speaker;
    return s;
}

/** A caption word ready to draw: censored, coloured by speaker, flagged as keyword. */
export type DWord = Word & { kw: boolean; color: string; index: number; /** said after a pause (in the video itself, so the preview and the export agree) */ afterPause?: boolean };

/**
 * Words to caption for a clip. Cut parts are dropped. With output=true, times are moved
 * to where they land in the finished video (after cuts); otherwise they stay in source time.
 */
export function displayWords(words: Word[], clip: Clip, style: StyleSettings, speakers: { t: number; speaker: number }[] | undefined, output: boolean): DWord[] {
    const tpl = getTemplate(style.template);
    const colors = style.speakerColors ?? DEFAULT_SPEAKER_COLORS;
    const segs = keptSegments(clip);
    const out: DWord[] = [];
    let said = Infinity; // when the last shown word ended
    for (let index = 0; index < words.length; index++) {
        const w = words[index];
        if (!(w.end > clip.start && w.start < clip.end)) continue;
        const mid = (w.start + w.end) / 2;
        if (toOutput(clip, Math.min(Math.max(mid, clip.start), clip.end), segs) === null) continue;
        const spk = speakerAt(speakers, w.start);
        const color = spk > 0 ? colors[spk] ?? tpl.color : tpl.color;
        const text = style.censor && style.censor !== 'off' ? censorText(w.text) : w.text;
        const start = output ? toOutputClamped(clip, w.start, segs) : w.start;
        const end = output ? toOutputClamped(clip, w.end, segs) : w.end;
        out.push({ text, start, end: Math.max(end, start + 0.05), kw: style.keywordHighlight && isKeyword(clip, w), color, index, afterPause: w.start - said > PAUSE });
        said = w.end;
    }
    return out;
}

/** Emojis to show, with the time span of the caption group they belong to. */
export function emojiEvents(clip: Clip, groups: Word[][]): { emoji: string; start: number; end: number }[] {
    const times = groupTimes(groups);
    const out: { emoji: string; start: number; end: number }[] = [];
    const used = new Set<string>();
    groups.forEach((g, gi) => {
        for (const w of g) {
            const hit = clip.emojis.find((e) => norm(e.word) === norm(w.text));
            if (hit && !used.has(hit.word)) {
                used.add(hit.word);
                out.push({ emoji: hit.emoji, start: times[gi].start, end: times[gi].end });
                break;
            }
        }
    });
    return out;
}

export function displayText(t: CaptionTemplate, w: Word) {
    return t.uppercase ? w.text.toUpperCase() : w.text;
}

/** Vertical anchor of the caption block (fraction of output height). */
export function captionY(style: StyleSettings) {
    const { W, H } = outputSize(style.aspect, 1080);
    const spot = captionSpot(style, W, H);
    const base = spot !== null ? spot : style.layout === 'split' && style.position === 'middle' ? style.splitRatio ?? 0.4 : style.position === 'top' ? 0.2 : style.position === 'middle' ? 0.5 : 0.74;
    return Math.min(0.92, Math.max(0.08, base + (style.captionOffset ?? 0)));
}

export function captionSize(tpl: CaptionTemplate, style: StyleSettings, W: number) {
    return tpl.size * W * (style.aspect === '16:9' ? 0.6 : 1) * Math.min(1.6, Math.max(0.5, style.captionScale ?? 1));
}

// ---------- .ass subtitle export ----------

function assColor(hex: string, alpha = 0): string {
    const h = hex.replace('#', '');
    const a = alpha.toString(16).padStart(2, '0');
    return `&H${a}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}&`.toUpperCase();
}

function assTime(t: number): string {
    const s = Math.max(0, t);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = Math.floor(s % 60);
    const cs = Math.floor((s - Math.floor(s)) * 100);
    return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

const clean = (t: string) => t.replace(/[\\{}]/g, '').replace(/\n/g, ' ');

export function buildAss(words: Word[], clip: Clip, style: StyleSettings, W: number, H: number, speakers?: { t: number; speaker: number }[]): string {
    const t = getTemplate(style.template);
    const size = Math.round(captionSize(t, style, W));
    const outline = Math.round(t.outline * size);
    const y = Math.round(captionY(style) * H);
    const titleSize = Math.round(W * (style.aspect === '16:9' ? 0.04 : 0.062));
    const marginLR = Math.round(W * 0.08);
    const outlineCol = assColor(t.outlineColor ?? '#000000');
    const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,${t.font},${Math.round(size * assFontScale(t.font))},${assColor(t.color)},${assColor(t.color)},${t.tape ? assColor(t.tape) : outlineCol},${t.lineBox ? '&H55000000' : '&H80000000'},0,0,0,0,100,100,0,0,${t.lineBox ? 3 : 1},${t.lineBox ? Math.round(size * 0.25) : outline},${t.shadow ? Math.max(1, Math.round(size * 0.05)) : 0},5,${marginLR},${marginLR},0,1
Style: Title,${TITLE_FONT.font},${titleSize},&H00000000,&H00000000,&H00FFFFFF,&H00000000,0,0,0,0,100,100,0,0,3,${Math.round(titleSize * 0.35)},0,8,${Math.round(W * 0.1)},${Math.round(W * 0.1)},${Math.round(H * 0.07)},1
Style: Freeze,${TITLE_FONT.font},${Math.round(titleSize * 1.15)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,${Math.round(titleSize * 0.14)},2,5,${Math.round(W * 0.1)},${Math.round(W * 0.1)},0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
    const lines: string[] = [];

    // hook title and freeze text are drawn as image overlays (so emoji work), see renderClip

    const lang = clip.translation ? style.captionLang ?? 'original' : 'original';
    if (t.id !== 'none' && lang !== 'original' && clip.translation) {
        const segs = keptSegments(clip);
        const below = lang === 'both';
        const fsPx = size * (below ? 0.62 : 1);
        const fs = Math.round(fsPx * assFontScale(t.font));
        const ty = below ? y + Math.round(size * 1.25) : y;
        for (const l of clip.translation.lines) {
            const a = toOutputClamped(clip, l.start, segs);
            const b = toOutputClamped(clip, l.end, segs);
            if (b - a < 0.05) continue;
            const text = clean(t.uppercase ? l.text.toUpperCase() : l.text);
            const col = below ? `\\c${assColor(style.highlight)}` : '';
            lines.push(`Dialogue: 2,${assTime(a)},${assTime(b)},Cap,,0,0,0,,{\\an${below ? 8 : 5}\\pos(${Math.round(W / 2)},${ty})\\fs${fs}${col}\\bord${Math.max(2, Math.round(fsPx * 0.12))}}${text}`);
        }
    }

    if (t.id !== 'none' && lang !== 'translated') {
        const hl = assColor(style.highlight);
        const dw = displayWords(words, clip, style, speakers, true);
        const groups = groupWords(dw, perLine(style));
        const times = groupTimes(groups);
        const pos = `\\an5\\pos(${Math.round(W / 2)},${y})`;
        const scaleUp = Math.round((t.activeScale ?? 1.15) * 100);

        groups.forEach((group, gi) => {
            // tags every word of this caption gets (a \\r after a tagged word resets to the plain style)
            const tilt = t.tilt ? `\\frz${gi % 2 ? -t.tilt : t.tilt}` : '';
            const block = t.blockShadow ? `\\shad${Math.max(2, Math.round(size * 0.08))}\\4c${assColor(t.blockShadow)}\\4a&H00&` : '';
            // one event per spoken word so the highlight moves word by word
            const spans = group.map((w, wi) => ({ from: wi === 0 ? times[gi].start : w.start, to: wi + 1 < group.length ? group[wi + 1].start : times[gi].end }));
            spans.forEach((span, wi) => {
                if (span.to <= span.from) return;
                // copy = the red/cyan glitch copies: only size changes and hidden words, no colours
                const build = (copy: boolean) =>
                    group
                        .map((w, i) => {
                            const s = clean(displayText(t, w));
                            const active = i === wi && t.active !== 'none';
                            const spoken = t.fillSpoken && i <= wi;
                            const lit = (active && t.active === 'color') || spoken || (w.kw && !(active && t.active === 'box'));
                            let tags = copy ? '' : tilt + block;
                            if (t.reveal && i > wi) tags += '\\alpha&HFF&';
                            if (!copy) {
                                if (w.color !== t.color) tags += `\\c${assColor(w.color)}`;
                                if (lit) tags += `\\c${hl}`;
                                if (t.hollow) tags += lit || active ? `\\1a&H00&\\3c&H000000&` : `\\1a&HFF&\\3c${assColor(w.color)}`;
                                if (active && t.active === 'box') tags += `\\3c${hl}\\bord${Math.round(size * 0.28)}\\shad0${t.boxText ? `\\c${assColor(t.boxText)}` : ''}`;
                                if (active && t.active === 'underline') tags += `\\u1\\c${hl}`;
                            }
                            if (active && t.pop) tags += `\\fscx${scaleUp}\\fscy${scaleUp}\\t(0,110,\\fscx100\\fscy100)`;
                            else if (active && t.activeScale) tags += `\\fscx${scaleUp}\\fscy${scaleUp}`;
                            else if (w.kw && !active) tags += `\\fscx108\\fscy108`;
                            // settle: every word of a new caption starts bigger and shrinks to normal together
                            if (t.settle && wi === 0) {
                                const big = Math.round(t.settle * 100);
                                tags = `\\fscx${big}\\fscy${big}\\t(0,150,\\fscx100\\fscy100)` + tags;
                            }
                            if (copy) return tags ? `{${tags}}${s}{\\fscx100\\fscy100\\alpha&H50&}` : s;
                            return tags ? `{${tags}}${s}{\\r}` : s;
                        })
                        .join(' ');
                const text = build(false);
                if (t.rgbSplit) {
                    const off = Math.max(2, Math.round(size * 0.06));
                    for (const [dx, col] of [[-off, '#ff2050'], [off, '#20e0ff']] as const) {
                        lines.push(`Dialogue: 0,${assTime(span.from)},${assTime(span.to)},Cap,,0,0,0,,{\\an5\\pos(${Math.round(W / 2) + dx},${y})${tilt}\\c${assColor(col)}\\alpha&H50&\\bord0\\shad0}${build(true)}`);
                    }
                }
                if (t.glow) {
                    lines.push(`Dialogue: 0,${assTime(span.from)},${assTime(span.to)},Cap,,0,0,0,,{${pos}\\bord${Math.round(size * 0.18)}\\3c${assColor(t.glow)}\\blur${Math.round(size * 0.15)}\\shad0}${text.replace(/\\3c&H[0-9A-F]+&/g, '')}`);
                }
                lines.push(`Dialogue: 1,${assTime(span.from)},${assTime(span.to)},Cap,,0,0,0,,{${pos}${tilt}${block}}${text}`);
            });
        });
    }
    return header + lines.join('\n') + '\n';
}

// ---------- .srt export ----------

function srtTime(t: number) {
    // from whole milliseconds, so 0.9996 s becomes 1,000 = "01,000" and never "00,1000"
    const ms = Math.round(Math.max(0, t) * 1000);
    const p = (n: number, len = 2) => String(n).padStart(len, '0');
    return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
}

/** The captions as a file, timed like the exported video (shift = seconds of hook-first opening before the clip). */
export function buildSrt(words: Word[], clip: Clip, style: StyleSettings, speakers?: { t: number; speaker: number }[], shift = 0): string {
    const groups = groupWords(displayWords(words, clip, style, speakers, true), perLine(style));
    const times = groupTimes(groups);
    const own = groups.map((g, i) => ({ ...times[i], text: g.map((w) => w.text).join(' ') }));
    const lang = clip.translation ? style.captionLang ?? 'original' : 'original';
    const segs = keptSegments(clip);
    const translated = (lang === 'original' ? [] : clip.translation!.lines)
        .map((l) => ({ start: toOutputClamped(clip, l.start, segs), end: toOutputClamped(clip, l.end, segs), text: l.text }))
        .filter((l) => l.end - l.start >= 0.05);
    let lines = lang === 'translated' ? translated : own;
    if (lang === 'both') {
        // the translation goes under the caption it belongs to (the one it overlaps most)
        const under = own.map(() => [] as string[]);
        const alone: typeof own = [];
        for (const l of translated) {
            let best = -1;
            let most = 0;
            own.forEach((o, i) => {
                const both = Math.min(o.end, l.end) - Math.max(o.start, l.start);
                if (both > most) [best, most] = [i, both];
            });
            if (best < 0) alone.push(l);
            else under[best].push(l.text);
        }
        lines = [...own.map((o, i) => ({ ...o, text: [o.text, ...under[i]].join('\n') })), ...alone].sort((a, b) => a.start - b.start);
    }
    // an instant replay in the middle of the clip pushes everything after it back
    const mid = replayMidpoint(clip);
    const late = replayLength(clip);
    const at = (t: number, end = false) => shift + t + (mid !== null && (end ? t > mid + 0.001 : t >= mid - 0.001) ? late : 0);
    return lines
        .flatMap((l) => (mid !== null && l.start < mid - 0.05 && l.end > mid + 0.05 ? [{ ...l, end: mid }, { ...l, start: mid }] : [l]))
        .map((l, i) => `${i + 1}\n${srtTime(at(l.start))} --> ${srtTime(at(l.end, true))}\n${l.text}\n`)
        .join('\n');
}
