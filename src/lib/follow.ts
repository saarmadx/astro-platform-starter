// "Follow the eyes and mouth": finds them through a clip, so the camera can stay on them. Made for
// real faces and for characters that only have eyes and a mouth (a peanut with a face), also when
// they are small, like in a facecam. When there is nobody, the camera follows the movement instead.
import type { FaceDetector } from '@mediapipe/tasks-vision';
import { analyseAction } from './action';
import { closeVideo, getLooseDetector, openVideo, pointFrom, seek, type Rect } from './faces';
import { segmentsOf, styleAt } from './timeline';
import type { Clip, StyleSettings, TrackPoint } from './types';

type Span = [number, number];
export type Followed = Pick<Clip, 'track' | 'trackFor' | 'trackKind'>;
const NEAR = 0.3; // seconds that may be missing at the edges

const joined = (list: Span[]): Span[] => {
    const out: Span[] = [];
    for (const [a, b] of [...list].sort((x, y) => x[0] - y[0])) {
        const last = out[out.length - 1];
        if (last && a - last[1] < 0.05) last[1] = Math.max(last[1], b);
        else out.push([a, b]);
    }
    return out;
};

/** The stretches of the video where this clip uses the follow layout. */
export function followSpans(clip: Clip, style: StyleSettings): Span[] {
    const spans: Span[] = segmentsOf(clip).filter((s) => (s.layout ?? style.layout) === 'auto').map((s) => [s.start, s.end]);
    // the hook-first opening and the replay may show a part that was cut out
    for (const x of [clip.teaser, clip.replay]) if (x && x.end > x.start && styleAt(clip, style, x.start).layout === 'auto') spans.push([x.start, x.end]);
    return joined(spans);
}

/** What still has to be looked at before the camera can follow. */
export function followMissing(clip: Clip, style: StyleSettings): Span[] {
    const done = clip.trackFor ?? [];
    return followSpans(clip, style).flatMap(([a, b]) => {
        let from = a;
        const gaps: Span[] = [];
        for (const [c, d] of done) {
            if (d <= from || c >= b) continue;
            if (c - from > NEAR) gaps.push([from, c]);
            from = Math.max(from, d);
        }
        if (b - from > NEAR) gaps.push([from, b]);
        return gaps;
    });
}

type Face = { x: number; y: number; s: number; score: number };
type Look = { t: number; cut: boolean; faces: Face[] };

const canvas = () => {
    const c = document.createElement('canvas');
    return { c, ctx: c.getContext('2d', { willReadFrequently: true })! };
};

/** Every pair of eyes with a mouth in the picture: the whole frame, then closer pieces for small ones. */
function look(v: HTMLVideoElement, det: FaceDetector, cv: ReturnType<typeof canvas>, cam?: Rect): Face[] {
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    const areas: Rect[] = [{ x: 0, y: 0, w: 1, h: 1 }];
    for (const x of [0, 0.25, 0.5]) for (const y of [0, 0.45]) areas.push({ x, y, w: 0.5, h: 0.55 });
    if (cam && cam.w < 0.6) areas.push(cam);
    const out: Face[] = [];
    for (const a of areas) {
        const [sx, sy, sw, sh] = [a.x * vw, a.y * vh, a.w * vw, a.h * vh];
        const k = 512 / Math.max(sw, sh);
        cv.c.width = Math.max(2, Math.round(sw * k));
        cv.c.height = Math.max(2, Math.round(sh * k));
        cv.ctx.drawImage(v, sx, sy, sw, sh, 0, 0, cv.c.width, cv.c.height);
        for (const d of det.detect(cv.c).detections) {
            const b = d.boundingBox;
            const p = pointFrom({ keypoints: d.keypoints, boundingBox: b && { originX: b.originX / k, originY: b.originY / k, width: b.width / k, height: b.height / k } }, sx, sy, sw, sh, vw, vh);
            if (!p) continue;
            const f: Face = { x: p.x, y: p.y, s: p.size, score: d.categories[0]?.score ?? 0 };
            // the same face seen in two pieces counts once
            const same = out.findIndex((o) => Math.abs(o.x - f.x) < Math.max(o.s, f.s) * 0.5 && Math.abs(o.y - f.y) * (vh / vw) < Math.max(o.s, f.s) * 0.5);
            if (same < 0) out.push(f);
            else if (f.score > out[same].score) out[same] = f;
        }
    }
    return out;
}

/**
 * One person through the whole clip: the clearest, biggest face that stays put or moves like a person.
 * Things that look a bit like a face for a moment (a car, a sign) lose, because jumping there costs more.
 */
function mainFace(looks: Look[], cam?: Rect): (Face | null)[] | null {
    const biggest = Math.max(0.01, ...looks.flatMap((l) => l.faces.filter((f) => f.score > 0.5).map((f) => f.s)));
    const worth = (f: Face) => {
        const inCam = cam && f.x > cam.x && f.x < cam.x + cam.w && f.y > cam.y && f.y < cam.y + cam.h;
        return (f.score - 0.3) * (0.6 + 0.4 * Math.min(1, f.s / biggest)) + (inCam ? 0.1 : 0);
    };
    type Way = { sum: number; at: Face | null; path: { face: Face | null; before: Way['path'] } | null };
    let ways: Way[] = [{ sum: 0, at: null, path: null }];
    for (const l of looks) {
        const next: Way[] = ways.map((w) => ({ sum: w.sum, at: w.at, path: { face: null, before: w.path } }));
        for (const f of l.faces) {
            if (f.score < 0.3) continue;
            let best: Way | null = null;
            for (const w of ways) {
                const move = w.at ? Math.hypot(f.x - w.at.x, (f.y - w.at.y) * 0.56) * (l.cut ? 0.3 : 1) : 0;
                const sum = w.sum + worth(f) - move;
                if (!best || sum > best.sum) best = { sum, at: f, path: { face: f, before: w.path } };
            }
            next.push(best!);
        }
        ways = next.sort((a, b) => b.sum - a.sum).slice(0, 12);
    }
    const faces: (Face | null)[] = [];
    for (let p = ways[0].path; p; p = p.before) faces.unshift(p.face);
    const seen = faces.filter((f): f is Face => !!f);
    const sure = seen.reduce((a, f) => a + f.score, 0) / Math.max(1, seen.length);
    return seen.length >= Math.max(2, looks.length * 0.2) && sure >= 0.42 ? faces : null;
}

