import { useEffect, useRef } from 'react';
import { applyLook, lookAmount, LOOKS } from '../lib/looks';
import type { LookKind } from '../lib/types';

/** The hand-placed effects, each shown on a picture of your own video. */
export default function LookGallery({ thumbs, at, onPick }: { thumbs: { t: number; url: string }[]; at: number; onPick: (kind: LookKind) => void }) {
    const box = useRef<HTMLDivElement>(null);
    const url = thumbs.length ? thumbs.reduce((a, b) => (Math.abs(b.t - at) < Math.abs(a.t - at) ? b : a)).url : '';
    useEffect(() => {
        const draw = (img: HTMLImageElement | null) =>
            box.current?.querySelectorAll('canvas').forEach((c, i) => {
                const ctx = c.getContext('2d')!;
                if (img) {
                    const s = Math.max(c.width / img.naturalWidth, c.height / img.naturalHeight);
                    ctx.drawImage(img, (c.width - img.naturalWidth * s) / 2, (c.height - img.naturalHeight * s) / 2, img.naturalWidth * s, img.naturalHeight * s);
                } else {
                    // no picture of the video yet: the sea
                    const g = ctx.createLinearGradient(0, 0, c.width, c.height);
                    g.addColorStop(0, '#ffb35c');
                    g.addColorStop(0.5, '#2e9dff');
                    g.addColorStop(1, '#0a2538');
                    ctx.fillStyle = g;
                    ctx.fillRect(0, 0, c.width, c.height);
                }
                applyLook(ctx, { kind: LOOKS[i].id, amount: lookAmount(LOOKS[i].id) }, 0);
            });
        draw(null);
        if (!url) return;
        let gone = false;
        const img = new Image();
        img.onload = () => !gone && draw(img);
        img.src = url;
        return () => {
            gone = true;
        };
    }, [url]);
    return (
        <div ref={box} className="tl-looks">
            {LOOKS.map((l) => (
                <button key={l.id} data-look={l.id} onClick={() => onPick(l.id)}>
                    <canvas width={192} height={120} />
                    <span>{l.label}</span>
                </button>
            ))}
        </div>
    );
}
