// Free clip picking with no AI: builds clips around the biggest laughs and reactions.
// The line just before a burst of laughter is usually the punchline.
import { findMoments } from './moments';
import { MODE_LABEL, modesOf, takeInTurns } from './modes';
import type { AudioEvent, Clip, ContentMode, Transcript } from './types';



export function pickByLaughs(t: Transcript, events: AudioEvent[], o: { minSeconds: number; maxSeconds: number; maxClips: number; mode?: ContentMode; modes?: ContentMode[] }, duration: number): Clip[] {
    const modes = modesOf(o);
    if (modes.length === 1) return findMoments(t, events, { ...o, mode: modes[0] }, duration);
    // several kinds: each finds its own best moments, then they take turns, best first.
    // A kind first takes moments that show its own sign (a laugh for Funny, a silence for
    // Awkward, yelling for Rage), so a rage moment isn't picked as "Funny" just because it's loud.
    const lists = modes.map((m) => {
        const found = findMoments(t, events, { ...o, mode: m }, duration).map((c) => ({ ...c, id: `free-${m}-${Math.round(c.start * 10)}`, category: MODE_LABEL[m] }));
        return [...found.filter((c) => fits(m, c, t, events)), ...found.filter((c) => !fits(m, c, t, events))];
    });
    return takeInTurns(lists, o.maxClips).sort((a, b) => b.score - a.score);
}

const SWEARING = /^(fuck|fucking|fucked|shit|bitch|damn)/i;
/** Does the clip show the sign of this kind of moment? */
function fits(mode: ContentMode, c: { start: number; end: number }, t: Transcript, events: AudioEvent[]): boolean {
    const inClip = (e: { start: number; end: number }) => e.end > c.start && e.start < c.end;
    if (mode === 'funny') return events.some((e) => (e.type === 'reaction' || e.type === 'chat') && inClip(e));
    if (mode === 'rage') {
        const swears = t.words.filter((w) => inClip(w) && SWEARING.test(w.text.replace(/[^a-z]/gi, ''))).length;
        return events.some((e) => e.type === 'loud' && inClip(e)) || swears >= 2;
    }
    if (mode === 'awkward') {
        const ws = t.words.filter(inClip);
        return ws.some((w, i) => i + 1 < ws.length && ws[i + 1].start - w.end >= 1.2 && ws[i + 1].start - w.end <= 8);
    }
    return true;
}

/** Reads clips from an answer pasted back from a Claude chat. */
export function parseChatAnswer(text: string, duration: number): Clip[] {
    let raw = text.trim();
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fence) raw = fence[1];
    const a = raw.indexOf('[');
    const b = raw.lastIndexOf(']');
    if (a < 0 || b <= a) throw new Error('No list of clips found. Copy Claude’s whole answer, including the [ and ] brackets.');
    let data: unknown;
    try {
        data = JSON.parse(raw.slice(a, b + 1));
    } catch {
        throw new Error('The answer could not be read. Ask Claude to “reply with only the JSON array”, then copy it again.');
    }
    if (!Array.isArray(data)) throw new Error('Expected a list of clips.');
    const num = (v: unknown, d: number) => (typeof v === 'number' && isFinite(v) ? v : d);
    // times may come as numbers, "83.5", "1:23" or "1:02:03"
    const time = (v: unknown): number | null => {
        if (typeof v === 'number') return isFinite(v) ? v : null;
        if (typeof v !== 'string') return null;
        const t = v.trim().replace(/s$/i, '');
        if (/^\d+(\.\d+)?$/.test(t)) return parseFloat(t);
        const m = t.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/);
        return m ? (+(m[1] ?? 0)) * 3600 + +m[2] * 60 + +m[3] : null;
    };
    const clips = data
        .filter((c): c is Record<string, any> => !!c && typeof c === 'object' && time(c.start) !== null && time(c.end) !== null)
        .map((c): Record<string, any> => ({ ...c, start: time(c.start)!, end: time(c.end)! }))
        .map((c, i) => {
            const score = Math.round(Math.max(0, Math.min(100, num(c.score, 60))));
            const sub = c.subscores;
            return {
                id: `chat-${i}-${Math.round(c.start)}`,
                title: String(c.title ?? `Clip ${i + 1}`),
                start: Math.max(0, c.start),
                end: Math.min(duration || c.end, c.end),
                category: c.category ? String(c.category) : undefined,
                hook: String(c.hook ?? ''),
                score,
                // only the parts Claude really scored
                subscores: sub && [sub.hook, sub.flow, sub.value, sub.shareability].every((v) => typeof v === 'number' && isFinite(v)) ? { hook: sub.hook, flow: sub.flow, value: sub.value, shareability: sub.shareability } : undefined,
                reason: String(c.reason ?? ''),
                description: String(c.description ?? ''),
                hashtags: Array.isArray(c.hashtags) ? c.hashtags.map(String) : [],
                keywords: Array.isArray(c.keywords) ? c.keywords.map(String) : [],
                emojis: Array.isArray(c.emojis) ? c.emojis.filter((e: any) => e && e.word && e.emoji).map((e: any) => ({ word: String(e.word), emoji: String(e.emoji) })) : [],
                altTitles: Array.isArray(c.altTitles) ? c.altTitles.map(String) : []
            } as Clip;
        })
        .filter((c) => c.end - c.start >= 3);
    if (!clips.length) throw new Error('No usable clips were in that answer.');
    return clips.sort((x, y) => y.score - x.score);
}
