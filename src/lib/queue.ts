import { newId, readJSON, withLock, writeJSON } from './storage';
import type { Job } from './types';

/**
 * Persistent job queue (storage/jobs.json). Jobs run one at a time, oldest first, because the
 * GPU can only hold one model. Finished jobs are kept (trimmed) so the UI can show history.
 */
const FILE = 'jobs.json';
const KEEP_FINISHED = 300;

async function load(): Promise<Job[]> {
    return readJSON<Job[]>(FILE, []);
}

async function mutate<T>(fn: (jobs: Job[]) => T): Promise<T> {
    return withLock('jobs', async () => {
        const jobs = await load();
        const result = fn(jobs);
        const active = jobs.filter((j) => j.status === 'queued' || j.status === 'running');
        const finished = jobs.filter((j) => !(j.status === 'queued' || j.status === 'running')).slice(-KEEP_FINISHED);
        // Array.sort is stable, so jobs created in the same millisecond keep their queue order.
        await writeJSON(FILE, [...finished, ...active].sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
        return result;
    });
}

export type NewJob = Omit<Job, 'id' | 'status' | 'createdAt'>;

export async function enqueue(...items: NewJob[]): Promise<Job[]> {
    return mutate((jobs) => {
        const created = items.map((item) => ({ ...item, id: newId(), status: 'queued' as const, createdAt: new Date().toISOString() }));
        jobs.push(...created);
        return created;
    });
}

export async function listJobs(projectId?: string): Promise<Job[]> {
    const jobs = await load();
    return projectId ? jobs.filter((j) => j.projectId === projectId) : jobs;
}

/** Atomically take the oldest queued job and mark it running. */
export async function claimNext(): Promise<Job | null> {
    return mutate((jobs) => {
        if (jobs.some((j) => j.status === 'running')) return null;
        const next = jobs.find((j) => j.status === 'queued');
        if (!next) return null;
        next.status = 'running';
        next.startedAt = new Date().toISOString();
        return { ...next };
    });
}

export async function updateJob(id: string, patch: Partial<Job>): Promise<void> {
    await mutate((jobs) => {
        const job = jobs.find((j) => j.id === id);
        if (job) Object.assign(job, patch);
    });
}

export async function isCancelled(id: string): Promise<boolean> {
    const job = (await load()).find((j) => j.id === id);
    return !job || job.status === 'cancelled';
}

/** Cancel queued jobs (and flag a running one; its result is discarded when it finishes). */
export async function cancelJobs(filter: (j: Job) => boolean): Promise<number> {
    return mutate((jobs) => {
        let n = 0;
        for (const j of jobs) {
            if ((j.status === 'queued' || j.status === 'running') && filter(j)) {
                j.status = 'cancelled';
                j.finishedAt = new Date().toISOString();
                n++;
            }
        }
        return n;
    });
}

/** After a restart nothing is actually running, so put interrupted jobs back in line. */
export async function requeueInterrupted(): Promise<void> {
    await mutate((jobs) => {
        for (const j of jobs) if (j.status === 'running') Object.assign(j, { status: 'queued', startedAt: undefined, message: 'Restarted' });
    });
}
