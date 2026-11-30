import { cancelJobs, listJobs } from '@/lib/queue';
import { deleteProject, getProject } from '@/lib/storage';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
    const { id } = await params;
    const project = await getProject(id);
    if (!project) return Response.json({ error: 'Not found' }, { status: 404 });
    const all = await listJobs();
    const jobs = all.filter((j) => j.projectId === id).slice(-60);
    // How many jobs from OTHER projects are ahead in the queue (the GPU does one thing at a time).
    const firstMine = all.findIndex((j) => j.projectId === id && (j.status === 'queued' || j.status === 'running'));
    const ahead = firstMine < 0 ? 0 : all.slice(0, firstMine).filter((j) => j.status === 'queued' || j.status === 'running').length;
    return Response.json({ project, jobs, ahead });
}

export async function DELETE(_req: Request, { params }: Ctx) {
    const { id } = await params;
    await cancelJobs((j) => j.projectId === id);
    await deleteProject(id);
    return Response.json({ ok: true });
}
