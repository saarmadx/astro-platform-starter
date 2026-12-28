// Timeline maths. A clip is a list of parts ("segments") of the source video, played one after
// another. Times on the timeline are sequence times (the finished video); effects are stored in
// source time and mapped back and forth.
import type { Clip, Layout, Seg, Span, StyleSettings, Word } from './types';

let idCounter = 0;
export const newSegId = () => `sg${Date.now().toString(36)}${(idCounter++).toString(36)}`;

/** Older projects describe a clip with start/end + cut ranges: turn that into parts. */
function legacySegments(clip: Clip): Seg[] {
    const cuts = (clip.cuts ?? [])
        .map((c) => ({ start: Math.max(clip.start, c.start), end: Math.min(clip.end, c.end) }))
        .filter((c) => c.end - c.start > 0.02)
        .sort((a, b) => a.start - b.start);
    const kept: Span[] = [];
    let t = clip.start;
    for (const c of cuts) {
        if (c.start > t) kept.push({ start: t, end: c.start });
        t = Math.max(t, c.end);
    }
    if (clip.end > t) kept.push({ start: t, end: clip.end });
    // honour split points too, so each piece becomes its own part
    const splits = [...(clip.splits ?? [])].sort((a, b) => a - b);
    const out: Seg[] = [];
    for (const k of kept) {
        let s = k.start;
        for (const sp of splits) {
            if (sp > s + 0.05 && sp < k.end - 0.05) {
                out.push({ id: newSegId(), start: s, end: sp });
                s = sp;
            }
        }
        out.push({ id: newSegId(), start: s, end: k.end });
    }
    return out.filter((s) => s.end - s.start > 0.05);
}

/** The parts of the clip, in order. */
export function segmentsOf(clip: Clip): Seg[] {
    if (clip.segs?.length) return [...clip.segs].sort((a, b) => a.start - b.start);
    return legacySegments(clip);
}

/** Kept pieces of the clip, in source time, in order. */
export function keptSegments(clip: Clip): Span[] {
    return segmentsOf(clip).map((s) => ({ start: s.start, end: s.end }));
}

/** A clip rebuilt from a list of parts (start/end follow the parts; old-style cuts are dropped). */
export function withSegs(clip: Clip, segs: Seg[]): Partial<Clip> {
    const sorted = [...segs].filter((s) => s.end - s.start > 0.05).sort((a, b) => a.start - b.start);
    if (!sorted.length) return {};
    return { segs: sorted, start: sorted[0].start, end: sorted[sorted.length - 1].end, cuts: [], splits: [] };
}

/** New start and end for a clip: parts outside are dropped, the first and last part reach the new edges. */
export function trimTo(clip: Clip, start: number, end: number): Partial<Clip> {
    const inside = segmentsOf(clip).filter((s) => s.end > start + 0.05 && s.start < end - 0.05).map((s) => ({ ...s, start: Math.max(s.start, start), end: Math.min(s.end, end) }));
    if (!inside.length) return withSegs(clip, [{ ...segmentsOf(clip)[0], id: newSegId(), start, end }]);
    inside[0].start = start;
    inside[inside.length - 1].end = end;
    return withSegs(clip, inside);
}

/** Make sure a clip uses the parts model (used when an older clip is opened in the editor). */
export function ensureSegs(clip: Clip): Clip {
    if (clip.segs?.length) return clip;
    return { ...clip, ...withSegs(clip, legacySegments(clip)) };
}

export function outputDuration(clip: Clip): number {
    return keptSegments(clip).reduce((a, s) => a + s.end - s.start, 0);
}

/** Source time -> time in the finished video (null when that moment was cut). */
export function toOutput(clip: Clip, t: number, segs = keptSegments(clip)): number | null {
    let acc = 0;
    for (const s of segs) {
        if (t < s.start) return null;
        if (t <= s.end) return acc + (t - s.start);
        acc += s.end - s.start;
    }
    return null;
}

