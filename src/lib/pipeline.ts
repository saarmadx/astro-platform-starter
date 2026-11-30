import path from 'node:path';
import { getConfig } from './config';
import { factCheckSystemPrompt, FACT_CHECK_SCHEMA, keyframePrompt, referencePrompt, scriptSystemPrompt, scriptUserPrompt, SCRIPT_SCHEMA } from './prompts';
import { freeImageGPU, getImageProvider, getLLM } from './providers';
import { enqueue, isCancelled, updateJob, type NewJob } from './queue';
import { normalizeFactCheck, normalizeScript } from './script';
import { getProject, newId, resolveStoragePath, updateProject, writeFileRel } from './storage';
import type { Asset, Job, Project, Script } from './types';

export class CancelledError extends Error {}

const randomSeed = () => Math.floor(Math.random() * 2 ** 31);

async function requireProject(id: string): Promise<Project> {
    const p = await getProject(id);
    if (!p) throw new Error('Project was deleted');
    return p;
}

/** Jobs to create every reference image and every missing keyframe for a project. */
export function followUpJobs(project: Project): NewJob[] {
    const jobs: NewJob[] = project.characters.filter((c) => !c.reference).map((c) => ({ projectId: project.id, type: 'reference' as const, targetId: c.id }));
    for (const s of project.shots) if (s.keyframes.length === 0) jobs.push({ projectId: project.id, type: 'keyframe', targetId: s.id, mode: 'replace' });
    return jobs;
}

async function runScript(job: Job): Promise<void> {
    const project = await requireProject(job.projectId);
    const { topic, settings } = project;
    if (!settings.practice) await freeImageGPU();
    const llm = getLLM(settings.practice);

    await updateJob(job.id, { message: `Writing script with ${llm.name}…` });
    const raw = await llm.generateJSON({ system: scriptSystemPrompt(), user: scriptUserPrompt(topic, settings.targetSeconds, settings.kind), schema: SCRIPT_SCHEMA });
    const script = normalizeScript(raw, topic);

    let factCheck: Script['factCheck'];
    if (settings.kind === 'facts') {
        if (await isCancelled(job.id)) throw new CancelledError();
        await updateJob(job.id, { message: 'Fact-checking…' });
        const fc = await llm.generateJSON({ system: factCheckSystemPrompt(), user: `Narration:\n${script.narration}`, schema: FACT_CHECK_SCHEMA, temperature: 0.2 });
        factCheck = { claims: normalizeFactCheck(fc), checkedAt: new Date().toISOString() };
    }
    if (await isCancelled(job.id)) throw new CancelledError();

    const updated = await updateProject(project.id, (p) => {
        p.script = { title: script.title, narration: script.narration, factCheck };
        p.characters = script.characters;
        p.shots = script.shots;
    });
    if (job.continueAfter) await enqueue(...followUpJobs(updated));
}

async function saveImage(projectId: string, data: Buffer, ext: string): Promise<string> {
    const rel = path.join('projects', projectId, 'images', `${newId()}.${ext}`).split(path.sep).join('/');
    await writeFileRel(rel, data);
    return rel;
}

async function runReference(job: Job): Promise<void> {
    const project = await requireProject(job.projectId);
    const character = project.characters.find((c) => c.id === job.targetId);
    if (!character) throw new Error('Character no longer exists');
    const images = getImageProvider(project.settings.practice);
    const { prompt, negative } = referencePrompt(project, character);
    const seed = randomSeed();
    const { width, height } = getConfig().keyframe;
    await updateJob(job.id, { message: `Drawing reference for ${character.name} (${images.name})…` });
    const img = await images.generate({ prompt, negative, width, height, seed, label: `Reference · ${character.name}` });
    if (await isCancelled(job.id)) throw new CancelledError();
    const asset: Asset = { id: newId(), path: await saveImage(project.id, img.data, img.ext), provider: images.name, seed, prompt, createdAt: new Date().toISOString() };
    await updateProject(project.id, (p) => {
        const c = p.characters.find((x) => x.id === character.id);
        if (c) c.reference = asset;
    });
}

async function runKeyframe(job: Job): Promise<void> {
    const project = await requireProject(job.projectId);
    const index = project.shots.findIndex((s) => s.id === job.targetId);
    if (index < 0) throw new Error('Shot no longer exists');
    const shot = project.shots[index];
    const images = getImageProvider(project.settings.practice);
    const { prompt, negative } = keyframePrompt(project, shot);
    const referenceImages = shot.characterIds
        .map((id) => project.characters.find((c) => c.id === id)?.reference?.path)
        .filter((p): p is string => !!p)
        .map((p) => resolveStoragePath(p));
    const seed = randomSeed();
    const { width, height } = getConfig().keyframe;
    await updateJob(job.id, { message: `Rendering shot ${index + 1} (${images.name})…` });
    const img = await images.generate({ prompt, negative, width, height, seed, referenceImages, label: `Shot ${index + 1} · ${shot.camera}` });
    if (await isCancelled(job.id)) throw new CancelledError();
    const asset: Asset = { id: newId(), path: await saveImage(project.id, img.data, img.ext), provider: images.name, seed, prompt, createdAt: new Date().toISOString() };
    await updateProject(project.id, (p) => {
        const s = p.shots.find((x) => x.id === shot.id);
        if (!s) return;
        s.keyframes.push(asset);
        // 'replace' (or the very first image) becomes the chosen one; variations wait for you to pick.
        if (job.mode !== 'variation' || !s.selectedKeyframeId) s.selectedKeyframeId = asset.id;
    });
}

export async function runJob(job: Job): Promise<void> {
    switch (job.type) {
        case 'script':
            return runScript(job);
        case 'reference':
            return runReference(job);
        case 'keyframe':
            return runKeyframe(job);
        default:
            throw new Error(`Unknown job type ${(job as Job).type}`);
    }
}
