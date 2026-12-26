// Follow the action: finds where things move on screen (cars, chases, explosions) through a clip,
// so the gameplay crop can slide there. The facecam box is ignored (the streamer moving doesn't count).
import { hasFacecam } from './layouts';
import type { Clip, StyleSettings } from './types';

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

/** Where along the width (0..1) the most change happens between two small grey frames. */
export function motionCentre(prev: Uint8ClampedArray, cur: Uint8ClampedArray, w: number, h: number, mask?: { x: number; y: number; w: number; h: number }): { x: number; strength: number } {
    const cols = new Float32Array(w);
    let total = 0;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (mask && x >= mask.x * w && x < (mask.x + mask.w) * w && y >= mask.y * h && y < (mask.y + mask.h) * h) continue;
            const i = (y * w + x) * 4;
            const d = Math.abs(cur[i] - prev[i]) + Math.abs(cur[i + 1] - prev[i + 1]) + Math.abs(cur[i + 2] - prev[i + 2]);
            if (d > 60) {
                cols[x] += d;
                total += d;
            }
        }
    }
    if (total === 0) return { x: 0.5, strength: 0 };
    // the busiest stretch about a fifth of the width wide (one moving car, not the average of everything)
    const win = Math.max(3, Math.round(w * 0.2));
    let best = 0;
    let bestAt = 0;
    let run = 0;
    for (let x = 0; x < w; x++) {
        run += cols[x] - (x >= win ? cols[x - win] : 0);
        if (run > best) {
            best = run;
            bestAt = x - win / 2;
        }
    }
    return { x: Math.min(1, Math.max(0, (bestAt + 0.5) / w)), strength: best / total };
}

/**
 * The action's path through a clip: one look every half second. The crop only moves when the
 * action has clearly moved (and stays there), so it doesn't wobble.
 */
export async function analyseAction(v: HTMLVideoElement, clip: Clip, style: StyleSettings): Promise<{ t: number; x: number }[]> {
    const w = 160;
    const h = Math.max(36, Math.round((w * (v.videoHeight || 9)) / (v.videoWidth || 16)));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const mask = hasFacecam(style.layout) ? style.facecam : undefined;
    const step = Math.max(0.5, (clip.end - clip.start) / 80);
    const raw: { t: number; x: number; s: number }[] = [];
    let prev: Uint8ClampedArray | null = null;
    for (let t = clip.start; t < clip.end; t += step) {
        if (!(await seek(v, t))) continue;
        ctx.drawImage(v, 0, 0, w, h);
        const cur = ctx.getImageData(0, 0, w, h).data;
        if (prev) {
            const m = motionCentre(prev, cur, w, h, mask);
            raw.push({ t, x: m.x, s: m.strength });
        }
        prev = new Uint8ClampedArray(cur);
    }
    if (!raw.length) return [];
    // weak or scattered motion: keep the last good place
    let last = 0.5;
    const centres = raw.map((r) => (r.s > 0.3 ? (last = r.x) : last));
    // smooth: middle of three
    const med = centres.map((c, i) => [centres[i - 1] ?? c, c, centres[i + 1] ?? c].sort((a, b) => a - b)[1]);
    const track: { t: number; x: number }[] = [{ t: clip.start, x: med[0] }];
    let cur = med[0];
    for (let i = 1; i < med.length; i++) {
        const far = Math.abs(med[i] - cur) > 0.12;
        const stays = i + 1 < med.length ? Math.abs(med[i + 1] - cur) > 0.12 : true;
        if (far && stays) {
            // two moves in a row: never go back before the end of the last slide
            track.push({ t: Math.max(track[track.length - 1].t, raw[i].t - step), x: cur });
            cur = (med[i] + (med[i + 1] ?? med[i])) / 2;
            track.push({ t: Math.min(clip.end, raw[i].t + 0.4), x: cur }); // a quick, smooth slide
        }
    }
    track.push({ t: clip.end, x: cur });
    return track;
}
