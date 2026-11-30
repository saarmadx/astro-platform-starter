import { encodePNG } from '../../media/encode';
import type { ImageProvider, ImageRequest, ImageResult } from '../types';

function hsl(h: number, s: number, l: number): [number, number, number] {
    const a = s * Math.min(l, 1 - l);
    const f = (n: number) => {
        const k = (n + h / 30) % 12;
        return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    };
    return [f(0), f(8), f(4)];
}

/**
 * Practice-mode images: a coloured "glowing orb" scene (PNG) generated instantly with nothing installed.
 * Real PNGs (not SVG) so the practice video can be animated and assembled exactly like real images.
 */
export class MockImage implements ImageProvider {
    readonly name = 'mock';
    constructor(private delayMs = 0) {}

    async generate(req: ImageRequest): Promise<ImageResult> {
        if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
        const W = 540;
        const H = 960;
        const hue = req.seed % 360;
        const bgIn = hsl(hue, 0.7, 0.45);
        const bgOut = hsl((hue + 60) % 360, 0.6, 0.06);
        const orb = hsl((hue + 180) % 360, 0.8, 0.7);
        // Orb position varies with the seed so variations look different.
        const cx = W * (0.35 + ((req.seed >> 3) % 30) / 100);
        const cy = H * (0.35 + ((req.seed >> 7) % 20) / 100);
        const r = W * (0.22 + ((req.seed >> 11) % 10) / 100);
        const px = new Uint8Array(W * H * 3);
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const dBg = Math.min(1, Math.hypot(x - W / 2, y - H * 0.4) / (H * 0.7));
                const d = Math.hypot(x - cx, y - cy) / r;
                const glow = Math.max(0, 1 - d) ** 1.5 + 0.35 * Math.exp(-((d - 1) ** 2) * 8);
                const i = (y * W + x) * 3;
                for (let c = 0; c < 3; c++) {
                    const bg = bgIn[c] * (1 - dBg) + bgOut[c] * dBg;
                    px[i + c] = Math.min(255, bg * (1 - Math.min(1, glow)) + orb[c] * Math.min(1, glow));
                }
            }
        }
        return { data: encodePNG(W, H, px), ext: 'png' };
    }
}
