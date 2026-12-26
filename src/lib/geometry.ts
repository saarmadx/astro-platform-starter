import { composition, hasPosition } from './layouts';
import type { Aspect, Clip, StyleSettings, TrackPoint } from './types';

export function outputSize(aspect: Aspect, shortSide: number): { W: number; H: number } {
    const even = (n: number) => Math.round(n / 2) * 2;
    if (aspect === '9:16') return { W: shortSide, H: even((shortSide * 16) / 9) };
    if (aspect === '16:9') return { W: even((shortSide * 16) / 9), H: shortSide };
    return { W: shortSide, H: shortSide };
}

export function aspectRatio(aspect: Aspect): number {
    return aspect === '9:16' ? 9 / 16 : aspect === '16:9' ? 16 / 9 : 1;
}

/** Largest window of the output's aspect ratio that fits inside the source video. */
export function cropWindow(vw: number, vh: number, aspect: Aspect) {
    const ar = aspectRatio(aspect);
    const cw = Math.min(vw, vh * ar);
    const ch = Math.min(vh, vw / ar);
    return { cw, ch, y: (vh - ch) / 2 };
}

/** Converts a face centre (fraction of source width) to a crop position (0 = left, 1 = right). */
export function faceToPos(faceX: number, vw: number, vh: number, aspect: Aspect): number {
    const { cw } = cropWindow(vw, vh, aspect);
    if (vw - cw < 1) return 0.5;
    return Math.min(1, Math.max(0, (faceX * vw - cw / 2) / (vw - cw)));
}

/** Width of the gameplay window in the source for the current layout (the part the crop slides across). */
export function gameWindowWidth(style: StyleSettings, vw: number, vh: number): number {
    if (style.layout === 'split') {
        // the gameplay sits under the facecam: its window has the shape of the lower part of the output
        const ar = aspectRatio(style.aspect);
        const lower = ar / (1 - (style.splitRatio ?? 0.4));
        return Math.min(vw, vh * lower);
    }
    const { W, H } = outputSize(style.aspect, 1080);
    const game = composition(style, W, H, vw, vh)?.panels.find((p) => p.kind === 'game')?.box;
    if (game) return Math.min(vw, (vh * game.w) / game.h);
    return cropWindow(vw, vh, style.aspect).cw;
}

export type PathPoint = { t: number; x: number; y?: number };

/** how much of the window's width the face fills, and how far the camera may go in */
const CLOSENESS = { wide: null, medium: { face: 0.42, max: 2.2 }, close: { face: 0.62, max: 3 } };

/** The part of the source a full-screen layout shows at time t (its size; cropPath says where it is).
 *  The follow layout goes closer in the parts where the face is small. */
export function frameWindow(clip: Clip, style: StyleSettings, vw: number, vh: number, t: number): { cw: number; ch: number } {
    const { cw, ch } = cropWindow(vw, vh, style.aspect);
    const near = CLOSENESS[style.followSize ?? 'medium'];
    if (style.layout !== 'auto' || !near || !clip.track?.length || !clip.trackFor?.length || clip.trackKind === 'action') return { cw, ch };
    const away = ([a, b]: [number, number]) => Math.max(0, a - t, t - b);
    const part = clip.trackFor.reduce((best, s) => (away(s) < away(best) ? s : best));
    const face = faceSize(clip.track, part) ?? faceSize(clip.track);
    // a clicked point has no size
    let z = face ? (near.face * cw) / (face * vw) : near.max * 0.75;
    // a face at the bottom of the frame (a facecam in the corner): closer, so it comes above the captions
    const low = faceLow(clip.track, part);
    if (low !== undefined && low < 1) z = Math.max(z, Math.min((0.42 * ch) / ((1 - low) * vh), face ? (0.75 * cw) / (face * vw) : Infinity));
    z = Math.min(near.max, Math.max(1, z));
    return { cw: cw / z, ch: ch / z };
}

/** How low in the frame the face usually is in a part (0..1). */
const faceLow = (track: TrackPoint[], part: [number, number]) => measured(track, 'y', part, 0.5);
/** How wide the face is in a part: from the bigger ones, so the camera never gets too close. */
const faceSize = (track: TrackPoint[], part?: [number, number]) => measured(track, 's', part, 0.75);

const sizes = new WeakMap<TrackPoint[], Map<string, number | undefined>>();
/** The middle (or higher: `rank`) value of a part of the track, remembered. */
function measured(track: TrackPoint[], what: 's' | 'y', part: [number, number] | undefined, rank: number): number | undefined {
    const known = sizes.get(track) ?? new Map<string, number | undefined>();
    sizes.set(track, known);
    const key = `${what}${part?.join() ?? ''}`;
    if (!known.has(key)) {
        const all = track.flatMap((p) => (p[what] && (!part || (p.t >= part[0] - 0.01 && p.t <= part[1] + 0.01)) ? [p[what]!] : [])).sort((a, b) => a - b);
        known.set(key, all[Math.floor(all.length * rank)]);
    }
    return known.get(key);
}

/**
 * The camera's way through one stretch: small movements of the head are ignored, bigger ones pull the
 * camera along, softly (it starts moving a little before the head does).
 */
