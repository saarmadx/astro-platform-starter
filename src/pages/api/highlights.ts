import type { APIRoute } from 'astro';
import Anthropic from '@anthropic-ai/sdk';
import { checkAccess, json } from '../../lib/server';
import { annotate, countRule, MODE_GUIDE, systemPrompt } from '../../lib/prompts';
import { balanceByCategory, MODE_LABEL } from '../../lib/modes';

export const prerender = false;

const client = new Anthropic(); // reads ANTHROPIC_API_KEY from the environment
const MODEL = 'claude-opus-5-5';

type Segment = { start: number; end: number; text: string };
type AudioEvent = import('../../lib/types').AudioEvent;
type Mode = import('../../lib/types').ContentMode;

// ---------- schemas ----------

const CANDIDATES_SCHEMA = {
    type: 'object',
    properties: {
        candidates: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    start: { type: 'number' },
                    end: { type: 'number' },
                    note: { type: 'string', description: 'What happens and why it could work, one sentence.' }
                },
                required: ['start', 'end', 'note'],
                additionalProperties: false
            }
        }
    },
    required: ['candidates'],
    additionalProperties: false
} as const;

const CLIPS_SCHEMA = {
    type: 'object',
    properties: {
        clips: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    title: { type: 'string', description: 'Specific, catchy title under 70 characters.' },
                    start: { type: 'number' },
                    end: { type: 'number' },
                    category: { type: 'string', enum: ['Funny', 'Awkward', 'Rage', 'Gaming', 'Viral', 'Insight', 'Story', 'Hot take', 'Emotional', 'Surprising'] },
                    hook: { type: 'string', description: 'The opening line that grabs attention.' },
                    score: { type: 'integer', description: 'Overall predicted performance 0-100.' },
                    subscores: {
                        type: 'object',
                        properties: { hook: { type: 'integer' }, flow: { type: 'integer' }, value: { type: 'integer' }, shareability: { type: 'integer' } },
                        required: ['hook', 'flow', 'value', 'shareability'],
                        additionalProperties: false
                    },
                    reason: { type: 'string', description: 'One sentence on why this works.' },
                    description: { type: 'string', description: 'Short upload description.' },
                    hashtags: { type: 'array', items: { type: 'string' } },
                    keywords: { type: 'array', items: { type: 'string' }, description: '3-6 single spoken words to highlight in captions.' },
                    emojis: {
                        type: 'array',
                        items: { type: 'object', properties: { word: { type: 'string' }, emoji: { type: 'string' } }, required: ['word', 'emoji'], additionalProperties: false }
                    },
                    altTitles: { type: 'array', items: { type: 'string' }, description: '3 alternative titles in different styles.' }
                },
                required: ['title', 'start', 'end', 'category', 'hook', 'score', 'subscores', 'reason', 'description', 'hashtags', 'keywords', 'emojis', 'altTitles'],
                additionalProperties: false
            }
        }
    },
    required: ['clips'],
    additionalProperties: false
} as const;

type Clip = {
    title: string;
    start: number;
    end: number;
    category: string;
    hook: string;
    score: number;
    subscores: { hook: number; flow: number; value: number; shareability: number };
    reason: string;
    description: string;
    hashtags: string[];
    keywords: string[];
    emojis: { word: string; emoji: string }[];
    altTitles: string[];
};

// ---------- helpers ----------

async function ask<T>(system: string, user: string, schema: { [key: string]: unknown }, effort: 'medium' | 'high'): Promise<T> {
    const stream = client.beta.messages.stream({
        model: MODEL,
        max_tokens: 32000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort, format: { type: 'json_schema', schema } },
        system,
        messages: [{ role: 'user', content: user }]
    });
    const message = await stream.finalMessage();
    if (message.stop_reason === 'refusal') throw new Error('refusal');
    const text = message.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    return JSON.parse(text) as T;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Number(n) || min));

function overlap(a: { start: number; end: number }, b: { start: number; end: number }) {
    const o = Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
    return o / Math.min(a.end - a.start, b.end - b.start);
}

// ---------- route ----------

