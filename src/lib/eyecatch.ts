// Looks at the picture of the whole video, not just the sound, for things that catch the eye:
//   - flash:  an explosion, fire or muzzle flash fills part of the screen for a moment
//   - action: suddenly far more movement than in the minute around it (a crash, a chase, a fall)
//   - face:   the streamer suddenly moves a lot in the facecam (jumping up, falling off the chair)
// Everything is compared with the video around it, so a fast game or quick cutting doesn't count
// as "action" all the time. One small copy of the picture is looked at every second or two.
import { frameSigns, isWastedFrame, type GameScreen } from './gameScreens';

export type VisualMoment = { t: number; kind: 'flash' | 'action' | 'face'; strength: number };
export type Rect = { x: number; y: number; w: number; h: number };
/** What one look at the picture measured (0..1 each). */
export type Look = { t: number; change: number; flash: number; face: number };

export const VISUAL_LABEL: Record<VisualMoment['kind'], string> = {
    flash: 'an explosion or bright flash on screen',
    action: 'sudden action on screen',
    face: 'a big reaction on camera'
};

const GW = 32;
const GH = 18;

type Small = { grid: Float32Array; face: Float32Array | null; flash: number };

/** Boils a frame down to a coarse colour grid (so noise and tiny details don't count as movement). */
export function shrink(data: Uint8ClampedArray, w: number, h: number, facecam?: Rect): Small {
    const inFace = (x: number, y: number) => !!facecam && x >= facecam.x * w && x < (facecam.x + facecam.w) * w && y >= facecam.y * h && y < (facecam.y + facecam.h) * h;
    const grid = new Float32Array(GW * GH * 3);
    const n = new Float32Array(GW * GH);
    const FW = 8;
    const face = facecam ? new Float32Array(FW * FW) : null;
    const fn = new Float32Array(FW * FW);
    let fire = 0;
    let white = 0;
    let seen = 0;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            if (face && facecam && inFace(x, y)) {
                const fx = Math.min(FW - 1, Math.floor(((x - facecam.x * w) / (facecam.w * w)) * FW));
                const fy = Math.min(FW - 1, Math.floor(((y - facecam.y * h) / (facecam.h * h)) * FW));
                face[fy * FW + fx] += (r + g + b) / 3;
                fn[fy * FW + fx]++;
                continue; // the facecam is judged on its own
            }
            const c = Math.floor((y / h) * GH) * GW + Math.floor((x / w) * GW);
            grid[c * 3] += r;
            grid[c * 3 + 1] += g;
            grid[c * 3 + 2] += b;
            n[c]++;
            seen++;
            if (r > 205 && g > 90 && g < 225 && b < 130 && r - b > 95) fire++;
            else if (r > 238 && g > 232 && b > 215) white++;
        }
    }
    for (let c = 0; c < n.length; c++) if (n[c]) for (let k = 0; k < 3; k++) grid[c * 3 + k] /= n[c];
    if (face) for (let c = 0; c < fn.length; c++) if (fn[c]) face[c] /= fn[c];
    return { grid, face, flash: seen ? (fire + 0.5 * white) / seen : 0 };
}

const diff = (a: Float32Array, b: Float32Array) => {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
    return s / a.length / 255;
};

export function compare(prev: Small | null, cur: Small, t: number): Look {
    return { t, change: prev ? diff(prev.grid, cur.grid) : 0, flash: cur.flash, face: prev?.face && cur.face ? diff(prev.face, cur.face) : 0 };
}

const median = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : 0);
const clamp = (x: number) => Math.max(0, Math.min(1, x));