/** Like toOutput, but snaps a cut moment to the next kept moment. */
export function toOutputClamped(clip: Clip, t: number, segs = keptSegments(clip)): number {
    let acc = 0;
    for (const s of segs) {
        if (t <= s.start) return acc;
        if (t <= s.end) return acc + (t - s.start);
        acc += s.end - s.start;
    }
    return acc;
}

/** Time in the finished video -> source time. */
export function toSource(clip: Clip, out: number, segs = keptSegments(clip)): number {
    let acc = 0;
    for (const s of segs) {
        const len = s.end - s.start;
        if (out <= acc + len) return s.start + Math.max(0, out - acc);
        acc += len;
    }
    return segs.length ? segs[segs.length - 1].end : clip.end;
}

/** If t falls between two parts (a cut), the source time where playback should continue (else t). */
export function skipCut(clip: Clip, t: number): number {
    const segs = keptSegments(clip);
    for (let i = 0; i < segs.length; i++) {
        if (t < segs[i].start) return i === 0 ? t : segs[i].start;
        if (t < segs[i].end) return t;
    }
    return t;
}

export function isCut(clip: Clip, t: number): boolean {
    if (t < clip.start || t > clip.end) return false;
    return !keptSegments(clip).some((s) => t >= s.start && t < s.end);
}

/** The part playing at source time t (or the nearest one). */
export function segAt(clip: Clip, t: number): Seg | undefined {
    const segs = segmentsOf(clip);
    return segs.find((s) => t >= s.start && t < s.end) ?? segs.find((s) => t < s.start) ?? segs[segs.length - 1];
}

/** Framing at source time t: a part can override the project's layout. */
export function styleAt(clip: Clip, style: StyleSettings, t: number): StyleSettings {
    const s = segAt(clip, t);
    if (!s || (!s.layout && s.cropX === undefined && s.splitRatio === undefined)) return style;
    return { ...style, layout: (s.layout ?? style.layout) as Layout, cropX: s.cropX ?? style.cropX, splitRatio: s.splitRatio ?? style.splitRatio };
}

/**
 * Gaps between words longer than `minGap` (keeping a little breathing room), for jump cuts. Captions don't
 * hold laughs, screams or game action, so stretches where one of the `events` happens always stay.
 */
export function silenceCuts(clip: Clip, words: Word[], events: Span[] = [], minGap = 0.7, pad = 0.15): Span[] {
    const inside = words.filter((w) => w.end > clip.start && w.start < clip.end).sort((a, b) => a.start - b.start);
    if (!inside.length) return []; // nobody talks: the clip is about something else
    const cuts: Span[] = [];
    let prevEnd = clip.start;
    for (const w of inside) {
        if (w.start - prevEnd > minGap) cuts.push({ start: prevEnd + pad, end: w.start - pad });
        prevEnd = Math.max(prevEnd, w.end);
    }
    if (clip.end - prevEnd > minGap + 0.5) cuts.push({ start: prevEnd + pad + 0.4, end: clip.end });
    let left = cuts;
    for (const e of events) {
        const from = e.start - 0.2;
        const to = e.end + 0.3;
        left = left.flatMap((c) => (to <= c.start || from >= c.end ? [c] : [{ start: c.start, end: from }, { start: to, end: c.end }].filter((x) => x.end > x.start)));
    }
    return left.filter((c) => c.end - c.start > 0.2);
}

/** Removes source ranges from the parts (keeping each part's layout), e.g. for jump cuts. */
export function removeRanges(segs: Seg[], ranges: Span[]): Seg[] {
    let out = segs;
    for (const r of ranges) {
        const next: Seg[] = [];
        for (const s of out) {
            if (r.end <= s.start || r.start >= s.end) next.push(s);
            else {
                if (r.start > s.start + 0.05) next.push({ ...s, end: r.start });
                if (r.end < s.end - 0.05) next.push({ ...s, id: newSegId(), start: r.end });
            }
        }
        out = next;
    }
    return out;
}

