// Kinds of moments ("content types"). Several can be chosen at once; each then gets its own
// best clips instead of one type taking every slot.
import type { ContentMode } from './types';

/** Shown on the clip (its category) when it was picked for that type. */
export const MODE_LABEL: Record<ContentMode, string> = {
    viral: 'Viral',
    funny: 'Funny',
    awkward: 'Awkward',
    gaming: 'Gaming',
    rage: 'Rage',
    insightful: 'Insight',
    story: 'Story',
    'hot-takes': 'Hot take'
};

/** The content types chosen for a project (older projects have a single `mode`). */
export function modesOf(o: { mode?: ContentMode; modes?: ContentMode[] }): ContentMode[] {
    const list = (o.modes ?? []).filter((m) => m in MODE_LABEL);
    return list.length ? [...new Set(list)] : [o.mode && o.mode in MODE_LABEL ? o.mode : 'viral'];
}

type Span = { start: number; end: number; score: number };
const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start)) > 0.3 * Math.min(a.end - a.start, b.end - b.start);

/**
 * Takes clips from several lists (one per content type, best first) in turns, so every type gets
 * its best clip before any type gets a second one. Overlapping moments are only used once.
 */
export function takeInTurns<T extends Span>(lists: T[][], max: number): T[] {
    const out: T[] = [];
    const pos = lists.map(() => 0);
    while (out.length < max) {
        let added = false;
        for (let i = 0; i < lists.length && out.length < max; i++) {
            while (pos[i] < lists[i].length) {
                const c = lists[i][pos[i]++];
                if (out.some((o) => overlaps(o, c))) continue;
                out.push(c);
                added = true;
                break;
            }
        }
        if (!added) break;
    }
    return out;
}

/** Same, for a mixed list of clips that carry their type in `category`. */
export function balanceByCategory<T extends Span & { category?: string }>(clips: T[], labels: string[], max: number): T[] {
    const sorted = [...clips].sort((a, b) => b.score - a.score);
    const lists = labels.map((l) => sorted.filter((c) => c.category === l));
    const rest = sorted.filter((c) => !labels.includes(c.category ?? ''));
    return takeInTurns([...lists, rest], max);
}
