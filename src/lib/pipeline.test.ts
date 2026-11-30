import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** End-to-end Phase 1 in practice mode: topic → script → references → keyframes, through the real queue + worker. */
let dir: string;
beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'storyforge-'));
    process.env.STORAGE_DIR = dir;
    process.env.LLM_PROVIDER = 'mock';
    process.env.IMAGE_PROVIDER = 'mock';
    process.env.MOCK_DELAY_MS = '0';
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe('phase 1 pipeline', () => {
    it('turns a topic into a shot board with keyframes', async () => {
        const { saveProject, getProject, newId, resolveStoragePath } = await import('./storage');
        const { enqueue, listJobs, cancelJobs } = await import('./queue');
        const { workOnce } = await import('./worker');

        const id = newId();
        const now = new Date().toISOString();
        await saveProject({ id, topic: 'how bees see color', createdAt: now, updatedAt: now, settings: { targetSeconds: 30, kind: 'facts', stylePresetId: 'cinematic-3d', practice: true }, characters: [], shots: [] });
        await enqueue({ projectId: id, type: 'script', continueAfter: true });

        while (await workOnce());

        const p = (await getProject(id))!;
        expect(p.script?.title).toContain('how bees see color');
        expect(p.script?.factCheck?.claims.length).toBeGreaterThan(0);
        expect(p.shots.length).toBe(10);
        expect(p.characters[0].reference).toBeDefined();
        for (const s of p.shots) {
            expect(s.keyframes).toHaveLength(1);
            expect(s.selectedKeyframeId).toBe(s.keyframes[0].id);
            await stat(resolveStoragePath(s.keyframes[0].path));
        }
        const jobs = await listJobs(id);
        expect(jobs.every((j) => j.status === 'done')).toBe(true);
        expect(jobs.map((j) => j.type)).toEqual(['script', 'reference', ...p.shots.map(() => 'keyframe')]);

        // Variations add options without changing the chosen image.
        const shot = p.shots[0];
        await enqueue({ projectId: id, type: 'keyframe', targetId: shot.id, mode: 'variation' }, { projectId: id, type: 'keyframe', targetId: shot.id, mode: 'variation' });
        while (await workOnce());
        const p2 = (await getProject(id))!;
        expect(p2.shots[0].keyframes).toHaveLength(3);
        expect(p2.shots[0].selectedKeyframeId).toBe(shot.keyframes[0].id);

        // Cancelled jobs never run.
        await enqueue({ projectId: id, type: 'keyframe', targetId: shot.id, mode: 'variation' });
        expect(await cancelJobs((j) => j.projectId === id)).toBe(1);
        expect(await workOnce()).toBe(false);
        expect((await getProject(id))!.shots[0].keyframes).toHaveLength(3);
    });
});