/** Turns the looks into the moments that stand out from the video around them. */
export function visualMoments(looks: Look[]): VisualMoment[] {
    const found: VisualMoment[] = [];
    const R = 30; // compared with the 30 looks before and after
    const around = (i: number, key: 'change' | 'flash' | 'face') => {
        const v: number[] = [];
        for (let j = Math.max(1, i - R); j <= Math.min(looks.length - 1, i + R); j++) v.push(looks[j][key]);
        const mid = median(v);
        // what the busier looks around here reach: in a shootout, flashes are normal
        const high = [...v].sort((a, b) => a - b)[Math.floor(v.length * 0.9)] ?? mid;
        return { mid, high, spread: 1.48 * median(v.map((x) => Math.abs(x - mid))) };
    };
    for (let i = 1; i < looks.length; i++) {
        const l = looks[i];
        // a flash has only just appeared and is soon gone; a white web page, a menu or a sunset stays
        const f = around(i, 'flash');
        const over = l.flash - f.mid;
        const later = Math.min(...[2, 3, 4, 5].map((d) => looks[i + d]?.flash ?? 0));
        const isNew = Math.min(looks[i - 1].flash, looks[i - 2]?.flash ?? 1) < f.mid + over * 0.5;
        if (isNew && over > 0.08 && over > 4 * f.spread && over > 2 * (f.high - f.mid) && later < f.mid + over * 0.5) found.push({ t: l.t, kind: 'flash', strength: clamp(0.35 + (over - 0.08) * 2.6) });
        // sudden movement that lasts longer than one look (a single jump is just a cut)
        const c = around(i, 'change');
        const z = (x: number) => (x - c.mid) / (c.spread + 0.012);
        const next = looks[i + 1]?.change ?? 0;
        const three = [l.change, next, looks[i + 2]?.change ?? 0].map(z);
        const mean = (three[0] + three[1] + three[2]) / 3;
        if (l.change > 0.07 && z(l.change) > 3.5 && z(next) > 2.2) found.push({ t: l.t, kind: 'action', strength: clamp(0.3 + (z(l.change) - 3.5) * 0.09) });
        // or less wild, but it keeps going for several looks
        else if (l.change > 0.04 && mean > 2.2 && Math.min(...three) > 1.6) found.push({ t: l.t, kind: 'action', strength: clamp(0.45 + (mean - 2.2) * 0.12) });
        // a cut changes the whole picture: only movement in the camera picture alone is a reaction
        const k = around(i, 'face');
        const zf = (l.face - k.mid) / (k.spread + 0.012);
        if (l.face > 0.06 && zf > 3.5 && z(l.change) < 2.2 && l.face > 2 * l.change) found.push({ t: l.t, kind: 'face', strength: clamp(0.35 + (zf - 3.5) * 0.09) });
    }
    // an explosion is also sudden movement: keep the one that says what it is
    for (const f of found.filter((m) => m.kind === 'flash')) {
        for (const a of found.filter((m) => m.kind === 'action' && Math.abs(m.t - f.t) <= 2.5)) {
            f.strength = Math.max(f.strength, a.strength);
            found.splice(found.indexOf(a), 1);
        }
    }
    // the strongest of each stretch, and not more than about one a minute: rare things stand out
    const minutes = looks.length ? (looks[looks.length - 1].t - looks[0].t) / 60 : 0;
    const kept: VisualMoment[] = [];
    for (const m of found.sort((a, b) => b.strength - a.strength)) {
        if (kept.length >= Math.max(6, Math.ceil(minutes))) break;
        if (!kept.some((o) => o.kind === m.kind && Math.abs(o.t - m.t) < 6)) kept.push({ ...m, t: Math.round(m.t * 10) / 10, strength: Math.round(m.strength * 100) / 100 });
    }
    return kept.sort((a, b) => a.t - b.t);
}

function seek(v: HTMLVideoElement, t: number): Promise<boolean> {
    return new Promise((resolve) => {
        const timer = setTimeout(() => done(false), 4000);
        function done(ok: boolean) {
            clearTimeout(timer);
            v.removeEventListener('seeked', on);
            resolve(ok);
        }
        const on = () => done(true);
        v.addEventListener('seeked', on);
        v.currentTime = t;
    });
}

/**
 * Looks through the whole video once: eye-catching moments, and GTA's death/arrest screens.
 * One look per second (every 2 s for videos over half an hour, a little less often for very long ones).
 */
export async function scanPicture(
    v: HTMLVideoElement,
    duration: number,
    facecam: Rect | undefined,
    onProgress: (r: number) => void,
    isCancelled: () => boolean = () => false
): Promise<{ screens: GameScreen[]; visual: VisualMoment[] }> {
    let step = duration > 1800 ? Math.max(2, duration / 5400) : 1;
    const w = 128;
    const h = Math.max(32, Math.round((w * (v.videoHeight || 9)) / (v.videoWidth || 16)));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const screens: GameScreen[] = [];
    const looks: Look[] = [];
    let prev: Small | null = null;
    let last = -Infinity;
    let misses = 0;
    let count = 0;
    const began = performance.now();
    for (let t = 0.5; t < duration; t += step) {
        if (isCancelled()) break;
        if (!(await seek(v, t))) {
            if (++misses >= 5) break; // the video can't be read: use what was seen so far
            continue;
        }
        misses = 0;
        ctx.drawImage(v, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h).data;
        if (isWastedFrame(frameSigns(data, w, h))) {
            // the same screen stays up a few seconds: only its first appearance counts
            if (t - last > 8) screens.push({ t, kind: 'wasted' });
            last = t;
        }
        const cur = shrink(data, w, h, facecam);
        looks.push(compare(prev, cur, t));
        prev = cur;
        if (++count % 15 === 0) onProgress(t / duration);
        // a slow PC or a heavy file: look a little less often instead of making you wait
        if (count === 60) {
            const minutesLeft = (((performance.now() - began) / count) * ((duration - t) / step)) / 60000;
            if (minutesLeft > 8) step = Math.min(4, step * (minutesLeft / 8));
        }
    }
    onProgress(1);
    return { screens, visual: visualMoments(looks) };
}
