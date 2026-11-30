import { getStylePreset } from './styles';
import type { CameraMove, Character, FactClaim, Project, Shot, TopicKind } from './types';

/** How each camera move translates into the framing of the FIRST frame of the shot. */
export const CAMERA_FRAMING: Record<CameraMove, string> = {
    'push-in': 'medium shot, subject centered, room to move closer',
    'pull-out': 'tight close-up on the subject',
    orbit: 'three-quarter view of the subject, dynamic angle',
    macro: 'extreme macro close-up, tiny details filling the frame, very shallow depth of field',
    cutaway: 'cross-section cutaway view revealing the inside, x-ray style transparency',
    pan: 'wide establishing shot, subject slightly off-center',
    tilt: 'low angle looking up at the subject',
    tracking: 'side view of the subject in motion',
    static: 'carefully composed hero shot'
};

export function keyframePrompt(project: Project, shot: Shot): { prompt: string; negative: string } {
    const style = getStylePreset(project.settings.stylePresetId);
    const chars = shot.characterIds
        .map((id) => project.characters.find((c) => c.id === id))
        .filter((c): c is Character => !!c)
        .map((c) => `${c.name}: ${c.description}`);
    const prompt = [shot.visual, CAMERA_FRAMING[shot.camera], ...chars, style.prompt].filter(Boolean).join('. ');
    return { prompt, negative: style.negative };
}

/** How each camera move is described to the image-to-video model. */
export const CAMERA_MOTION: Record<CameraMove, string> = {
    'push-in': 'slow smooth camera push-in toward the subject',
    'pull-out': 'slow smooth camera pull-back revealing more of the scene',
    orbit: 'smooth camera orbit around the subject',
    macro: 'slow macro push-in, tiny details moving, shallow focus',
    cutaway: 'the cutaway view reveals the inside, internal parts moving and working',
    pan: 'slow lateral camera pan across the scene',
    tilt: 'slow camera tilt upward',
    tracking: 'camera tracks alongside the moving subject',
    static: 'locked-off camera, subtle natural motion in the scene'
};

export const VIDEO_NEGATIVE =
    'static image, frozen, still frame, morphing, warping, distortion, flicker, jitter, sudden cuts, text, captions, watermark, logo, blurry, low quality, deformed, extra limbs, cartoon';

export function motionPrompt(project: Project, shot: Shot): { prompt: string; negative: string } {
    const style = getStylePreset(project.settings.stylePresetId);
    return {
        // Video models follow the action most closely when it comes first.
        prompt: [shot.action, shot.visual, `${CAMERA_MOTION[shot.camera]}, smooth cinematic motion, realistic physics`, style.prompt].filter(Boolean).join('. '),
        negative: VIDEO_NEGATIVE
    };
}

export function referencePrompt(project: Project, character: Character): { prompt: string; negative: string } {
    const style = getStylePreset(project.settings.stylePresetId);
    return {
        prompt: `Character / object reference sheet: ${character.name}, ${character.description}. Full view, centered, neutral pose, plain soft background. ${style.prompt}`,
        negative: style.negative
    };
}

// ---------- Script generation (LLM) ----------

export const WORDS_PER_SECOND = 2.7;

export function scriptSystemPrompt(): string {
    return `You write narration and shot lists for viral vertical 3D-animated explainer Shorts.
The visual style is realistic, highly detailed 3D renders with cinematic soft lighting, dramatic close-ups,
macro shots and cutaway / x-ray views that show the inside of bodies and objects.
The narration is ONE energetic narrator: short punchy sentences, vivid, often speaking to the viewer as "you".

Rules:
- The FIRST line is the hook and must land in under 2 seconds: a shocking question, a strange fact, or an "imagine you..." setup.
- Then a fast, escalating, fact-driven story. Every line adds something new. No filler, no "in this video".
- End with a twist or payoff line that makes people want to rewatch.
- Split the narration into shots. Each shot covers 4 to 10 words of narration (about 1.5 to 4 seconds).
  Reading the shots' narration in order must give exactly the full narration.
- The pictures must SHOW what the narration says. If the line says "she looked into the mirror", the shot shows her
  looking into the mirror; if it says "your heart pumps faster", we see the heart pumping faster.
- Each shot's "visual" describes ONE single frame concretely: the subject, materials, setting and lighting,
  as a photoreal 3D render. No text, labels, captions or logos in the image. Never mention real creators or brands.
- Each shot's "action" describes what MOVES during the 2–5 second clip that starts from that frame, as one clear,
  physical, continuous motion that acts out that shot's narration line: who or what moves, how, and how fast.
  People and animals should really move when the story calls for it: walking toward the camera, turning around,
  reaching for something, blinking, breathing, their expression changing (fear, surprise, a smile). Example: "the man slowly bends his fingers until
  the knuckle cracks, tiny gas bubbles burst inside the joint". Keep it simple — one main motion, no scene changes,
  no new characters appearing, nothing that needs more than 5 seconds. Describe people's motion precisely
  ("she slowly turns her head to the left and her eyes widen in fear"), not vaguely ("she reacts"). Every shot needs some motion, even if subtle
  (drifting particles, breathing, a slow turn).
- "camera" is one of: push-in, pull-out, orbit, macro, cutaway, pan, tilt, tracking, static.
  Use macro and cutaway often, vary the moves, never the same move three times in a row.
- "sfx" is one subtle sound effect for the cut into that shot: none, whoosh, impact, pop, riser, shimmer, heartbeat.
  Use whoosh for fast moves, impact for big reveals, pop for small things appearing, riser before the twist,
  shimmer for magical/sparkly moments, heartbeat for tension or the body. Use "none" for about a third of the shots.
- "characters" lists recurring characters or objects that must look the same in every shot (a person, an animal,
  an organ, a machine...). Give each a short kebab-case id, a name and a detailed visual description
  (shape, colors, materials, age, clothing...). Shots reference them by id. Use 0 to 3 characters.
  For people, describe them so they can be redrawn identically: age, skin tone, face shape, eye color, hairstyle and
  hair color, exact clothing with colors and patterns. Every shot where a character is visible must list its id.
- Output JSON only, matching the schema.`;
}