/** Looks at these stretches of the video; `track` is null when nobody is there. `looked`: how far it came. */
async function findPerson(v: HTMLVideoElement, spans: Span[], cam: Rect | undefined, onProgress: (r: number) => void, budgetMs: number): Promise<{ track: TrackPoint[] | null; looked: Span[] }> {
    const det = await getLooseDetector();
    const total = spans.reduce((a, [s, e]) => a + e - s, 0);
    const step = Math.max(0.4, total / 90);
    const cv = canvas();
    const looks: Look[] = [];
    const began = performance.now();
    let misses = 0;
    let done = 0;
    let stopped = false;
    const looked: Span[] = [];
    for (const [a, b] of spans) {
        const n = Math.max(1, Math.round((b - a) / step));
        let upTo = a;
        for (let i = 0; i <= n; i++) {
            stopped = performance.now() - began > budgetMs || misses >= 4;
            if (stopped) break;
            const t = Math.min(a + ((b - a) * i) / n, b - 0.03);
            if (!(await seek(v, t))) {
                misses++;
                continue;
            }
            misses = 0;
            upTo = t;
            looks.push({ t, cut: i === 0, faces: look(v, det, cv, cam) });
            onProgress((done + t - a) / total);
        }
        done += b - a;
        // out of time, or the rest of this stretch can't be read: that is left for next time
        if (!stopped && misses < 4) looked.push([a, b]);
        else if (upTo - a > NEAR) looked.push([a, upTo]);
        if (stopped && misses < 4) break;
        misses = 0;
    }
    if (!looks.length || !looked.length) throw new Error('The video could not be read.');
    const faces = mainFace(looks, cam);
    if (!faces) return { track: null, looked };
    // moments without a face (turned away): stay where it was, or already be where it appears
    let last = faces.find((f) => f)!;
    const track = faces.map((f, i) => {
        if (f) last = f;
        return { t: looks[i].t, x: last.x, y: last.y, s: last.s };
    });
    return { track, looked };
}

/**
 * Makes the clip ready for the follow layout. Only looks at what is new since last time
 * (`again`: everything). Pass a video that is already open to save time.
 */
export async function followClip(source: string | HTMLVideoElement, clip: Clip, style: StyleSettings, opts: { again?: boolean; onProgress?: (r: number) => void; budgetMs?: number } = {}): Promise<Followed> {
    const all = followSpans(clip, style);
    const byHand = clip.trackKind === 'hand' && !!clip.track?.length;
    if (byHand && !opts.again) return pinned(clip, style, clip.track![0]);
    const more = !opts.again && clip.trackKind === 'face' && !!clip.track?.length;
    const spans = more ? followMissing(clip, style) : all;
    if (!spans.length) return { track: clip.track, trackFor: clip.trackFor, trackKind: clip.trackKind };
    const v = typeof source === 'string' ? await openVideo(source) : source;
    try {
        let left = spans;
        let seen: Span[] = [];
        // nobody in the part it had time for: they may still come later in the clip
        for (let round = 0; round < 4 && left.length; round++) {
            const r = await findPerson(v, left, style.facecam, opts.onProgress ?? (() => {}), opts.budgetMs ?? 90_000).catch((e) => {
                if (!seen.length) throw e;
                return null;
            });
            if (!r) break;
            seen = joined([...seen, ...r.looked]);
            // only what was really looked at is remembered, so the rest is searched next time
            if (more) return { track: [...clip.track!, ...(r.track ?? [])].sort((a, b) => a.t - b.t), trackFor: joined([...(clip.trackFor ?? []), ...seen]), trackKind: 'face' };
            if (r.track) return { track: r.track, trackFor: seen, trackKind: 'face' };
            left = left.flatMap(([a, b]): Span[] => {
                const last = Math.max(a, ...seen.filter((s) => s[0] < b && s[1] > a).map((s) => s[1]));
                return b - last > NEAR ? [[last, b]] : [];
            });
        }
        // nobody there: the camera follows what moves
        const moves: TrackPoint[] = [];
        for (const [start, end] of all) moves.push(...(await analyseAction(v, { ...clip, start, end }, { ...style, layout: 'auto' })));
        return { track: moves.length ? moves : undefined, trackFor: all, trackKind: 'action' };
    } finally {
        if (typeof source === 'string') closeVideo(v);
    }
}

/** The camera stays on a point that was clicked. */
export function pinned(clip: Clip, style: StyleSettings, p: { x: number; y?: number }): Followed {
    const all = followSpans(clip, style);
    return { track: all.flatMap(([a, b]) => [{ t: a, x: p.x, y: p.y }, { t: b, x: p.x, y: p.y }]), trackFor: all, trackKind: 'hand' };
}
