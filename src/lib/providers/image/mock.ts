import type { ImageProvider, ImageRequest, ImageResult } from '../types';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function wrap(text: string, width: number, maxLines: number): string[] {
    const lines: string[] = [];
    let line = '';
    for (const word of text.split(/\s+/)) {
        if ((line + ' ' + word).trim().length > width) {
            lines.push(line);
            line = word;
            if (lines.length === maxLines) break;
        } else line = (line + ' ' + word).trim();
    }
    if (line && lines.length < maxLines) lines.push(line);
    return lines;
}

/** Practice-mode images: a labelled gradient card (SVG), generated instantly with nothing installed. */
export class MockImage implements ImageProvider {
    readonly name = 'mock';
    constructor(private delayMs = 0) {}

    async generate(req: ImageRequest): Promise<ImageResult> {
        if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
        const hue = req.seed % 360;
        const visual = req.prompt.split('. ')[0];
        const text = wrap(visual, 30, 9)
            .map((l, i) => `<tspan x="80" dy="${i === 0 ? 0 : 58}">${esc(l)}</tspan>`)
            .join('');
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
<defs>
<radialGradient id="g" cx="50%" cy="40%" r="75%"><stop offset="0" stop-color="hsl(${hue},70%,55%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360},60%,10%)"/></radialGradient>
</defs>
<rect width="1080" height="1920" fill="url(#g)"/>
<circle cx="540" cy="760" r="300" fill="hsla(${(hue + 180) % 360},80%,70%,0.25)"/>
<circle cx="540" cy="760" r="180" fill="hsla(${hue},90%,85%,0.35)"/>
<text x="80" y="160" font-family="sans-serif" font-size="56" font-weight="700" fill="#fff">${esc(req.label ?? 'Practice image')}</text>
<text x="80" y="1260" font-family="sans-serif" font-size="44" fill="#fff" opacity="0.92">${text}</text>
<text x="80" y="1840" font-family="sans-serif" font-size="36" fill="#fff" opacity="0.6">PRACTICE MODE · seed ${req.seed}</text>
</svg>`;
        return { data: Buffer.from(svg), ext: 'svg' };
    }
}
