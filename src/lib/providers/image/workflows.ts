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

export const TOKENS = ['__PROMPT__', '__NEGATIVE__', '__SEED__', '__WIDTH__', '__HEIGHT__', '__REF_IMAGE__', '__IMAGE__', '__FRAMES__', '__FPS__'] as const;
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
