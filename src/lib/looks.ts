// Effects you place on the timeline yourself: each one changes the picture for a stretch of the clip.
// Everything is described once here and used twice: `applyLook` draws it in the preview, `lookFilters`
// makes the ffmpeg filters for the export, so both show the same. Captions and texts stay on top, untouched.
import type { Look, LookKind } from './types';

type Ctx = CanvasRenderingContext2D;
/** colour changes, named and measured like the CSS filters; `x` is the value at full strength */
type Colour = { fn: 'grayscale' | 'sepia' | 'saturate' | 'hue-rotate' | 'contrast' | 'brightness' | 'invert'; x: number };
type Recipe = {
    id: LookKind;
    label: string;
    icon: string;
    /** strength it starts with */
    amount?: number;
    colours?: Colour[];
    /** blur, as a share of the width */
    blur?: number;
    /** block size, as a share of the width */
    pixels?: number;
    /** how far red and blue slide apart per step, as a share of the width */
    split?: number[];
    /** something drawn on top: `frames` pictures shown one after another */
    frames?: number;
    paint?: (ctx: Ctx, W: number, H: number, k: number, a: number) => void;
};

/** steps per second of the moving effects */
const RATE = 12;

/** the same "random" numbers every time, so the preview and the export draw the same */
function dice(seed: number) {
    let s = seed * 7919 + 17;
    return () => {
        s = (s * 48271) % 2147483647;
        return s / 2147483647;
    };
}

function darkEdges(ctx: Ctx, W: number, H: number, a: number) {
    const g = ctx.createRadialGradient(0, 0, 0.45, 0, 0, 1.35);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, `rgba(0,0,0,${a})`);
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.scale(W / 2, H / 2);
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
}

function scanLines(ctx: Ctx, W: number, H: number, a: number) {
    const step = W / 135;
    ctx.fillStyle = `rgba(0,0,0,${a})`;
    for (let y = 0; y < H; y += step) ctx.fillRect(0, y, W, step / 2);
}

