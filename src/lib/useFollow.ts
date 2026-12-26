import { useEffect, useRef, useState } from 'react';
import { followClip, followMissing, type Followed } from './follow';
import type { Clip, StyleSettings } from './types';

// one search at a time: two would make each other (and the preview) slow
let turn: Promise<unknown> = Promise.resolve();

/**
 * Looks for the eyes and mouth by itself as soon as a clip (or one of its parts) uses the follow
 * layout, and again for stretches that are added later. `progress` is 0..1 while it is looking.
 */
export function useFollow(url: string | undefined, clip: Clip | undefined, style: StyleSettings, save: (clipId: string, found: Followed) => void) {
    const [work, setWork] = useState<{ id: string; ratio: number } | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const now = useRef({ clip, style, save });
    now.current = { clip, style, save };
    const missing = clip && url ? followMissing(clip, style).map((s) => s.map((t) => t.toFixed(1)).join('-')).join(' ') : '';
    const key = missing && `${url} ${clip!.id} ${missing}`;

    const run = (again: boolean) => {
        const { clip: c, style: st } = now.current;
        if (!url || !c) return;
        const mine = key;
        setFailed(null);
        setWork({ id: c.id, ratio: 0 });
        const job = turn.then(async () => {
            // what is needed can have changed while it waited for its turn
            const cur = now.current.clip?.id === c.id ? now.current.clip : c;
            const found = await followClip(url, cur, now.current.style ?? st, { again, onProgress: (ratio) => setWork((w) => (w && ratio - w.ratio > 0.03 ? { id: c.id, ratio } : w)) });
            now.current.save(c.id, found);
        });
        turn = job.catch(() => setFailed(mine || 'again')).finally(() => setWork(null));
    };
    const busy = work !== null;
    useEffect(() => {
        if (!key || busy || failed === key) return;
        const t = setTimeout(() => run(false), 600); // not on every step of a drag
        return () => clearTimeout(t);
    }, [key, busy, failed]);

    return { progress: work && work.id === clip?.id ? work.ratio : null, failed: failed !== null, again: () => run(true) };
}