export const POST: APIRoute = async ({ request }) => {
    const denied = checkAccess(request);
    if (denied) return denied;
    if (!process.env.ANTHROPIC_API_KEY) return json({ error: 'There is no Claude key saved (ANTHROPIC_API_KEY). “With Claude chat” and “Laugh detector” are free and don’t need one. To use the Claude API, run add-paid-keys.bat and start Ocean Flow again.' }, 500);

    const body = (await request.json()) as {
        segments?: Segment[];
        events?: AudioEvent[];
        duration?: number;
        minSeconds?: number;
        maxSeconds?: number;
        maxClips?: number;
        topic?: string;
        mode?: Mode;
        modes?: Mode[];
    };
    const segments = body.segments ?? [];
    if (segments.length === 0) return json({ error: 'Transcript is empty.' }, 400);
    let events = (body.events ?? []).filter((e) => e && e.end > e.start);
    // very long streams: every chat spike, game screen and picture moment stays, the rest is thinned out
    if (events.length > 700) {
        const rare = events.filter((e) => e.type === 'chat' || e.type === 'game' || e.type === 'visual');
        const rest = events.filter((e) => !rare.includes(e));
        const every = Math.ceil(rest.length / Math.max(100, 700 - rare.length));
        events = [...rare, ...rest.filter((_, i) => i % every === 0)].sort((a, b) => a.start - b.start);
    }
    const mode: Mode = body.mode && body.mode in MODE_GUIDE ? body.mode : 'viral';
    const modes: Mode[] = (body.modes ?? []).filter((m) => m in MODE_GUIDE).slice(0, 8);
    if (!modes.length) modes.push(mode);
    const laughy = modes.some((m) => m === 'funny' || m === 'gaming' || m === 'awkward');
    const minSeconds = clamp(body.minSeconds ?? 15, 5, 170);
    const maxSeconds = clamp(body.maxSeconds ?? 60, minSeconds + 5, 180);
    const maxClips = clamp(body.maxClips ?? 8, 1, 25);
    const videoEnd = Math.max(body.duration ?? 0, segments[segments.length - 1].end);
    const focus = body.topic?.trim() ? `\nThe creator especially wants moments about: ${body.topic.trim().slice(0, 200)}` : '';

    const system = systemPrompt(modes);

    try {
        // Pass 1: scout the whole transcript for many candidates
        const scoutCount = Math.min(60, maxClips * 3);
        const scout = await ask<{ candidates: { start: number; end: number; note: string }[] }>(
            system,
            `<transcript>\n${annotate(segments, events)}\n</transcript>\n\nScan the whole transcript and list up to ${scoutCount} candidate moments, each roughly ${minSeconds}-${maxSeconds} seconds long${modes.length > 1 ? `, covering every kind (${modes.map((m) => MODE_LABEL[m]).join(', ')})` : ''}. Cast a wide net: a second editor will review them closely.${focus}`,
            CANDIDATES_SCHEMA,
            'medium'
        );
        const candidates = scout.candidates
            .map((c) => ({ ...c, start: clamp(c.start, 0, videoEnd), end: clamp(c.end, 0, videoEnd) }))
            .filter((c) => c.end - c.start >= 3);
        if (candidates.length === 0) return json({ clips: [] });

        // Pass 2: review each candidate with context, tighten timing, keep only the best
        const reviewed = candidates
            .map((c, i) => `<candidate id="${i + 1}" start="${c.start.toFixed(1)}" end="${c.end.toFixed(1)}">\nScout's note: ${c.note}\n${annotate(segments, events, c.start - 20, c.end + 15)}\n</candidate>`)
            .join('\n\n');
        const final = await ask<{ clips: Clip[] }>(
            system,
            `${reviewed}\n\nYou are the final editor. Each candidate above includes the transcript around it. For each one, judge honestly whether it truly works as a standalone clip for a stranger${laughy ? ' (would they actually laugh or cringe?)' : ''}. Then ${countRule(modes, maxClips)}, and drop anything weak even if that leaves fewer clips.

Rank by one question: would a stranger who sees only the first 3 seconds stop scrolling, and would they still be there at the end?

For every clip you keep:
- Fix the start and end using the transcript timestamps: start right at the hook or setup, end right after the payoff${laughy ? ' or laugh, keeping any reaction that follows the punchline' : ''}.
- Keep it between ${minSeconds} and ${maxSeconds} seconds.
- Score it 0-100 honestly with the four part scores (hook, flow, value = how ${laughy ? 'funny' : 'valuable or entertaining'} it is, shareability).
- Write a title that is specific to the moment, a hook line quoted from the clip, 3-6 keywords that are single words actually spoken in the clip, 2-4 emoji each tied to one spoken word, and 3 alternative titles in different styles (a quote, a question, a "POV:" or reaction style).${focus}`,
            CLIPS_SCHEMA,
            'high'
        );

        // Make sure a laugh right after the end is not cut off, then tidy up
        const reactions = events.filter((e) => e.type === 'reaction');
        let clips = final.clips
            .map((c) => {
                let start = clamp(c.start, 0, videoEnd);
                let end = clamp(c.end, 0, videoEnd);
                const laugh = reactions.find((e) => e.start >= end - 0.75 && e.start <= end + 1.5);
                if (laugh) end = Math.min(videoEnd, Math.max(end, Math.min(laugh.end + 0.4, end + 4)));
                if (end - start > 180) end = start + 180;
                return { ...c, start, end, score: clamp(c.score, 0, 100) };
            })
            .filter((c) => c.end - c.start >= 3)
            .sort((a, b) => b.score - a.score);

        // drop near-duplicates, keeping the higher score
        const kept: typeof clips = [];
        for (const c of clips) if (!kept.some((k) => overlap(k, c) > 0.5)) kept.push(c);
        // several kinds: every kind keeps its best clips instead of one kind filling every slot
        clips = modes.length > 1 ? balanceByCategory(kept, modes.map((m) => MODE_LABEL[m]), maxClips) : kept.slice(0, maxClips);

        return json({ clips });
    } catch (err) {
        if (err instanceof Error && err.message === 'refusal') return json({ error: 'The AI declined to process this transcript.' }, 422);
        if (err instanceof Anthropic.RateLimitError) return json({ error: 'AI is busy, try again in a minute.' }, 429);
        if (err instanceof Anthropic.APIConnectionError) return json({ error: 'Could not reach Claude. Check your internet connection and try again.' }, 502);
        if (err instanceof Anthropic.APIError) return json({ error: `AI request failed (${err.status}): ${err.message}` }, 502);
        if (err instanceof SyntaxError) return json({ error: 'AI returned an unreadable answer, please retry.' }, 502);
        console.error(err);
        return json({ error: `Finding clips didn’t work: ${err instanceof Error ? err.message : 'unknown problem'}. Please try again, or pick clips with the free Claude chat.` }, 500);
    }
};