export const LOOKS: Recipe[] = [
    { id: 'bw', label: 'Black & white', icon: '⚫', amount: 1, colours: [{ fn: 'grayscale', x: 1 }, { fn: 'contrast', x: 1.25 }] },
    {
        id: 'film', label: 'Old film', icon: '🎞', colours: [{ fn: 'sepia', x: 0.85 }, { fn: 'contrast', x: 1.1 }], frames: 4,
        paint: (ctx, W, H, k, a) => {
            const r = dice(k + 1);
            darkEdges(ctx, W, H, 0.7 * a);
            for (let i = 0; i < 4; i++) {
                ctx.fillStyle = `rgba(255,245,220,${(0.15 + 0.3 * r()) * a})`;
                ctx.fillRect(r() * W, 0, W * (0.001 + 0.002 * r()), H);
            }
            for (let i = 0; i < 26; i++) {
                ctx.fillStyle = r() > 0.5 ? `rgba(20,10,0,${0.7 * a})` : `rgba(255,250,235,${0.7 * a})`;
                ctx.beginPath();
                ctx.ellipse(r() * W, r() * H, W * (0.001 + 0.004 * r()), W * (0.001 + 0.003 * r()), r() * 3, 0, 7);
                ctx.fill();
            }
        }
    },
    { id: 'cold', label: 'Cold', icon: '🧊', colours: [{ fn: 'sepia', x: 0.55 }, { fn: 'hue-rotate', x: 170 }, { fn: 'saturate', x: 1.35 }] },
    { id: 'gold', label: 'Golden hour', icon: '🌅', colours: [{ fn: 'sepia', x: 0.45 }, { fn: 'saturate', x: 1.7 }, { fn: 'contrast', x: 1.05 }] },
    { id: 'vivid', label: 'Vivid', icon: '🌈', colours: [{ fn: 'saturate', x: 1.9 }, { fn: 'contrast', x: 1.15 }] },
    { id: 'negative', label: 'Negative', icon: '🌀', amount: 1, colours: [{ fn: 'invert', x: 1 }] },
    {
        id: 'night', label: 'Night vision', icon: '🟢', colours: [{ fn: 'grayscale', x: 1 }, { fn: 'sepia', x: 1 }, { fn: 'hue-rotate', x: 65 }, { fn: 'saturate', x: 2 }, { fn: 'brightness', x: 1.2 }], frames: 1,
        paint: (ctx, W, H, _k, a) => {
            scanLines(ctx, W, H, 0.22 * a);
            darkEdges(ctx, W, H, 0.95 * a);
        }
    },
    {
        id: 'glitch', label: 'Glitch', icon: '👾', split: [0.022, -0.012, 0, 0.034, -0.026], frames: 5,
        paint: (ctx, W, H, k, a) => {
            if (k === 2) return; // a moment of normal picture makes it stutter
            const r = dice(k + 11);
            for (let i = 0; i < 6; i++) {
                ctx.fillStyle = [`rgba(0,255,240,${0.45 * a})`, `rgba(255,0,90,${0.45 * a})`, `rgba(255,255,255,${0.35 * a})`][i % 3];
                ctx.fillRect(r() * W * 0.7, r() * H, W * (0.12 + 0.45 * r()), H * (0.002 + 0.012 * r()));
            }
        }
    },
    {
        id: 'vhs', label: 'VHS tape', icon: '📼', colours: [{ fn: 'saturate', x: 1.45 }, { fn: 'contrast', x: 0.9 }], split: [0.007, 0.009, 0.006, 0.01], frames: 4,
        paint: (ctx, W, H, k, a) => {
            const r = dice(k + 31);
            scanLines(ctx, W, H, 0.18 * a);
            const y = H * (0.82 + 0.03 * k);
            ctx.fillStyle = `rgba(255,255,255,${0.1 * a})`;
            ctx.fillRect(0, y, W, H * 0.03);
            for (let i = 0; i < 40; i++) {
                ctx.fillStyle = `rgba(255,255,255,${0.55 * r() * a})`;
                ctx.fillRect(r() * W, y + r() * H * 0.03, W * 0.05 * r(), H * 0.0015);
            }
        }
    },
    { id: 'blur', label: 'Blur', icon: '💧', blur: 0.022 },
    { id: 'pixels', label: 'Pixels', icon: '🟦', pixels: 0.05 },
    {
        id: 'speed', label: 'Speed lines', icon: '💨', frames: 4,
        paint: (ctx, W, H, k, a) => {
            const r = dice(k + 51);
            const far = Math.hypot(W, H) / 2;
            ctx.save();
            ctx.translate(W / 2, H / 2);
            ctx.fillStyle = `rgba(255,255,255,${0.35 + 0.55 * a})`;
            for (let i = 0; i < 70; i++) {
                const at = ((i + r()) / 70) * Math.PI * 2;
                const wide = 0.004 + 0.016 * r() * a;
                // an oval stays free in the middle, whatever the shape of the video
                const edge = (1 - 0.35 * a * r()) * 0.98;
                const x = Math.cos(at);
                const y = Math.sin(at);
                const from = edge / Math.hypot(x / (W / 2), y / (H / 2)) ;
                ctx.beginPath();
                ctx.moveTo(x * from, y * from);
                ctx.lineTo(Math.cos(at - wide) * far * 1.1, Math.sin(at - wide) * far * 1.1);
                ctx.lineTo(Math.cos(at + wide) * far * 1.1, Math.sin(at + wide) * far * 1.1);
                ctx.fill();
            }
            ctx.restore();
        }
    },
    {
        id: 'leak', label: 'Light leak', icon: '🔥', frames: 6,
        paint: (ctx, W, H, k, a) => {
            const w = Math.sin((k / 6) * Math.PI * 2);
            const glow = (x: number, y: number, size: number, rgb: string, s: number) => {
                const g = ctx.createRadialGradient(x, y, 0, x, y, size);
                g.addColorStop(0, `rgba(${rgb},${s * a})`);
                g.addColorStop(1, `rgba(${rgb},0)`);
                ctx.fillStyle = g;
                ctx.fillRect(0, 0, W, H);
            };
            const m = Math.max(W, H);
            glow(W * (0.98 + 0.03 * w), H * 0.2, m * 0.5, '255,120,30', 0.85);
            glow(W * (0.02 - 0.03 * w), H * 0.8, m * 0.42, '255,40,110', 0.7);
        }
    },
    { id: 'edges', label: 'Dark edges', icon: '🌑', frames: 1, paint: (ctx, W, H, _k, a) => darkEdges(ctx, W, H, a) },
    {
        id: 'bars', label: 'Cinema bars', icon: '🎬', frames: 1,
        paint: (ctx, W, H, _k, a) => {
            const h = Math.round(H * 0.13 * a);
            ctx.fillStyle = '#000';
            ctx.fillRect(0, 0, W, h);
            ctx.fillRect(0, H - h, W, h);
        }
    }
];

