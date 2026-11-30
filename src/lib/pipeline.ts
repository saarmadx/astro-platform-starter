import { promises as fs } from 'node:fs';
import path from 'node:path';
import { getConfig } from './config';
import { assembleVideo } from './media/assemble';
import { encodeWAV } from './media/encode';
import { factCheckSystemPrompt, factFixSystemPrompt, factFixUserPrompt, FACT_CHECK_SCHEMA, FACT_FIX_SCHEMA, keyframePrompt, motionPrompt, referencePrompt, scriptSystemPrompt, scriptUserPrompt, SCRIPT_SCHEMA } from './prompts';
import { freeImageGPU, getImageProvider, getLLM, getTTS, getVideoProvider, MockTTS } from './providers';
import { estimateWordTimings } from './timeline';
import { enqueue, isCancelled, updateJob, type NewJob } from './queue';
import { applyFactFixes, normalizeFactCheck, normalizeScript } from './script';
import { getProject, newId, resolveStoragePath, storageRoot, updateProject, writeFileRel } from './storage';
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
        let claims = normalizeFactCheck(fc);
        const flagged = claims.filter((c) => c.status !== 'ok');
        if (flagged.length) {
            // Third pass: rewrite only the lines with wrong or doubtful facts, keeping the style and length.
            if (await isCancelled(job.id)) throw new CancelledError();
            await updateJob(job.id, { message: `Fixing ${flagged.length} doubtful fact(s)…` });
            const fix = await llm.generateJSON({
                system: factFixSystemPrompt(),
                user: factFixUserPrompt(script.shots.map((s) => s.narration), flagged),
                schema: FACT_FIX_SCHEMA,
                temperature: 0.3
            });
            const changed = applyFactFixes(script.shots, fix);
            if (changed.length) {
                script.narration = script.shots.map((s) => s.narration).join(' ');
                claims = claims.map((c) => (c.status === 'ok' ? c : { ...c, note: `${c.note} → Auto-corrected in the script; please double-check.`.trim() }));
            }
        }
        factCheck = { claims, checkedAt: new Date().toISOString() };
    }
    if (await isCancelled(job.id)) throw new CancelledError();

    const updated = await updateProject(project.id, (p) => {
        p.script = { title: script.title, narration: script.narration, factCheck };
        p.characters = script.characters;
        p.shots = script.shots;
    });
    if (job.continueAfter) await enqueue(...followUpJobs(updated));
}

async function saveFile(projectId: string, folder: string, data: Buffer, ext: string): Promise<string> {
    const rel = ['projects', projectId, folder, `${newId()}.${ext}`].join('/');
    await writeFileRel(rel, data);
    return rel;
}
const saveImage = (projectId: string, data: Buffer, ext: string) => saveFile(projectId, 'images', data, ext);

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
    const provider = img.engine === 'kontext' ? `${images.name}+kontext` : images.name;
    const asset: Asset = { id: newId(), path: await saveImage(project.id, img.data, img.ext), provider, seed, prompt, createdAt: new Date().toISOString() };
    await updateProject(project.id, (p) => {
        const s = p.shots.find((x) => x.id === shot.id);
        if (!s) return;
        s.keyframes.push(asset);
        // 'replace' (or the very first image) becomes the chosen one; variations wait for you to pick.
        if (job.mode !== 'variation' || !s.selectedKeyframeId) s.selectedKeyframeId = asset.id;
    });
}

// ---------- Phase 2: animation ----------

async function runClip(job: Job): Promise<void> {
    const project = await requireProject(job.projectId);
    const index = project.shots.findIndex((s) => s.id === job.targetId);
    if (index < 0) throw new Error('Shot no longer exists');
    const shot = project.shots[index];
    const key = shot.keyframes.find((k) => k.id === shot.selectedKeyframeId) ?? shot.keyframes.at(-1);
    if (!key) throw new Error('This shot has no image yet — render the image first.');
    if (key.path.endsWith('.svg')) throw new Error('This image was made by an older practice mode. Click "Regenerate image" first.');

    const engine = job.engine ?? project.settings.motion;
    const video = getVideoProvider(engine, project.settings.practice);
    const { prompt, negative } = motionPrompt(project, shot);
    const seed = randomSeed();
    // Make the clip a bit longer than the line so it can be trimmed cleanly.
    const seconds = Math.round(((shot.voice?.durationSec ?? shot.durationSec) + 0.4) * 10) / 10;
    const label = video.name === 'camera-move' ? 'Camera move' : 'Animating';
    await updateJob(job.id, { message: `${label} shot ${index + 1} (${video.name})…` });
    const out = await video.animate({ image: resolveStoragePath(key.path), prompt, negative, seconds, seed, camera: shot.camera }, (elapsed) =>
        void updateJob(job.id, { message: `${label} shot ${index + 1} (${video.name}) · ${elapsed}` })
    );
    if (await isCancelled(job.id)) throw new CancelledError();
    const asset: Asset = {
        id: newId(),
        path: await saveFile(project.id, 'clips', out.data, out.ext),
        provider: video.name,
        seed,
        prompt,
        createdAt: new Date().toISOString(),
        durationSec: Math.round(out.durationSec * 100) / 100,
        engine: video.name === 'camera-move' ? 'camera' : 'ai'
    };
    await updateProject(project.id, (p) => {
        const s = p.shots.find((x) => x.id === shot.id);
        if (!s) return;
        s.clips.push(asset);
        if (job.mode !== 'variation' || !s.selectedClipId) s.selectedClipId = asset.id;
    });
}

