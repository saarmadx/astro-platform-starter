// Spots GTA's death and arrest screens ("WASTED", "BUSTED"): the picture suddenly turns grey and big
// red letters appear in the middle. Those are often the funniest moments even when nobody laughs.
// Works from the picture alone, by looking at a small copy of one frame every second or two.

export type GameScreen = { t: number; kind: 'wasted' };

/** How grey a frame is and how much strong red sits in the middle band (where the big word goes). */
export function frameSigns(data: Uint8ClampedArray, w: number, h: number): { grey: number; redMiddle: number; redWidth: number } {
    let grey = 0;
    let red = 0;
    let middle = 0;
    // columns with red in the middle band: big words stretch across, a red sign or light doesn't
    const cols = new Uint8Array(w);
    for (let y = 0; y < h; y++) {
        const inMiddle = y > h * 0.35 && y < h * 0.65;
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            const max = Math.max(r, g, b);
            const min = Math.min(r, g, b);
            const sat = max === 0 ? 0 : (max - min) / max;
            const isRed = r > 140 && r > g * 1.9 && r > b * 1.9;
            if (sat < 0.14 || isRed) grey++; // the red letters sit on a grey screen
            if (inMiddle && x > w * 0.15 && x < w * 0.85) {
                middle++;
                if (isRed) {
                    red++;
                    cols[x] = 1;
                }
            }
        }
    }
    let first = -1;
    let lastCol = -1;
    for (let x = 0; x < w; x++) if (cols[x]) (first < 0 && (first = x), (lastCol = x));
    return { grey: grey / (w * h), redMiddle: red / Math.max(1, middle), redWidth: first < 0 ? 0 : (lastCol - first + 1) / w };
}

/** Is this frame a death/arrest screen? (a facecam corner may stay in colour, so not every pixel is grey) */
export const isWastedFrame = (s: { grey: number; redMiddle: number; redWidth: number }) => s.grey > 0.72 && s.redMiddle > 0.02 && s.redWidth > 0.25;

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
 * Looks through the whole video for death/arrest screens. One look per second (every 2 s for videos
 * over half an hour). Returns when each one appears.
 */
export async function scanGameScreens(v: HTMLVideoElement, duration: number, onProgress: (r: number) => void, isCancelled: () => boolean = () => false): Promise<GameScreen[]> {
    const step = duration > 1800 ? 2 : 1;
    const w = 128;
    const h = Math.max(32, Math.round((w * (v.videoHeight || 9)) / (v.videoWidth || 16)));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const found: GameScreen[] = [];
    let last = -Infinity;
    let misses = 0;
    for (let t = 0.5; t < duration; t += step) {
        if (isCancelled()) break;
        if (!(await seek(v, t))) {
            if (++misses >= 5) break; // the video can't be read: give up quietly
            continue;
        }
        misses = 0;
        ctx.drawImage(v, 0, 0, w, h);
        if (isWastedFrame(frameSigns(ctx.getImageData(0, 0, w, h).data, w, h))) {
            // the same screen stays up a few seconds: only its first appearance counts
            if (t - last > 8) found.push({ t, kind: 'wasted' });
            last = t;
        }
        if (Math.round(t / step) % 30 === 0) onProgress(t / duration);
    }
    onProgress(1);
    return found;
}
