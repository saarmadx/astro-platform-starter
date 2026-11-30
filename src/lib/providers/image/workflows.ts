import { promises as fs } from 'node:fs';
import type { Config } from '../../config';

/**
 * ComfyUI workflows in "API format" (in ComfyUI: Settings → enable Dev mode, then Workflow → Export (API)).
 * Placeholders are replaced before sending:
 *   "__PROMPT__", "__NEGATIVE__"        → text
 *   "__SEED__", "__WIDTH__", "__HEIGHT__" → numbers (write them as strings in the JSON, e.g. "seed": "__SEED__")
 *   "__REF_IMAGE__"                     → uploaded reference image filename (for LoadImage nodes), optional
 * Video workflows additionally get:
 *   "__IMAGE__"                         → the uploaded keyframe (LoadImage node)
 *   "__FRAMES__", "__FPS__"             → clip length in frames, frames per second
 */
export type Workflow = Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: unknown }>;

export const TOKENS = ['__PROMPT__', '__NEGATIVE__', '__SEED__', '__WIDTH__', '__HEIGHT__', '__REF_IMAGE__', '__REF_IMAGE_2__', '__IMAGE__', '__FRAMES__', '__FPS__'] as const;
export type TokenValues = Partial<Record<(typeof TOKENS)[number], string | number>>;

/** Deep-replace tokens. A value that is exactly a token takes the token's type (number stays number). */
export function fillWorkflow<T>(node: T, values: TokenValues): T {
    if (typeof node === 'string') {
        if (node in values) return values[node as keyof TokenValues] as T;
        let out: string = node;
        for (const [k, v] of Object.entries(values)) if (out.includes(k)) out = out.split(k).join(String(v));
        return out as T;
    }
    if (Array.isArray(node)) return node.map((n) => fillWorkflow(n, values)) as T;
    if (node && typeof node === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(node)) out[k] = fillWorkflow(v, values);
        return out as T;
    }
    return node;
}

export function usesToken(workflow: Workflow, token: string): boolean {
    return JSON.stringify(workflow).includes(token);
}

/** SDXL: only built-in ComfyUI nodes. Good quality on 8 GB VRAM. */
function sdxl(cfg: Config['comfyui']): Workflow {
    return {
        '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: cfg.sdxlCheckpoint } },
        '5': { class_type: 'EmptyLatentImage', inputs: { width: '__WIDTH__', height: '__HEIGHT__', batch_size: 1 } },
        '6': { class_type: 'CLIPTextEncode', inputs: { text: '__PROMPT__', clip: ['4', 1] } },
        '7': { class_type: 'CLIPTextEncode', inputs: { text: '__NEGATIVE__', clip: ['4', 1] } },
        '3': {
            class_type: 'KSampler',
            inputs: {
                seed: '__SEED__',
                steps: 30,
                cfg: 6,
                sampler_name: 'dpmpp_2m',
                scheduler: 'karras',
                denoise: 1,
                model: ['4', 0],
                positive: ['6', 0],
                negative: ['7', 0],
                latent_image: ['5', 0]
            }
        },
        '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
        '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'storyforge', images: ['8', 0] } }
    };
}

/** FLUX.1 schnell, compressed (GGUF) so it fits 8 GB. Needs the "ComfyUI-GGUF" custom node. Ignores the negative prompt. */
function fluxSchnellGGUF(cfg: Config['comfyui']): Workflow {
    return {
        '1': { class_type: 'UnetLoaderGGUF', inputs: { unet_name: cfg.fluxUnet } },
        '2': { class_type: 'DualCLIPLoader', inputs: { clip_name1: cfg.fluxClipT5, clip_name2: cfg.fluxClipL, type: 'flux' } },
        '3': { class_type: 'VAELoader', inputs: { vae_name: cfg.fluxVae } },
        '4': { class_type: 'CLIPTextEncode', inputs: { text: '__PROMPT__', clip: ['2', 0] } },
        '5': { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['2', 0] } },
        '6': { class_type: 'EmptySD3LatentImage', inputs: { width: '__WIDTH__', height: '__HEIGHT__', batch_size: 1 } },
        '7': {
            class_type: 'KSampler',
            inputs: {
                seed: '__SEED__',
                steps: 4,
                cfg: 1,
                sampler_name: 'euler',
                scheduler: 'simple',
                denoise: 1,
                model: ['1', 0],
                positive: ['4', 0],
                negative: ['5', 0],
                latent_image: ['6', 0]
            }
        },
        '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['3', 0] } },
        '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'storyforge', images: ['8', 0] } }
    };
}