// ---------- Phase 3: narration + final video ----------

/** Make narration for every shot whose line (or voice settings) changed. Each line is its own audio file. */
async function ensureVoices(job: Job): Promise<void> {
    const project = await requireProject(job.projectId);
    const { voice, voiceSpeed, practice } = project.settings;
    let tts = getTTS();
    const wanted = tts.name;
    const stale = project.shots.filter(
        (s) => s.narration.trim() && (!s.voice || s.voice.text !== s.narration || s.voice.voiceId !== voice || s.voice.speed !== voiceSpeed || (s.voice.engine ?? wanted) !== wanted)
    );
    if (!stale.length) return;
    for (const [n, shot] of stale.entries()) {
        if (await isCancelled(job.id)) throw new CancelledError();
        await updateJob(job.id, { message: `Recording narration ${n + 1}/${stale.length} (${tts.name}${n === 0 && tts.name === 'kokoro' ? ' — the first time, the voice model downloads; this can take a few minutes' : ''})…` });
        let speech;
        try {
            speech = await tts.speak(shot.narration, { voice, speed: voiceSpeed });
        } catch (err) {
            // In practice mode, keep going with beeps rather than failing the whole video.
            if (!practice || tts instanceof MockTTS) throw err;
            console.warn('[storyforge] voice failed, using practice beeps:', (err as Error).message);
            tts = new MockTTS();
            speech = await tts.speak(shot.narration, { voice, speed: voiceSpeed });
        }
        const durationSec = speech.samples.length / speech.sampleRate;
        const rel = await saveFile(project.id, 'audio', encodeWAV(speech.samples, speech.sampleRate), 'wav');
        const words = speech.words ?? estimateWordTimings(shot.narration, durationSec);
        await updateProject(project.id, (p) => {
            const s = p.shots.find((x) => x.id === shot.id);
            if (!s) return;
            s.voice = { path: rel, durationSec: Math.round(durationSec * 1000) / 1000, words, text: shot.narration, voiceId: voice, speed: voiceSpeed, engine: tts.name };
            // Real timing replaces the word-count estimate.
            s.durationSec = Math.round(durationSec * 10) / 10;
        });
    }
}

async function runRender(job: Job): Promise<void> {
    await ensureVoices(job);
    const project = await requireProject(job.projectId);
    const cfg = getConfig();
    const renderId = newId();
    const rel = `projects/${project.id}/renders/${renderId}.mp4`;
    const workDir = resolveStoragePath(`projects/${project.id}/renders/work-${renderId}`);
    try {
        const { durationSec } = await assembleVideo(project, {
            storageDir: storageRoot(),
            workDir,
            out: resolveStoragePath(rel),
            captionFont: cfg.captionFont,
            onProgress: (msg) => void updateJob(job.id, { message: msg }),
            isCancelled: () => isCancelled(job.id)
        });
        await updateProject(project.id, (p) => {
            p.renders.push({ id: renderId, path: rel, provider: 'ffmpeg', createdAt: new Date().toISOString(), durationSec: Math.round(durationSec * 10) / 10 });
        });
    } catch (err) {
        await fs.rm(resolveStoragePath(rel), { force: true });
        if (await isCancelled(job.id)) throw new CancelledError();
        throw err;
    } finally {
        await fs.rm(workDir, { recursive: true, force: true });
    }
}

export async function runJob(job: Job): Promise<void> {
    switch (job.type) {
        case 'clip':
            return runClip(job);
        case 'voice':
            return ensureVoices(job);
        case 'render':
            return runRender(job);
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
