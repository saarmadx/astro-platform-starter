import path from 'node:path';
import type { Config } from '../../config';
import { ComfyClient } from '../comfy-client';
import type { HealthStatus, ImageProvider, ImageRequest, ImageResult } from '../types';
import { fillWorkflow, fluxKontextGGUF, loadWorkflow, usesToken } from './workflows';

export { describeComfyError } from '../comfy-client';

const BUILT_IN = ['flux-dev-gguf', 'flux-schnell-gguf', 'sdxl'];

/** Wording that tells Kontext to keep the referenced character(s) and draw a new shot. */
export function kontextPrompt(prompt: string, refCount: number): string {
    const who = refCount > 1 ? 'these exact same characters' : 'this exact same character';
    return `Keep ${who} — identical face, eyes, hairstyle, hair color, skin tone, body shape and clothing — and show them in a completely new shot. New shot: ${prompt}`;
}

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
        const refs = req.referenceImages ?? [];
        // Same character in every shot: redraw from the character's reference picture with FLUX Kontext.
        if (refs.length && this.cfg.characterConsistency === 'kontext' && BUILT_IN.includes(this.cfg.workflow)) {
            try {
                return await this.run(fluxKontextGGUF(this.cfg, refs.length), { ...req, prompt: kontextPrompt(req.prompt, Math.min(2, refs.length)) }, refs.slice(0, 2), 'kontext');
            } catch (err) {
                const msg = (err as Error).message;
                // Kontext model not downloaded (or ComfyUI too old): fall back to the normal workflow instead of failing.
                if (!/value not in list|does not exist|not found/i.test(msg)) throw err;
                console.warn(`[storyforge] FLUX Kontext unavailable, drawing without the reference picture: ${msg}`);
            }
        }
        const workflow = await loadWorkflow(this.cfg);
        if (usesToken(workflow, '__REF_IMAGE__') && !refs.length) {
            throw new Error('This ComfyUI workflow needs a reference image, but the shot has no character with a reference image.');
        }
        return this.run(workflow, req, usesToken(workflow, '__REF_IMAGE__') ? refs.slice(0, 2) : [], this.cfg.workflow);
    }

    private async run(workflow: object, req: ImageRequest, refs: string[], used: string): Promise<ImageResult> {
        const uploaded = await Promise.all(refs.map((r) => this.client.upload(r)));
        const prompt = fillWorkflow(workflow, {
            __PROMPT__: req.prompt,
            __NEGATIVE__: req.negative,
            __SEED__: req.seed,
            __WIDTH__: req.width,
            __HEIGHT__: req.height,
            __REF_IMAGE__: uploaded[0] ?? '',
            __REF_IMAGE_2__: uploaded[1] ?? uploaded[0] ?? ''
        });
        const out = await this.client.run(prompt, this.cfg.timeoutMs);
        return { data: out.data, ext: path.extname(out.filename).slice(1) || 'png', engine: used };
    }

    freeMemory(): Promise<void> {
        return this.client.freeMemory();
    }

    health(): Promise<HealthStatus> {
        return this.client.health('ComfyUI (images)', `workflow "${this.cfg.workflow}"${this.cfg.characterConsistency === 'kontext' ? ' + Kontext characters' : ''}`);
    }
}