function steady(pts: TrackPoint[], w: number, h: number): TrackPoint[] {
    const middle = (k: 'x' | 'y') => pts.map((p, i) => [pts[i - 1]?.[k] ?? p[k]!, p[k]!, pts[i + 1]?.[k] ?? p[k]!].sort((a, b) => a - b)[1]);
    const pull = (v: number[], slack: number) => {
        let cur = v[0];
        return v.map((x) => (cur = Math.min(x + slack, Math.max(x - slack, cur))));
    };
    const soften = (v: number[]) => v.map((x, i) => (v[i - 1] ?? x) * 0.25 + x * 0.5 + (v[i + 1] ?? x) * 0.25);
    const x = soften(soften(pull(middle('x'), w * 0.07)));
    const y = soften(soften(pull(middle('y'), h * 0.06)));
    const out = pts.map((p, i) => ({ t: p.t, x: x[i], y: y[i] }));
    // points on a straight line add nothing
    return out.filter((p, i) => {
        const a = out[i - 1];
        const b = out[i + 1];
        if (!a || !b) return true;
        const k = (p.t - a.t) / Math.max(0.001, b.t - a.t);
        return Math.abs(a.x + (b.x - a.x) * k - p.x) > 0.0005 || Math.abs(a.y + (b.y - a.y) * k - p.y) > 0.0005;
    });
}

const ways = new WeakMap<TrackPoint[], Map<string, PathPoint[]>>();
/** Where the window is over time, for a clip that was looked at by follow.ts (remembered: asked for every frame). */
function followPath(clip: Clip, style: StyleSettings, vw: number, vh: number): PathPoint[] {
    const track = clip.track!;
    const key = `${style.aspect}|${style.followSize}|${clip.trackKind}|${vw}|${vh}|${clip.trackFor!.flat().join()}`;
    const known = ways.get(track) ?? new Map<string, PathPoint[]>();
    ways.set(track, known);
    let path = known.get(key);
    if (!path) {
        path = clip.trackFor!.flatMap(([a, b]) => {
            const { cw, ch } = frameWindow(clip, style, vw, vh, (a + b) / 2);
            const place = (p: TrackPoint) => ({
                t: p.t,
                x: vw - cw < 1 ? 0.5 : Math.min(1, Math.max(0, (p.x * vw - cw / 2) / (vw - cw))),
                y: p.y === undefined || vh - ch < 1 ? 0.5 : Math.min(1, Math.max(0, (p.y * vh - ch * 0.45) / (vh - ch)))
            });
            const pts = track.filter((p) => p.t >= a - 0.01 && p.t <= b + 0.01);
            if (!pts.length) return [];
            const way = clip.trackKind === 'face' ? steady(pts, cw / vw, ch / vh) : pts;
            // from edge to edge, so the camera jumps at a cut and never slides across it
            return [{ ...way[0], t: a }, ...way.filter((p) => p.t > a && p.t < b), { ...way[way.length - 1], t: b }].map(place);
        });
        known.set(key, path);
    }
    return path;
}

/** Crop keyframes (absolute time -> crop position) for the current layout. */
export function cropPath(clip: Clip, style: StyleSettings, vw: number, vh: number): PathPoint[] {
    // follow the action: the gameplay window slides to where things move (every layout with cropped gameplay)
    if (style.followAction && clip.actionTrack?.length && hasPosition(style.layout)) {
        const cw = gameWindowWidth(style, vw, vh);
        if (vw - cw >= 1) return clip.actionTrack.map((p) => ({ t: p.t, x: Math.min(1, Math.max(0, (p.x * vw - cw / 2) / (vw - cw))) }));
    }
    if (hasPosition(style.layout)) return [{ t: clip.start, x: style.cropX }];
    if (style.layout !== 'auto' || !clip.track?.length) return [{ t: clip.start, x: 0.5 }];
    if (clip.trackFor) {
        const path = followPath(clip, style, vw, vh);
        return path.length ? path : [{ t: clip.start, x: 0.5 }];
    }
    return clip.track.map((p) => ({ t: p.t, x: faceToPos(p.x, vw, vh, style.aspect) }));
}

export function posAt(path: PathPoint[], t: number, side: 'x' | 'y' = 'x'): number {
    const at = (p: PathPoint) => p[side] ?? 0.5;
    if (t <= path[0].t) return at(path[0]);
    for (let i = 1; i < path.length; i++) {
        if (t < path[i].t) {
            const a = path[i - 1];
            const b = path[i];
            return at(a) + ((at(b) - at(a)) * (t - a.t)) / (b.t - a.t);
        }
    }
    return at(path[path.length - 1]);
}

export type Box = { x: number; y: number; w: number; h: number };

/** The part of `r` that fills a `aspect` (w/h) frame when scaled to cover it (trimmed equally on both sides). */
export function coverBox(r: Box, aspect: number): Box {
    if (r.w / r.h > aspect) {
        const w = r.h * aspect;
        return { x: r.x + (r.w - w) / 2, y: r.y, w, h: r.h };
    }
    const h = r.w / aspect;
    return { x: r.x, y: r.y + (r.h - h) / 2, w: r.w, h };
}

/** `r` zoomed in `z` times around the point (px, py), staying inside `r`. Without a point: the middle. */
export function zoomBox(r: Box, z: number, px?: number, py?: number): Box {
    if (z <= 1) return r;
    const w = r.w / z;
    const h = r.h / z;
    const cx = px ?? r.x + r.w / 2;
    const cy = py ?? r.y + r.h / 2;
    return { x: Math.min(r.x + r.w - w, Math.max(r.x, cx - w / 2)), y: Math.min(r.y + r.h - h, Math.max(r.y, cy - h / 2)), w, h };
}

/** Zoom strength at time t (a slow push-in when the zoom has `ease`). */
export function easedScale(z: { start: number; scale: number; ease?: number }, t: number): number {
    if (!z.ease) return z.scale;
    const k = Math.min(1, Math.max(0, (t - z.start) / z.ease));
    const s = k * k * (3 - 2 * k); // smooth start and stop
    return 1 + (z.scale - 1) * s;
}
