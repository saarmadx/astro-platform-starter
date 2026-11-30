import { enqueue } from '@/lib/queue';
import { listProjects, newId, saveProject } from '@/lib/storage';
import { STYLE_PRESETS } from '@/lib/styles';
import { DEFAULT_SETTINGS, type Project } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function GET() {
    return Response.json(await listProjects());
}

export async function POST(req: Request) {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const topic = typeof body.topic === 'string' ? body.topic.trim() : '';
    if (!topic) return Response.json({ error: 'Please enter a topic or story idea.' }, { status: 400 });
    if (topic.length > 2000) return Response.json({ error: 'Topic is too long (max 2000 characters).' }, { status: 400 });

    const targetSeconds = Math.min(60, Math.max(30, Number(body.targetSeconds) || 45));
    const stylePresetId = STYLE_PRESETS.some((s) => s.id === body.stylePresetId) ? String(body.stylePresetId) : STYLE_PRESETS[0].id;
    const now = new Date().toISOString();
    const project: Project = {
        id: newId(),
        topic,
        createdAt: now,
        updatedAt: now,
        settings: { ...DEFAULT_SETTINGS, targetSeconds, kind: body.kind === 'story' ? 'story' : 'facts', stylePresetId, practice: body.practice === true },
        characters: [],
        shots: [],
        renders: []
    };
    await saveProject(project);
    await enqueue({ projectId: project.id, type: 'script', continueAfter: body.autoKeyframes !== false });
    return Response.json(project, { status: 201 });
}