/** strength a new effect starts with */
export const lookAmount = (kind: LookKind) => lookRecipe(kind)?.amount ?? 0.8;
export const lookRecipe = (kind: LookKind) => LOOKS.find((l) => l.id === kind);
/** seconds a new effect lasts */
export const LOOK_SECONDS = 2;

/** The value of a colour change at strength a (0 = nothing changes). */
function valueAt(c: Colour, a: number): number {
    if (c.fn === 'invert') return c.x * (0.75 + 0.25 * a); // half inverted would be plain grey
    const none = c.fn === 'saturate' || c.fn === 'contrast' || c.fn === 'brightness' ? 1 : 0;
    return none + (c.x - none) * a;
}

// ---------- preview ----------
const spare: HTMLCanvasElement[] = [];
/** an empty canvas to work on (kept, so not every frame makes new ones) */
function scratch(i: number, W: number, H: number): Ctx {
    const c = (spare[i] ??= document.createElement('canvas'));
    if (c.width !== W || c.height !== H) {
        c.width = W;
        c.height = H;
    }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.filter = 'none';
    ctx.clearRect(0, 0, W, H);
    return ctx;
}

/** Changes the picture that is on the canvas. `outT`: seconds in the finished clip (moves the moving ones). */
export function applyLook(ctx: Ctx, look: Pick<Look, 'kind' | 'amount'>, outT: number) {
    const r = lookRecipe(look.kind);
    if (!r) return;
    const c = ctx.canvas;
    const W = c.width;
    const H = c.height;
    const a = look.amount;
    const step = Math.floor(outT * RATE + 0.001);
    ctx.save();
    if (r.colours || r.blur) {
        const copy = scratch(0, W, H);
        copy.drawImage(c, 0, 0);
        ctx.filter = r.blur ? `blur(${r.blur * W * a}px)` : r.colours!.map((x) => `${x.fn}(${valueAt(x, a)}${x.fn === 'hue-rotate' ? 'deg' : ''})`).join(' ');
        ctx.drawImage(copy.canvas, 0, 0);
        ctx.filter = 'none';
    }
    if (r.pixels) {
        const n = blockSize(r.pixels, W, a);
        const w = Math.ceil(W / n);
        const h = Math.ceil(H / n);
        const small = scratch(1, w, h);
        small.imageSmoothingQuality = 'high';
        small.drawImage(c, 0, 0, W / n, H / n);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(small.canvas, 0, 0, w * n, h * n);
    }
    const dx = r.split ? Math.round(r.split[step % r.split.length] * W * a) : 0;
    if (dx) {
        const sum = scratch(0, W, H);
        for (const [colour, x] of [['#f00', dx], ['#0f0', 0], ['#00f', -dx]] as const) {
            const one = scratch(1, W, H);
            one.drawImage(c, 0, 0); // the edge that slides free shows the normal picture
            one.drawImage(c, x, 0);
            one.globalCompositeOperation = 'multiply';
            one.fillStyle = colour;
            one.fillRect(0, 0, W, H);
            sum.globalCompositeOperation = 'lighter';
            sum.drawImage(one.canvas, 0, 0);
        }
        ctx.drawImage(sum.canvas, 0, 0);
    }
    if (r.paint) r.paint(ctx, W, H, step % (r.frames ?? 1), a);
    ctx.restore();
}

