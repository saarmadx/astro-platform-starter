import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from './types';

/** End-to-end Phase 1 in practice mode: topic → script → references → keyframes, through the real queue + worker. */
let dir: string;
beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'storyforge-'));
    process.env.STORAGE_DIR = dir;
    process.env.LLM_PROVIDER = 'mock';
    process.env.IMAGE_PROVIDER = 'mock';
    process.env.TTS_PROVIDER = 'mock';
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
        await saveProject({ id, topic: 'how bees see color', createdAt: now, updatedAt: now, settings: { ...DEFAULT_SETTINGS, targetSeconds: 30, kind: 'facts', stylePresetId: 'cinematic-3d', practice: true }, characters: [], shots: [], renders: [] });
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

    it('phases 2 + 3: animates shots, records narration and assembles a 1080x1920 MP4', async () => {
        const { saveProject, getProject, newId, resolveStoragePath } = await import('./storage');
        const { enqueue, listJobs } = await import('./queue');
        const { workOnce } = await import('./worker');
        const { run } = await import('./media/ffmpeg');
        const { buildTimeline } = await import('./timeline');

        const id = newId();
        const now = new Date().toISOString();
        await saveProject({ id, topic: 'why cats purr', createdAt: now, updatedAt: now, settings: { ...DEFAULT_SETTINGS, targetSeconds: 30, kind: 'story', stylePresetId: 'cinematic-3d', practice: true }, characters: [], shots: [], renders: [] });
        await enqueue({ projectId: id, type: 'script', continueAfter: true });
        while (await workOnce());

        let p = (await getProject(id))!;
        // Narration first (gives exact shot lengths), then animate two shots, then render.
        await enqueue({ projectId: id, type: 'voice' });
        await enqueue({ projectId: id, type: 'clip', targetId: p.shots[0].id, mode: 'replace' }, { projectId: id, type: 'clip', targetId: p.shots[1].id, mode: 'replace', engine: 'camera' });
        await enqueue({ projectId: id, type: 'render' });
        while (await workOnce());

        const failed = (await listJobs(id)).filter((j) => j.status === 'failed');
        expect(failed.map((j) => j.error)).toEqual([]);
        p = (await getProject(id))!;
        expect(p.shots.every((s) => s.voice && s.voice.words.length > 0)).toBe(true);
        expect(p.shots[0].clips).toHaveLength(1);
        expect(p.shots[0].selectedClipId).toBe(p.shots[0].clips[0].id);
        expect(p.renders).toHaveLength(1);

        const file = resolveStoragePath(p.renders[0].path);
        const info = JSON.parse(await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', file]));
        const video = info.streams.find((x: { codec_type: string }) => x.codec_type === 'video');
        expect(video).toMatchObject({ width: 1080, height: 1920 });
        expect(info.streams.some((x: { codec_type: string }) => x.codec_type === 'audio')).toBe(true);
        expect(Number(info.format.duration)).toBeCloseTo(buildTimeline(p.shots).total, 0);
        // Temporary render files are cleaned up.
        const left = await import('node:fs/promises').then((f) => f.readdir(path.dirname(file)));
        expect(left.filter((n) => n.startsWith('work-'))).toEqual([]);
    }, 180_000);
});
