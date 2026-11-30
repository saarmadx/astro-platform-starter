import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Config } from '../../config';
import { cameraMove } from '../../media/camera';
import { probeDuration } from '../../media/ffmpeg';
import { ComfyClient } from '../comfy-client';
import { fillWorkflow } from '../image/workflows';
import type { HealthStatus, VideoProvider, VideoRequest, VideoResult } from '../types';
import { clipFrames, loadVideoWorkflow } from './workflows';

/** Free, instant "animation": a smooth camera move over the still keyframe (FFmpeg). No GPU needed. */
export class CameraMoveVideo implements VideoProvider {
    readonly name = 'camera-move';
    async animate(req: VideoRequest): Promise<VideoResult> {
        const tmp = path.join(os.tmpdir(), `storyforge-${randomUUID()}.mp4`);
        try {
            await cameraMove(req.image, tmp, req.camera, req.seconds);
            return { data: await fs.readFile(tmp), ext: 'mp4', durationSec: req.seconds };
        } finally {
            await fs.rm(tmp, { force: true });
        }
    }
}

/** Free AI image-to-video in ComfyUI (Wan 2.2 5B or LTX-Video). */
export class ComfyUIVideo implements VideoProvider {
    readonly name: string;
    private client: ComfyClient;
    constructor(
        private url: string,
        private cfg: Config['video'],
        pollMs = 2000
    ) {
        this.name = `comfyui:${cfg.workflow}`;
        this.client = new ComfyClient(url, pollMs);
    }

    async animate(req: VideoRequest, onProgress?: (msg: string) => void): Promise<VideoResult> {
        const workflow = await loadVideoWorkflow(this.cfg);
        const image = await this.client.upload(req.image);
        const frames = clipFrames(req.seconds, this.cfg.fps, this.cfg.maxSeconds);
        const filled = fillWorkflow(workflow, {
            __PROMPT__: req.prompt,
            __NEGATIVE__: req.negative,
            __SEED__: req.seed,
            __WIDTH__: this.cfg.width,
            __HEIGHT__: this.cfg.height,
            __IMAGE__: image,
            __FRAMES__: frames,
            __FPS__: this.cfg.fps
        });
        const out = await this.client.run(filled, this.cfg.timeoutMs, onProgress);
        const ext = path.extname(out.filename).slice(1) || 'mp4';
        // Measure the real length (custom workflows may ignore __FRAMES__).
        const tmp = path.join(os.tmpdir(), `storyforge-${randomUUID()}.${ext}`);
        await fs.writeFile(tmp, out.data);
        let durationSec = frames / this.cfg.fps;
        try {
            durationSec = await probeDuration(tmp);
        } catch {
            /* keep the estimate */
        } finally {
            await fs.rm(tmp, { force: true });
        }
        return { data: out.data, ext, durationSec };
    }

    health(): Promise<HealthStatus> {
        return this.client.health('ComfyUI (video)', `workflow "${this.cfg.workflow}"`);
    }
}