/** FLUX.1 dev, compressed (GGUF) — the best free image quality that fits 8 GB. Needs the "ComfyUI-GGUF" add-on. */
function fluxDevGGUF(cfg: Config['comfyui']): Workflow {
    return {
        '1': { class_type: 'UnetLoaderGGUF', inputs: { unet_name: cfg.fluxUnet } },
        '2': { class_type: 'DualCLIPLoader', inputs: { clip_name1: cfg.fluxClipT5, clip_name2: cfg.fluxClipL, type: 'flux' } },
        '3': { class_type: 'VAELoader', inputs: { vae_name: cfg.fluxVae } },
        '4': { class_type: 'CLIPTextEncode', inputs: { text: '__PROMPT__', clip: ['2', 0] } },
        '5': { class_type: 'FluxGuidance', inputs: { conditioning: ['4', 0], guidance: 3.5 } },
        '6': { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['2', 0] } },
        '7': { class_type: 'EmptySD3LatentImage', inputs: { width: '__WIDTH__', height: '__HEIGHT__', batch_size: 1 } },
        '8': {
            class_type: 'KSampler',
            inputs: {
                seed: '__SEED__',
                steps: cfg.fluxSteps,
                cfg: 1,
                sampler_name: 'euler',
                scheduler: 'beta',
                denoise: 1,
                model: ['1', 0],
                positive: ['5', 0],
                negative: ['6', 0],
                latent_image: ['7', 0]
            }
        },
        '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } },
        '10': { class_type: 'SaveImage', inputs: { filename_prefix: 'storyforge', images: ['9', 0] } }
    };
}

/**
 * FLUX.1 Kontext dev (GGUF): draws a NEW shot while keeping the character(s) from 1–2 reference pictures
 * (same face, hair, clothes). Core ComfyUI nodes + the "ComfyUI-GGUF" add-on. References come in as
 * __REF_IMAGE__ and __REF_IMAGE_2__.
 */
export function fluxKontextGGUF(cfg: Config['comfyui'], refCount: number): Workflow {
    const wf: Workflow = {
        '1': { class_type: 'UnetLoaderGGUF', inputs: { unet_name: cfg.kontextUnet } },
        '2': { class_type: 'DualCLIPLoader', inputs: { clip_name1: cfg.fluxClipT5, clip_name2: cfg.fluxClipL, type: 'flux' } },
        '3': { class_type: 'VAELoader', inputs: { vae_name: cfg.fluxVae } },
        '4': { class_type: 'CLIPTextEncode', inputs: { text: '__PROMPT__', clip: ['2', 0] } }
    };
    let cond: [string, number] = ['4', 0];
    for (let i = 0; i < Math.min(2, Math.max(1, refCount)); i++) {
        const token = i === 0 ? '__REF_IMAGE__' : '__REF_IMAGE_2__';
        const n = 10 + i * 10;
        wf[String(n)] = { class_type: 'LoadImage', inputs: { image: token } };
        wf[String(n + 1)] = { class_type: 'FluxKontextImageScale', inputs: { image: [String(n), 0] } };
        wf[String(n + 2)] = { class_type: 'VAEEncode', inputs: { pixels: [String(n + 1), 0], vae: ['3', 0] } };
        wf[String(n + 3)] = { class_type: 'ReferenceLatent', inputs: { conditioning: cond, latent: [String(n + 2), 0] } };
        cond = [String(n + 3), 0];
    }
    Object.assign(wf, {
        '5': { class_type: 'FluxGuidance', inputs: { conditioning: cond, guidance: 2.5 } },
        '6': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['4', 0] } },
        '7': { class_type: 'EmptySD3LatentImage', inputs: { width: '__WIDTH__', height: '__HEIGHT__', batch_size: 1 } },
        '8': {
            class_type: 'KSampler',
            inputs: {
                seed: '__SEED__',
                steps: cfg.kontextSteps,
                cfg: 1,
                sampler_name: 'euler',
                scheduler: 'simple',
                denoise: 1,
                model: ['1', 0],
                positive: ['5', 0],
                negative: ['6', 0],
                latent_image: ['7', 0]
            }
        },
        '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['3', 0] } },
        '99': { class_type: 'SaveImage', inputs: { filename_prefix: 'storyforge', images: ['9', 0] } }
    });
    return wf;
}

export async function loadWorkflow(cfg: Config['comfyui']): Promise<Workflow> {
    if (cfg.workflow === 'flux-dev-gguf') return fluxDevGGUF(cfg);
    if (cfg.workflow === 'sdxl') return sdxl(cfg);
    if (cfg.workflow === 'flux-schnell-gguf') return fluxSchnellGGUF(cfg);
    try {
        return JSON.parse(await fs.readFile(cfg.workflow, 'utf8')) as Workflow;
    } catch (err) {
        throw new Error(`Could not load ComfyUI workflow "${cfg.workflow}". Use "flux-dev-gguf", "flux-schnell-gguf", "sdxl", or a path to an API-format JSON file. (${(err as Error).message})`);
    }
}