export function scriptUserPrompt(topic: string, targetSeconds: number, kind: TopicKind): string {
    const words = Math.round(targetSeconds * WORDS_PER_SECOND);
    const shots = Math.max(6, Math.round(targetSeconds / 3));
    return `Topic: ${topic}
Type: ${kind === 'facts' ? 'fact-based explainer — every fact must be true and verifiable' : 'fictional or narrative story'}
Target length: ${targetSeconds} seconds, about ${words} words of narration, about ${shots} shots.`;
}

export const SCRIPT_SCHEMA = {
    type: 'object',
    properties: {
        title: { type: 'string' },
        narration: { type: 'string' },
        characters: {
            type: 'array',
            items: {
                type: 'object',
                properties: { id: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' } },
                required: ['id', 'name', 'description']
            }
        },
        shots: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    narration: { type: 'string' },
                    visual: { type: 'string' },
                    action: { type: 'string' },
                    camera: { type: 'string', enum: ['push-in', 'pull-out', 'orbit', 'macro', 'cutaway', 'pan', 'tilt', 'tracking', 'static'] },
                    sfx: { type: 'string', enum: ['none', 'whoosh', 'impact', 'pop', 'riser', 'shimmer', 'heartbeat'] },
                    characters: { type: 'array', items: { type: 'string' } }
                },
                required: ['narration', 'visual', 'action', 'camera', 'sfx', 'characters']
            }
        }
    },
    required: ['title', 'narration', 'characters', 'shots']
} as const;

export function factCheckSystemPrompt(): string {
    return `You are a careful fact-checker for short educational videos.
List every factual claim in the narration (numbers, comparisons, cause and effect, "did you know" facts).
For each claim give a status:
- "ok": well established and accurate as worded,
- "uncertain": commonly repeated but disputed, exaggerated, imprecise, or you are not confident,
- "false": wrong as worded.
In "note", explain briefly and, if not ok, suggest a corrected wording. Be strict: when unsure, say "uncertain".
Output JSON only, matching the schema.`;
}

export const FACT_CHECK_SCHEMA = {
    type: 'object',
    properties: {
        claims: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    claim: { type: 'string' },
                    status: { type: 'string', enum: ['ok', 'uncertain', 'false'] },
                    note: { type: 'string' }
                },
                required: ['claim', 'status', 'note']
            }
        }
    },
    required: ['claims']
} as const;

export function factFixSystemPrompt(): string {
    return `You correct facts in the narration of a short explainer video.
You get the numbered narration lines and a list of claims a fact-checker flagged as wrong or doubtful.
Rewrite ONLY the lines that contain a flagged claim so they are accurate, keeping the same energetic style,
the same meaning where possible and about the same number of words (each line is one shot, 4 to 10 words).
If a claim can't be made accurate, soften it ("scientists think…", "up to…") or replace it with a true fact.
Return only the changed lines, with their index. Output JSON only, matching the schema.`;
}

export function factFixUserPrompt(lines: string[], flagged: FactClaim[]): string {
    return `Lines:\n${lines.map((l, i) => `${i}: ${l}`).join('\n')}\n\nFlagged claims:\n${flagged.map((c) => `- [${c.status}] ${c.claim} — ${c.note}`).join('\n')}`;
}

export const FACT_FIX_SCHEMA = {
    type: 'object',
    properties: {
        lines: {
            type: 'array',
            items: { type: 'object', properties: { index: { type: 'integer' }, narration: { type: 'string' } }, required: ['index', 'narration'] }
        }
    },
    required: ['lines']
} as const;
