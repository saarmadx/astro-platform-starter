// Stream chat replays: moments where chat explodes with laughter are usually the funniest.
// Reads Twitch chat JSON (TwitchDownloader), YouTube live chat JSON (yt-dlp .live_chat.json)
// and plain text logs with timestamps like "[1:02:03] name: message" or "12:34 message".
import type { AudioEvent } from './types';

/** A chat message: when (seconds into the stream), who, what. */
export type Msg = { t: number; text: string; user?: string };

const LAUGH = /(\b(lol|lmao|lmfao|rofl|kekw|lul|lulw|omegalul|icant|xd|dead|bruh|haha+|hehe+|jaja+|kek|pepelaugh)\b|😂|🤣|💀|😭)/i;

function parseClock(s: string): number | null {
    const m = s.match(/^(?:(\d+):)?(\d{1,3}):(\d{2})(?:\.\d+)?$/);
    if (!m) return null;
    return +(m[1] ?? 0) * 3600 + +m[2] * 60 + +m[3];
}

export function parseChat(text: string): Msg[] {
    const trimmed = text.trim();
    // Twitch (TwitchDownloader): { comments: [{ content_offset_seconds, message: { body } }] }
    if (trimmed.startsWith('{') && trimmed.includes('content_offset_seconds')) {
        try {
            const data = JSON.parse(trimmed);
            return (data.comments ?? []).map((c: any) => ({ t: +c.content_offset_seconds, text: String(c.message?.body ?? ''), user: c.commenter?.display_name ? String(c.commenter.display_name) : undefined })).filter((m: Msg) => isFinite(m.t));
        } catch {
            /* fall through */
        }
    }
    // YouTube (yt-dlp live_chat.json): one JSON object per line
    if (trimmed.includes('videoOffsetTimeMsec')) {
        const out: Msg[] = [];
        for (const line of trimmed.split('\n')) {
            try {
                const o = JSON.parse(line);
                const r = o.replayChatItemAction;
                const t = +r.videoOffsetTimeMsec / 1000;
                const item = r.actions?.[0]?.addChatItemAction?.item;
                const runs = item?.liveChatTextMessageRenderer?.message?.runs ?? [];
                const txt = runs.map((x: any) => x.text ?? x.emoji?.shortcuts?.[0] ?? '').join('');
                const user = item?.liveChatTextMessageRenderer?.authorName?.simpleText;
                if (isFinite(t)) out.push({ t, text: txt, user: user ? String(user) : undefined });
            } catch {
                /* skip bad line */
            }
        }
        return out;
    }
    // plain text: "[0:12:34] user: message" or "12:34 message"
    const out: Msg[] = [];
    for (const line of trimmed.split('\n')) {
        const m = line.match(/^\s*\[?((?:\d+:)?\d{1,3}:\d{2}(?:\.\d+)?)\]?\s+(.*)$/);
        if (!m) continue;
        const t = parseClock(m[1]);
        // "name: message" (a short name before the first colon)
        const um = m[2].match(/^<?([^\s:<>]{1,25})>?:\s+(.*)$/);
        if (t !== null) out.push(um ? { t, text: um[2], user: um[1] } : { t, text: m[2] });
    }
    return out;
}

/**
 * Finds chat spikes: 5-second windows with far more messages or laughs than usual.
 * Chat reacts a few seconds late, so times are moved earlier by `delay`.
 */
export function chatSpikes(all: Msg[], delay = 5): { t: number; count: number; laughs: number }[] {
    // some replays start with messages from the waiting room, before the stream (negative times)
    const msgs = all.filter((m) => m.t >= 0);
    if (msgs.length < 10) return [];
    const W = 5;
    const end = msgs.reduce((a, m) => Math.max(a, m.t), 0);
    const bins = Array.from({ length: Math.ceil(end / W) + 1 }, () => ({ count: 0, laughs: 0 }));
    for (const m of msgs) {
        const b = bins[Math.floor(m.t / W)];
        b.count++;
        if (LAUGH.test(m.text)) b.laughs++;
    }
    const scores = bins.map((b) => b.count + b.laughs * 2);
    const sorted = [...scores].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] || 1;
    const high = Math.max(median * 2.5, sorted[Math.floor(sorted.length * 0.9)] || 0, 4);
    const spikes: { t: number; count: number; laughs: number }[] = [];
    bins.forEach((b, i) => {
        if (scores[i] >= high && b.laughs >= Math.max(2, b.count * 0.2)) spikes.push({ t: Math.max(0, i * W - delay), count: b.count, laughs: b.laughs });
    });
    return spikes;
}

export function chatEvents(spikes: { t: number; count: number; laughs: number }[] | undefined): AudioEvent[] {
    return (spikes ?? []).map((s) => ({ start: s.t, end: s.t + 5, type: 'chat' as const, strength: s.laughs * 2 + s.count, label: `${s.count} messages, ${s.laughs} laughing` }));
}

/** Messages kept with a project so they can be shown on screen (trimmed so projects stay small). */
export function keepMessages(msgs: Msg[]): Msg[] {
    const MAX = 80000;
    const list = msgs.filter((m) => m.t >= 0 && m.text.trim());
    // a huge chat is thinned out evenly, so the end of a long stream still has messages
    return (list.length > MAX ? Array.from({ length: MAX }, (_, i) => list[Math.floor((i * list.length) / MAX)]) : list)
        .map((m) => ({ t: Math.round(m.t * 100) / 100, text: m.text.trim().slice(0, 140), user: m.user?.slice(0, 25) }));
}