const blockSize = (share: number, W: number, a: number) => Math.max(2, Math.round(share * W * a));

// ---------- export ----------
/** The pictures an effect lays over the video. */
export function lookFrames(look: Look): ((ctx: Ctx) => void)[] {
    const r = lookRecipe(look.kind);
    if (!r?.paint) return [];
    return Array.from({ length: r.frames ?? 1 }, (_, k) => (ctx: Ctx) => r.paint!(ctx, ctx.canvas.width, ctx.canvas.height, k, look.amount));
}

const n4 = (x: number) => x.toFixed(4);
/** One CSS colour filter as an ffmpeg filter (same numbers as in the CSS standard). */
function colourFilter(fn: Colour['fn'], v: number): string {
    const mix = (m: number[]) => `colorchannelmixer=${['rr', 'rg', 'rb', 'gr', 'gg', 'gb', 'br', 'bg', 'bb'].map((k, i) => `${k}=${n4(m[i])}`).join(':')}`;
    const lut = (e: string) => `lutrgb=r='${e}':g='${e}':b='${e}'`;
    if (fn === 'contrast') return lut(`clip((val-127.5)*${n4(v)}+127.5,0,255)`);
    if (fn === 'brightness') return lut(`clip(val*${n4(v)},0,255)`);
    if (fn === 'invert') return lut(`clip(val*${n4(1 - 2 * v)}+${n4(255 * v)},0,255)`);
    if (fn === 'sepia') {
        const s = 1 - v;
        return mix([0.393 + 0.607 * s, 0.769 - 0.769 * s, 0.189 - 0.189 * s, 0.349 - 0.349 * s, 0.686 + 0.314 * s, 0.168 - 0.168 * s, 0.272 - 0.272 * s, 0.534 - 0.534 * s, 0.131 + 0.869 * s]);
    }
    if (fn === 'hue-rotate') {
        const c = Math.cos((v * Math.PI) / 180);
        const s = Math.sin((v * Math.PI) / 180);
        return mix([
            0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
            0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283,
            0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072
        ]);
    }
    const s = fn === 'grayscale' ? 1 - v : v; // grey is the same as no saturation
    return mix([0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s, 0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s, 0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s]);
}

/**
 * The filters of an effect that is on from `a` to `b` (seconds in this piece, which begins at `ws` of the
 * finished clip), and when each of its pictures shows.
 */
export function lookFilters(look: Look, a: number, b: number, ws: number, W: number): { filters: string[]; frames: string[] } {
    const r = lookRecipe(look.kind);
    if (!r) return { filters: [], frames: [] };
    const on = `gte(t,${(a - 0.002).toFixed(3)})*lt(t,${(b - 0.002).toFixed(3)})`;
    const turn = (k: number, of: number) => (of > 1 ? `${on}*eq(mod(floor((t+${ws.toFixed(3)})*${RATE}+0.001),${of}),${k})` : on);
    const filters: string[] = [];
    // to red-green-blue and back with the same numbers both ways: otherwise the colours of the whole piece shift
    const same = 'scale=in_color_matrix=bt709:out_color_matrix=bt709';
    const rgb = !!(r.colours || r.split);
    if (rgb) filters.push(same, 'format=gbrp');
    for (const c of r.colours ?? []) filters.push(`${colourFilter(c.fn, valueAt(c, look.amount))}:enable='${on}'`);
    if (r.blur) filters.push(`gblur=sigma=${(r.blur * W * look.amount).toFixed(2)}:steps=2:enable='${on}'`);
    if (r.pixels) {
        const n = blockSize(r.pixels, W, look.amount);
        filters.push(`pixelize=w=${n}:h=${n}:enable='${on}'`);
    }
    (r.split ?? []).forEach((s, k, all) => {
        const dx = Math.round(s * W * look.amount);
        if (dx) filters.push(`rgbashift=rh=${dx}:bh=${-dx}:enable='${turn(k, all.length)}'`);
    });
    if (rgb) filters.push(same, 'format=yuv420p');
    return { filters, frames: r.paint ? Array.from({ length: r.frames ?? 1 }, (_, k) => turn(k, r.frames ?? 1)) : [] };
}