/** Merge overlapping spans. */
export function mergeSpans(spans: Span[]): Span[] {
    const s = [...spans].sort((a, b) => a.start - b.start);
    const out: Span[] = [];
    for (const x of s) {
        const last = out[out.length - 1];
        if (last && x.start <= last.end + 0.01) last.end = Math.max(last.end, x.end);
        else out.push({ ...x });
    }
    return out;
}

/**
 * Splits a long clip into a series (Part 1, Part 2...). Each cut lands in a pause between words
 * close to an even split. Every part but the last ends on "Part N in the next video 👇".
 */
export function splitIntoParts(clip: Clip, words: Word[], n: number): Clip[] {
    const segs = segmentsOf(clip);
    const total = outputDuration(clip);
    if (n < 2 || total / n < 5) return [clip];
    // pauses between words, in finished-video time, with how good a cut they make
    const inside = words.filter((w) => w.end > clip.start && w.start < clip.end).sort((a, b) => a.start - b.start);
    const gaps: { at: number; score: number }[] = [];
    for (let i = 0; i + 1 < inside.length; i++) {
        const a = toOutput(clip, inside[i].end, keptSegments(clip));
        const b = toOutput(clip, inside[i + 1].start, keptSegments(clip));
        if (a === null || b === null || b < a) continue;
        const sentence = /[.!?…]$/.test(inside[i].text.trim()) ? 1 : 0;
        gaps.push({ at: (a + b) / 2, score: (b - a) + sentence });
    }
    const cuts: number[] = [];
    for (let k = 1; k < n; k++) {
        const target = (total * k) / n;
        // the best pause within 20% of the part length of the even split, else the even split itself
        const near = gaps.filter((g) => Math.abs(g.at - target) < (total / n) * 0.2);
        const pick = near.sort((x, y) => y.score - Math.abs(y.at - target) / 10 - (x.score - Math.abs(x.at - target) / 10))[0];
        cuts.push(pick ? pick.at : target);
    }
    const bounds = [0, ...cuts, total];
    const parts: Clip[] = [];
    for (let k = 0; k < n; k++) {
        const o0 = bounds[k];
        const o1 = bounds[k + 1];
        // the source pieces that make up [o0, o1) of the finished video
        const own: Seg[] = [];
        let acc = 0;
        for (const s of segs) {
            const len = s.end - s.start;
            const a = Math.max(o0, acc);
            const b = Math.min(o1, acc + len);
            if (b - a > 0.05) own.push({ ...s, id: newSegId(), start: s.start + (a - acc), end: s.start + (b - acc) });
            acc += len;
        }
        if (!own.length) continue;
        const start = own[0].start;
        const end = own[own.length - 1].end;
        const has = (t: number) => own.some((s) => t >= s.start && t < s.end);
        const last = k === n - 1;
        parts.push({
            ...clip,
            id: `${clip.id}-p${k + 1}-${Date.now().toString(36)}`,
            title: `${clip.title} (Part ${k + 1})`,
            start,
            end,
            segs: own,
            cuts: [],
            splits: [],
            hookTitle: k === 0 ? clip.hookTitle : { text: `Part ${k + 1}`, seconds: 2 },
            freeze: last ? clip.freeze : { seconds: 1.5, text: `Part ${k + 2} in the next video 👇` },
            replay: last && clip.replay && has(clip.replay.start) ? clip.replay : undefined,
            teaser: clip.teaser && has(clip.teaser.start) && has(clip.teaser.end - 0.01) ? clip.teaser : undefined,
            zooms: (clip.zooms ?? []).filter((z) => has(z.start)),
            sfx: (clip.sfx ?? []).filter((x) => has(x.t)),
            shakes: (clip.shakes ?? []).filter((x) => has(x.t)),
            stickers: (clip.stickers ?? []).filter((st) => has(st.start)),
            looks: (clip.looks ?? []).flatMap((l) => {
                const from = Math.max(l.start, start);
                const to = Math.min(l.end, end);
                return to - from > 0.05 ? [{ ...l, start: from, end: to }] : [];
            }),
            markers: (clip.markers ?? []).filter((m) => has(m)),
            translation: clip.translation
        });
    }
    return parts.length > 1 ? parts : [clip];
}
