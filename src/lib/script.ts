import { WORDS_PER_SECOND } from './prompts';
import { newId } from './storage';
import { CAMERA_MOVES, SFX_NAMES, type CameraMove, type Character, type FactClaim, type SfxName, type Shot } from './types';

export function wordCount(text: string): number {
    return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Estimated on-screen time for a narration line, clamped to the 1.5–4 s shot range. */
export function estimateDuration(narration: string): number {
    const raw = wordCount(narration) / WORDS_PER_SECOND;
    return Math.round(Math.min(4, Math.max(1.5, raw)) * 10) / 10;
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

function slug(s: string): string {
    return (
        s
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '')
            .slice(0, 40) || 'item'
    );
}

function toCamera(v: unknown, prev: CameraMove[]): CameraMove {
    const s = str(v).toLowerCase().replace(/[\s_]+/g, '-');
    const direct = CAMERA_MOVES.find((m) => m === s);
    if (direct) return direct;
    if (s.includes('macro') || s.includes('close')) return 'macro';
    if (s.includes('cut') || s.includes('x-ray') || s.includes('xray') || s.includes('section')) return 'cutaway';
    if (s.includes('orbit') || s.includes('rotate')) return 'orbit';
    if (s.includes('zoom-out') || s.includes('pull')) return 'pull-out';
    if (s.includes('zoom') || s.includes('push') || s.includes('dolly')) return 'push-in';
    if (s.includes('pan')) return 'pan';
    if (s.includes('tilt')) return 'tilt';
    if (s.includes('track') || s.includes('follow')) return 'tracking';
    // Unknown: avoid repeating the previous move.
    return prev[prev.length - 1] === 'push-in' ? 'orbit' : 'push-in';
}

export interface NormalizedScript {
    title: string;
    narration: string;
    characters: Character[];
    shots: Shot[];
}

/**
 * Turn raw LLM JSON into a valid script. Small local models make mistakes, so this is forgiving:
 * it fixes ids, camera names, unknown character references and missing narration.
 */
export function normalizeScript(raw: unknown, topic: string): NormalizedScript {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;

    const characters: Character[] = [];
    const idMap = new Map<string, string>();
    for (const c of Array.isArray(r.characters) ? r.characters : []) {
        const o = (c ?? {}) as Record<string, unknown>;
        const name = str(o.name) || str(o.id);
        const description = str(o.description);
        if (!name || !description) continue;
        let id = slug(str(o.id) || name);
        while (characters.some((x) => x.id === id)) id += '-2';
        characters.push({ id, name, description });
        idMap.set(str(o.id).toLowerCase(), id);
        idMap.set(name.toLowerCase(), id);
        idMap.set(id, id);
    }

    const shots: Shot[] = [];
    const cams: CameraMove[] = [];
    for (const s of Array.isArray(r.shots) ? r.shots : []) {
        const o = (s ?? {}) as Record<string, unknown>;
        const narration = str(o.narration);
        const visual = str(o.visual) || str(o.description);
        if (!narration && !visual) continue;
        const camera = toCamera(o.camera, cams);
        cams.push(camera);
        const refs = Array.isArray(o.characters) ? o.characters : [];
        const characterIds = [...new Set(refs.map((x) => idMap.get(str(x).toLowerCase()) ?? idMap.get(slug(str(x)))).filter((x): x is string => !!x))];
        shots.push({
            id: newId(),
            narration,
            visual: visual || narration,
            action: str(o.action) || str(o.motion),
            camera,
            durationSec: estimateDuration(narration),
            characterIds,
            keyframes: [],
            clips: [],
            sfx: SFX_NAMES.includes(str(o.sfx).toLowerCase() as SfxName) ? (str(o.sfx).toLowerCase() as SfxName) : 'none'
        });
    }
    if (shots.length === 0) throw new Error('The AI returned no usable shots. Try again, or try a different model.');

    const joined = shots
        .map((s) => s.narration)
        .filter(Boolean)
        .join(' ');
    return {
        title: str(r.title) || topic,
        // The shot lines are the source of truth for timing; fall back to the model's full narration only if empty.
        narration: joined || str(r.narration),
        characters,
        shots
    };
}

export function normalizeFactCheck(raw: unknown): FactClaim[] {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const claims: FactClaim[] = [];
    for (const c of Array.isArray(r.claims) ? r.claims : []) {
        const o = (c ?? {}) as Record<string, unknown>;
        const claim = str(o.claim);
        if (!claim) continue;
        const st = str(o.status).toLowerCase();
        const status = st === 'ok' || st === 'false' ? st : 'uncertain';
        claims.push({ claim, status, note: str(o.note) });
    }
    return claims;
}

/** Apply the fact-fix pass: replace the given lines (by index), ignoring anything malformed. Returns changed indexes. */
export function applyFactFixes(shots: Shot[], raw: unknown): number[] {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const changed: number[] = [];
    for (const l of Array.isArray(r.lines) ? r.lines : []) {
        const o = (l ?? {}) as Record<string, unknown>;
        const i = Number(o.index);
        const text = str(o.narration);
        if (!Number.isInteger(i) || !shots[i] || !text || text === shots[i].narration) continue;
        if (wordCount(text) > wordCount(shots[i].narration) * 2 + 4) continue; // reject runaway rewrites
        shots[i].narration = text;
        shots[i].durationSec = estimateDuration(text);
        changed.push(i);
    }
    return changed;
}
