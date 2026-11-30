import { followUpJobs } from '@/lib/pipeline';
import { cancelJobs, enqueue } from '@/lib/queue';
import { estimateDuration } from '@/lib/script';
import { getProject, updateProject } from '@/lib/storage';
import { STYLE_PRESETS } from '@/lib/styles';
import { VOICES } from '@/lib/providers/tts';
import { CAMERA_MOVES, SFX_NAMES, type CameraMove, type MotionEngine, type SfxName } from '@/lib/types';

export const dynamic = 'force-dynamic';

type Body = {
    action: string;
    shotId?: string;
    characterId?: string;
    assetId?: string;
    count?: number;
    visual?: string;
    shotAction?: string;
    narration?: string;
    camera?: string;
    description?: string;
    stylePresetId?: string;
    practice?: boolean;
    engine?: string;
    mode?: string;
    sfx?: string;
    voice?: string;
    voiceSpeed?: number;
    captions?: boolean;
    sfxOn?: boolean;
    music?: string;
    motion?: string;
};

const toEngine = (e: unknown): MotionEngine | undefined => (e === 'ai' || e === 'camera' ? e : undefined);

const bad = (error: string, status = 400) => Response.json({ error }, { status });

/** All shot-board buttons post here: { action: '...', ...details }. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const project = await getProject(id);
    if (!project) return bad('Project not found', 404);
    const b = (await req.json().catch(() => ({}))) as Body;
    const shot = b.shotId ? project.shots.find((s) => s.id === b.shotId) : undefined;
    if (b.shotId && !shot) return bad('Shot not found', 404);

    switch (b.action) {
        case 'regenerate-script': {
            // A new script replaces every shot, so anything still queued for the old shots is pointless.
            await cancelJobs((j) => j.projectId === id);
            await enqueue({ projectId: id, type: 'script', continueAfter: true });
            break;
        }
        case 'generate-missing': {
            await enqueue(...followUpJobs(project));
            break;
        }
        case 'regenerate-keyframe': {
            if (!shot) return bad('shotId required');
            await enqueue({ projectId: id, type: 'keyframe', targetId: shot.id, mode: 'replace' });
            break;
        }
        case 'add-variations': {
            if (!shot) return bad('shotId required');
            const n = Math.min(3, Math.max(1, Number(b.count) || 2));
            await enqueue(...Array.from({ length: n }, () => ({ projectId: id, type: 'keyframe' as const, targetId: shot.id, mode: 'variation' as const })));
            break;
        }
        case 'regenerate-all-keyframes': {
            await enqueue(...project.shots.map((s) => ({ projectId: id, type: 'keyframe' as const, targetId: s.id, mode: 'replace' as const })));
            break;
        }
        case 'select-keyframe': {
            await updateProject(id, (p) => {
                const s = p.shots.find((x) => x.id === b.shotId);
                if (s && s.keyframes.some((k) => k.id === b.assetId)) s.selectedKeyframeId = b.assetId;
            });
            break;
        }
        case 'delete-keyframe': {
            await updateProject(id, (p) => {
                const s = p.shots.find((x) => x.id === b.shotId);
                if (!s) return;
                s.keyframes = s.keyframes.filter((k) => k.id !== b.assetId);
                if (s.selectedKeyframeId === b.assetId) s.selectedKeyframeId = s.keyframes.at(-1)?.id;
            });
            break;
        }
        case 'update-shot': {
            await updateProject(id, (p) => {
                const s = p.shots.find((x) => x.id === b.shotId);
                if (!s) return;
                if (typeof b.visual === 'string' && b.visual.trim()) s.visual = b.visual.trim().slice(0, 2000);
                if (typeof b.shotAction === 'string') s.action = b.shotAction.trim().slice(0, 1000);
                if (typeof b.narration === 'string' && b.narration.trim()) {
                    s.narration = b.narration.trim().slice(0, 500);
                    s.durationSec = estimateDuration(s.narration);
                    if (p.script) p.script.narration = p.shots.map((x) => x.narration).join(' ');
                }
                if (CAMERA_MOVES.includes(b.camera as CameraMove)) s.camera = b.camera as CameraMove;
                if (SFX_NAMES.includes(b.sfx as SfxName)) s.sfx = b.sfx as SfxName;
            });
            break;
        }
        case 'update-character': {
            await updateProject(id, (p) => {
                const c = p.characters.find((x) => x.id === b.characterId);
                if (c && typeof b.description === 'string' && b.description.trim()) c.description = b.description.trim().slice(0, 2000);
            });
            break;
        }
        case 'regenerate-reference': {
            if (!project.characters.some((c) => c.id === b.characterId)) return bad('Character not found', 404);
            await enqueue({ projectId: id, type: 'reference', targetId: b.characterId });
            break;
        }
        case 'update-settings': {
            await updateProject(id, (p) => {
                if (STYLE_PRESETS.some((s) => s.id === b.stylePresetId)) p.settings.stylePresetId = b.stylePresetId!;
                if (typeof b.practice === 'boolean') p.settings.practice = b.practice;
                if (VOICES.some((v) => v.id === b.voice)) p.settings.voice = b.voice!;
                if (typeof b.voiceSpeed === 'number') p.settings.voiceSpeed = Math.min(1.4, Math.max(0.8, Math.round(b.voiceSpeed * 100) / 100));
                if (typeof b.captions === 'boolean') p.settings.captions = b.captions;
                if (typeof b.sfxOn === 'boolean') p.settings.sfx = b.sfxOn;
                if (typeof b.music === 'string') p.settings.music = b.music.replace(/[\\/]/g, '');
                if (toEngine(b.motion)) p.settings.motion = toEngine(b.motion)!;
            });
            break;
        }
        // ---- Phase 2: animation ----
        case 'animate': {
            if (!shot) return bad('shotId required');
            if (!shot.keyframes.length) return bad('Render the image first.');
            const n = b.mode === 'variation' ? Math.min(3, Math.max(1, Number(b.count) || 2)) : 1;
            const mode = b.mode === 'variation' ? ('variation' as const) : ('replace' as const);
            await enqueue(...Array.from({ length: n }, () => ({ projectId: id, type: 'clip' as const, targetId: shot.id, mode, engine: toEngine(b.engine) })));
            break;
        }
        case 'animate-all': {
            const todo = project.shots.filter((s) => s.keyframes.length && (b.mode === 'all' || !s.clips.length));
            if (!todo.length) return bad('Nothing to animate — every shot with an image already has a clip.');
            await enqueue(...todo.map((s) => ({ projectId: id, type: 'clip' as const, targetId: s.id, mode: 'replace' as const, engine: toEngine(b.engine) })));
            break;
        }
        case 'select-clip': {
            await updateProject(id, (p) => {
                const s = p.shots.find((x) => x.id === b.shotId);
                if (s && s.clips.some((k) => k.id === b.assetId)) s.selectedClipId = b.assetId;
            });
            break;
        }
        case 'delete-clip': {
            await updateProject(id, (p) => {
                const s = p.shots.find((x) => x.id === b.shotId);
                if (!s) return;
                s.clips = s.clips.filter((k) => k.id !== b.assetId);
                if (s.selectedClipId === b.assetId) s.selectedClipId = s.clips.at(-1)?.id;
            });
            break;
        }
        case 'use-still': {
            // Use the camera move over the still image instead of a clip for this shot.
            await updateProject(id, (p) => {
                const s = p.shots.find((x) => x.id === b.shotId);
                if (s) s.selectedClipId = undefined;
            });
            break;
        }
        // ---- Phase 3: narration + final video ----
        case 'voice': {
            await enqueue({ projectId: id, type: 'voice' });
            break;
        }
        case 'render': {
            if (!project.shots.length) return bad('Write the script first.');
            await enqueue({ projectId: id, type: 'render' });
            break;
        }
        case 'delete-render': {
            await updateProject(id, (p) => {
                p.renders = p.renders.filter((r) => r.id !== b.assetId);
            });
            break;
        }
        case 'cancel-jobs': {
            await cancelJobs((j) => j.projectId === id);
            break;
        }
        default:
            return bad(`Unknown action "${b.action}"`);
    }
    return Response.json({ ok: true });
}
