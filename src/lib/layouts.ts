// The layouts made of several pictures (facecam, gameplay, the whole frame) and what each layout uses.
// The preview, the export and the little layout icons all read the same boxes from here, so they
// always show the same thing.
import type { Box } from './geometry';
import type { Layout, StyleSettings } from './types';

export const FACECAM_DEFAULT = { x: 0, y: 0, w: 0.3, h: 0.3 };

/** layouts that show the facecam on its own */
export const hasFacecam = (l: Layout) => l === 'split' || l === 'pip' || l === 'below' || l === 'card' || l === 'react' || l === 'side';
/** layouts where the gameplay is cropped, so it has a position (and can follow the action) */
export const hasPosition = (l: Layout) => l === 'manual' || l === 'split' || l === 'pip' || l === 'below' || l === 'side' || l === 'square' || l === 'closeup';
/** layouts where the facecam's share of the picture can be set */
export const hasCamSize = (l: Layout) => l === 'split' || l === 'below' || l === 'card' || l === 'side';

/** How much the slow-mo replay zooms in. Not with the small game box: the zoom would cut its edges off. */
export const replayZoom = (l: Layout) => (l === 'react' ? 1 : 1.18);

export type Panel = {
    /** cam = the facecam box, game = the gameplay cropped to fill, whole = the entire frame, nothing cut */
    kind: 'cam' | 'game' | 'whole';
    /** where it goes in the finished video (even pixels) */
    box: Box;
    /** which zooms move it ('still' = none) */
    zoom: 'main' | 'cam' | 'still';
    /** white frame around it, in pixels */
    border?: number;
};
export type Composition = {
    /** a blurred copy of the video fills the space behind the pictures */
    blur: boolean;
    /** drawn in this order */
    panels: Panel[];
    /** thin black lines between pictures */
    seams: Box[];
};

const even = (n: number) => Math.max(2, 2 * Math.round(n / 2));

/** The facecam box in whole source pixels, the same for the preview and the export. */
export function camBox(style: Pick<StyleSettings, 'facecam'>, vw: number, vh: number): Box {
    const fc = style.facecam ?? FACECAM_DEFAULT;
    const down = (v: number) => Math.max(2, Math.floor(v / 2) * 2);
    return { x: Math.round(fc.x * vw), y: Math.round(fc.y * vh), w: down(fc.w * vw), h: down(fc.h * vh) };
}

/** The entire frame inside a box, nothing cut; `top` puts it at the top of the box instead of the middle. */
function contain(b: Box, vw: number, vh: number, top = false): Box {
    const k = Math.min(b.w / vw, b.h / vh);
    const w = Math.min(b.w, even(vw * k));
    const h = Math.min(b.h, even(vh * k));
    return { x: b.x + 2 * Math.floor((b.w - w) / 4), y: top ? b.y : b.y + 2 * Math.floor((b.h - h) / 4), w, h };
}

/** What a layout is made of, for an output of W x H. Null for the simpler layouts (drawn on their own). */
export function composition(style: Pick<StyleSettings, 'layout' | 'splitRatio'>, W: number, H: number, vw: number, vh: number): Composition | null {
    const ratio = style.splitRatio ?? 0.4;
    const tall = H > W;
    switch (style.layout) {
        case 'below': {
            const top = H - even(H * ratio);
            return {
                blur: false,
                panels: [
                    { kind: 'game', box: { x: 0, y: 0, w: W, h: top }, zoom: 'main' },
                    { kind: 'cam', box: { x: 0, y: top, w: W, h: H - top }, zoom: 'cam' }
                ],
                seams: [{ x: 0, y: top - 2, w: W, h: 4 }]
            };
        }
        case 'side': {
            const cw = even(W * ratio);
            return {
                blur: false,
                panels: [
                    { kind: 'cam', box: { x: 0, y: 0, w: cw, h: H }, zoom: 'cam' },
                    { kind: 'game', box: { x: cw, y: 0, w: W - cw, h: H }, zoom: 'main' }
                ],
                seams: [{ x: cw - 2, y: 0, w: 4, h: H }]
            };
        }
        case 'card': {
            const top = even(H * ratio);
            return {
                blur: true,
                panels: [
                    { kind: 'cam', box: { x: 0, y: 0, w: W, h: top }, zoom: 'cam' },
                    { kind: 'whole', box: contain({ x: 0, y: top, w: W, h: H - top }, vw, vh, true), zoom: 'main' }
                ],
                seams: [{ x: 0, y: top - 2, w: W, h: 4 }]
            };
        }
        case 'react': {
            // the game sits at the bottom, above where the apps put their buttons and text; in a wide video, in the corner
            const wide = W > H;
            const w = even(W * (tall ? 0.88 : wide ? 0.3 : 0.6));
            const h = even((w * vh) / vw);
            const y = 2 * Math.round((H * (tall ? 0.9 : 0.94) - h) / 2);
            const x = wide ? W - w - even(H * 0.06) : 2 * Math.round((W - w) / 4);
            return {
                blur: false,
                panels: [
                    { kind: 'cam', box: { x: 0, y: 0, w: W, h: H }, zoom: 'cam' },
                    { kind: 'whole', box: { x, y, w, h }, zoom: 'main', border: even(Math.min(W, H) * 0.007) }
                ],
                seams: []
            };
        }
        case 'square': {
            const box = tall ? { w: W, h: W } : W > H ? { w: even(H * (4 / 3)), h: H } : { w: W, h: even(W * 0.75) };
            return { blur: true, panels: [{ kind: 'game', box: { ...box, x: 2 * Math.floor((W - box.w) / 4), y: 2 * Math.floor((H - box.h) / 4) }, zoom: 'main' }], seams: [] };
        }
        case 'closeup': {
            const top = even(Math.min((W * vh) / vw, H * 0.5));
            const whole = contain({ x: 0, y: 0, w: W, h: top }, vw, vh);
            return {
                blur: whole.w < W || whole.h < top,
                panels: [
                    { kind: 'whole', box: whole, zoom: 'still' },
                    { kind: 'game', box: { x: 0, y: top, w: W, h: H - top }, zoom: 'main' }
                ],
                seams: [{ x: 0, y: top - 2, w: W, h: 4 }]
            };
        }
        default:
            return null;
    }
}

/** Where captions look best in a layout, if not at the usual height (fraction of the video height). */
export function captionSpot(style: StyleSettings, W: number, H: number): number | null {
    const c = composition(style, W, H, 16, 9);
    if (!c) return null;
    if (style.position === 'middle') {
        // on the line between the pictures, so neither is covered
        const seam = c.seams.find((s) => s.w > s.h);
        return seam ? (seam.y + 2) / H : null;
    }
    if (style.position !== 'bottom') return null;
    if (style.layout === 'below') return (c.seams[0].y + 2) / H; // on the line, not on the face under it
    const whole = c.panels.find((p) => p.kind === 'whole')?.box;
    if (style.layout === 'card' && H > W) return Math.min(0.84, (whole!.y + whole!.h) / H + 0.075); // the free space under the game
    if (style.layout === 'react' && W <= H) return whole!.y / H - 0.07; // just above the game, not on it
    return null;
}
