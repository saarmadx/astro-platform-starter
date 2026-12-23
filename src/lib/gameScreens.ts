// Spots GTA's death and arrest screens ("WASTED", "BUSTED"): the picture suddenly turns grey and big
// red letters appear in the middle. Those are often the funniest moments even when nobody laughs.
// Works from the picture alone; eyecatch.ts looks through the video and asks this for every frame.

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
