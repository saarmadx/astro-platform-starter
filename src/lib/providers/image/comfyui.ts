import path from 'node:path';
import type { Config } from '../../config';
import { ComfyClient } from '../comfy-client';
import type { HealthStatus, ImageProvider, ImageRequest, ImageResult } from '../types';
import { fillWorkflow, loadWorkflow, usesToken } from './workflows';

export { describeComfyError } from '../comfy-client';

/** Free local image generation via a running ComfyUI (https://github.com/comfyanonymous/ComfyUI). */
export class ComfyUIImage implements ImageProvider {
    readonly name: string;
    private client: ComfyClient;
    constructor(
        private cfg: Config['comfyui'],
        pollMs = 1000
    ) {
        this.name = `comfyui:${cfg.workflow}`;
        this.client = new ComfyClient(cfg.url, pollMs);
    }

    async generate(req: ImageRequest): Promise<ImageResult> {
        const workflow = await loadWorkflow(this.cfg);
        let ref = '';
        if (usesToken(workflow, '__REF_IMAGE__')) {
            if (!req.referenceImages?.length) throw new Error('This ComfyUI workflow needs a reference image, but the shot has no character with a reference image.');
            ref = await this.client.upload(req.referenceImages[0]);
        }
        const prompt = fillWorkflow(workflow, {
            __PROMPT__: req.prompt,
            __NEGATIVE__: req.negative,
            __SEED__: req.seed,
            __WIDTH__: req.width,
            __HEIGHT__: req.height,
            __REF_IMAGE__: ref
        });
        const out = await this.client.run(prompt, this.cfg.timeoutMs);
        return { data: out.data, ext: path.extname(out.filename).slice(1) || 'png' };
    }

    freeMemory(): Promise<void> {
        return this.client.freeMemory();
    }

    health(): Promise<HealthStatus> {
        return this.client.health('ComfyUI (images)', `workflow "${this.cfg.workflow}"`);
    }
}
