import { CancelledError, runJob } from './pipeline';
import { claimNext, isCancelled, requeueInterrupted, updateJob } from './queue';

/**
 * Background worker: runs inside the Next.js server process, one job at a time.
 * Started once from src/instrumentation.ts.
 */
const g = globalThis as unknown as { __storyforgeWorker?: boolean };

export async function workOnce(): Promise<boolean> {
    const job = await claimNext();
    if (!job) return false;
    try {
        await runJob(job);
        if (!(await isCancelled(job.id))) await updateJob(job.id, { status: 'done', message: undefined, finishedAt: new Date().toISOString() });
    } catch (err) {
        if (err instanceof CancelledError || (await isCancelled(job.id))) return true;
        console.error(`[storyforge] job ${job.type} ${job.id} failed:`, err);
        await updateJob(job.id, { status: 'failed', error: (err as Error).message, message: undefined, finishedAt: new Date().toISOString() });
    }
    return true;
}

export function startWorker(): void {
    if (g.__storyforgeWorker) return;
    g.__storyforgeWorker = true;
    const loop = async () => {
        try {
            await requeueInterrupted();
        } catch (err) {
            console.error('[storyforge] could not read job queue:', err);
        }
        for (;;) {
            let worked = false;
            try {
                worked = await workOnce();
            } catch (err) {
                console.error('[storyforge] worker error:', err);
            }
            if (!worked) await new Promise((r) => setTimeout(r, 1000));
        }
    };
    void loop();
    console.log('[storyforge] background worker started');
}
