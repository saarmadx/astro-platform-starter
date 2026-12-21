// One-click auto placement for the optional effects.
import { keptSegments, segmentsOf } from './timeline';
import type { AudioEvent, Clip, PipSettings, SfxKind, Span, Zoom } from './types';

const inside = (clip: Clip, t: number) => t > clip.start + 0.3 && t < clip.end - 0.2;

/** Booms on laughs/chat spikes, whooshes on zooms. */
export function autoSfx(clip: Clip, events: AudioEvent[]): { t: number; kind: SfxKind }[] {
    const out: { t: number; kind: SfxKind }[] = [];
    for (const e of events) if ((e.type === 'reaction' || e.type === 'chat') && inside(clip, e.start)) out.push({ t: Math.max(clip.start, e.start - 0.15), kind: 'boom' });
    for (const z of clip.zooms ?? []) if (!z.face && inside(clip, z.start)) out.push({ t: Math.max(clip.start, z.start - 0.2), kind: 'whoosh' });
    // keep them at least 1.5s apart
    const sorted = out.sort((a, b) => a.t - b.t);
    return sorted.filter((s, i) => i === 0 || s.t - sorted[i - 1].t > 1.5).slice(0, 12);
}

/** Shakes on the loudest moments, with a flash on the biggest. */
export function autoShakes(clip: Clip, events: AudioEvent[]): { t: number; kind: 'shake' | 'flash' | 'both' }[] {
    const loud = events.filter((e) => (e.type === 'loud' || e.type === 'reaction') && inside(clip, e.start)).sort((a, b) => b.strength - a.strength).slice(0, 4);
    return loud.map((e, i) => ({ t: e.start, kind: i === 0 ? ('both' as const) : ('shake' as const) })).sort((a, b) => a.t - b.t);
}

/** Replay the build-up to the biggest laugh (or the last few seconds) in slow motion. */
export function autoReplay(clip: Clip, events: AudioEvent[]): { start: number; end: number; speed: number } {
    const best = events.filter((e) => (e.type === 'reaction' || e.type === 'chat') && inside(clip, e.start)).sort((a, b) => b.strength - a.strength)[0];
    const segs = keptSegments(clip);
    const lastEnd = segs.length ? segs[segs.length - 1].end : clip.end;
    const peak = best ? best.start : lastEnd - 0.5;
    return { start: Math.max(clip.start, peak - 2.4), end: Math.min(clip.end, peak + 0.4), speed: 0.6 };
}

/** Length of the replay part in the finished video. */
export function replayLength(clip: Clip): number {
    const r = clip.replay;
    return r && r.end > r.start ? (r.end - r.start) / r.speed : 0;
}

export const PIP_DEFAULT: PipSettings = { corner: 'tl', size: 0.36, shape: 'circle' };

/** Source times where one part ends and the next begins. */
export function cutTimes(clip: Clip): number[] {
    return segmentsOf(clip).slice(1).map((s) => s.start);
}

/** Shakes and flashes, including the ones the transition adds at every cut. */
export function allShakes(clip: Clip): NonNullable<Clip['shakes']> {
    const base = clip.shakes ?? [];
    const tr = clip.transition;
    if (!tr || (tr.kind !== 'flash' && tr.kind !== 'shake')) return base;
    return [...base, ...cutTimes(clip).map((t) => ({ t, kind: tr.kind as 'flash' | 'shake' }))];
}

/** Zooms, including the quick punch-in a "zoom" transition adds at every cut. */
export function allZooms(clip: Clip): Zoom[] {
    const base = clip.zooms ?? [];
    if (clip.transition?.kind !== 'zoom') return base;
    const segs = segmentsOf(clip);
    const punches = segs.slice(1).map((s) => ({ start: s.start, end: Math.min(s.end, s.start + 0.3), scale: 1.2 }));
    // a punch wins over a longer zoom that covers the same moment
    return [...punches, ...base];
}

/** Sound effects, including the transition sound at every cut. */
export function allSfx(clip: Clip): { t: number; kind: SfxKind }[] {
    const base = clip.sfx ?? [];
    const snd = clip.transition?.sound;
    if (!snd) return base;
    return [...base, ...cutTimes(clip).map((t) => ({ t, kind: snd }))].sort((a, b) => a.t - b.t);
}

/** Length of the hook-first opening in the finished video (0 when off). */
export function teaserLength(clip: Clip): number {
    const t = clip.teaser;
    return t && t.end - t.start >= 0.5 ? t.end - t.start : 0;
}

/**
 * The best moment of the clip for a hook-first opening: the biggest laugh, chat spike or loud
 * reaction (not in the first seconds, which the viewer sees anyway), about 2 seconds around its start.
 */
export function autoTeaser(clip: Clip, events: AudioEvent[], words: { start: number; end: number; text: string }[] = []): { start: number; end: number } {
    const segs = keptSegments(clip);
    const kept = (t: number) => segs.find((s) => t >= s.start && t < s.end);
    const late = (t: number) => t > clip.start + 3 && t < clip.end - 0.5;
    const rank = (e: AudioEvent) => (e.type === 'chat' ? 3 : e.type === 'game' ? 2.5 : e.type === 'reaction' ? 2 : e.type === 'loud' ? 1.5 : e.type === 'hype' ? 1.2 : 0) * (1 + e.strength / 10);
    const best = events.filter((e) => late(e.start) && kept(e.start)).sort((a, b) => rank(b) - rank(a))[0];
    // nothing heard: the last third of the clip, where the payoff usually is
    let peak = best ? best.start : clip.start + (clip.end - clip.start) * 0.7;
    if (!best && words.length) {
        const w = words.filter((x) => x.start > clip.start + (clip.end - clip.start) * 0.5 && x.end < clip.end && /!/.test(x.text))[0];
        if (w) peak = w.start;
    }
    const seg = kept(peak) ?? segs[segs.length - 1];
    // a little of the setup before the peak and the reaction after it, inside one kept part
    let start = Math.max(seg.start, peak - 0.9);
    let end = Math.min(seg.end, start + 2.2);
    if (end - start < 1.2) start = Math.max(seg.start, end - 2.2);
    // begin on a word, so it doesn't start mid-syllable
    const w = words.find((x) => x.start >= start && x.start < start + 0.4);
    if (w && end - w.start >= 1) start = w.start;
    return { start, end };
}

/** An opening of about `len` seconds starting at t, kept inside the part (no cut-out footage in it). */
export function teaserAt(clip: Clip, t: number, len: number): { start: number; end: number } {
    const segs = keptSegments(clip);
    const seg = segs.find((s) => t >= s.start && t < s.end) ?? segs.find((s) => s.start > t) ?? segs[segs.length - 1];
    let start = Math.max(seg.start, Math.min(t, seg.end - 1));
    const end = Math.min(seg.end, start + len);
    if (end - start < 1) start = Math.max(seg.start, end - 1);
    return { start, end };
}

/** Where a "right after the moment" replay goes in the finished clip (seconds), or null for the usual end. */
export function replayMidpoint(clip: Clip): number | null {
    const r = clip.replay;
    if (!r || r.at !== 'moment' || !(r.end > r.start)) return null;
    const segs = keptSegments(clip);
    let acc = 0;
    for (const s of segs) {
        if (r.end >= s.start && r.end <= s.end) {
            const p = acc + (r.end - s.start);
            const total = segs.reduce((a, x) => a + x.end - x.start, 0);
            return p > 0.5 && p < total - 0.5 ? p : null;
        }
        acc += s.end - s.start;
    }
    return null;
}
