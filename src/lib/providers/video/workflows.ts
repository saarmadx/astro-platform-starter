import { promises as fs } from 'node:fs';
import type { Config } from '../../config';
import type { Workflow } from '../image/workflows';

/**
 * Built-in image-to-video workflows (ComfyUI API format, core nodes only — needs a recent ComfyUI).
 * If ComfyUI complains about a node, open ComfyUI → Templates → Video, load the matching template,
 * export it with "Export (API)", add the __TOKENS__ (see README) and point COMFYUI_VIDEO_WORKFLOW at the file.
 */

/** Wan 2.2 TI2V 5B — best free quality that fits 8 GB (with RAM offloading). Slow: plan on minutes per clip. */
function wan22(cfg: Config['video']): Workflow {
    return {
        '1': { class_type: 'UNETLoader', inputs: { unet_name: cfg.wanModel, weight_dtype: 'default' } },
        '2': { class_type: 'CLIPLoader', inputs: { clip_name: cfg.wanTextEncoder, type: 'wan', device: 'default' } },
        '3': { class_type: 'VAELoader', inputs: { vae_name: cfg.wanVae } },
        '4': { class_type: 'ModelSamplingSD3', inputs: { model: ['1', 0], shift: 8 } },
        '5': { class_type: 'CLIPTextEncode', inputs: { text: '__PROMPT__', clip: ['2', 0] } },
        '6': { class_type: 'CLIPTextEncode', inputs: { text: '__NEGATIVE__', clip: ['2', 0] } },
        '7': { class_type: 'LoadImage', inputs: { image: '__IMAGE__' } },
        '8': {
            class_type: 'Wan22ImageToVideoLatent',
            inputs: { vae: ['3', 0], width: '__WIDTH__', height: '__HEIGHT__', length: '__FRAMES__', batch_size: 1, start_image: ['7', 0] }
        },
        '9': {
            class_type: 'KSampler',
            inputs: {
                seed: '__SEED__',
                steps: cfg.wanSteps,
                cfg: 5,
                sampler_name: 'uni_pc',
                scheduler: 'simple',
                denoise: 1,
                model: ['4', 0],
                positive: ['5', 0],
                negative: ['6', 0],
                latent_image: ['8', 0]
            }
        },
        '10': { class_type: 'VAEDecode', inputs: { samples: ['9', 0], vae: ['3', 0] } },
        '11': { class_type: 'CreateVideo', inputs: { images: ['10', 0], fps: '__FPS__' } },
        '12': { class_type: 'SaveVideo', inputs: { video: ['11', 0], filename_prefix: 'video/storyforge', format: 'auto', codec: 'auto' } }
    };
}

/** LTX-Video 2B — much faster, lower quality. Good for drafts. */
function ltxv(cfg: Config['video']): Workflow {
    return {
        '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: cfg.ltxCheckpoint } },
        '2': { class_type: 'CLIPLoader', inputs: { clip_name: cfg.ltxTextEncoder, type: 'ltxv', device: 'default' } },
        '3': { class_type: 'CLIPTextEncode', inputs: { text: '__PROMPT__', clip: ['2', 0] } },
        '4': { class_type: 'CLIPTextEncode', inputs: { text: '__NEGATIVE__', clip: ['2', 0] } },
        '5': { class_type: 'LoadImage', inputs: { image: '__IMAGE__' } },
        '6': {
            class_type: 'LTXVImgToVideo',
            inputs: { positive: ['3', 0], negative: ['4', 0], vae: ['1', 2], image: ['5', 0], width: '__WIDTH__', height: '__HEIGHT__', length: '__FRAMES__', batch_size: 1, strength: 1 }
        },
        '7': { class_type: 'LTXVConditioning', inputs: { positive: ['6', 0], negative: ['6', 1], frame_rate: '__FPS__' } },
        '8': { class_type: 'ModelSamplingLTXV', inputs: { model: ['1', 0], max_shift: 2.05, base_shift: 0.95, latent: ['6', 2] } },
        '9': { class_type: 'LTXVScheduler', inputs: { steps: 30, max_shift: 2.05, base_shift: 0.95, stretch: true, terminal: 0.1, latent: ['6', 2] } },
        '10': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
        '11': {
            class_type: 'SamplerCustom',
            inputs: { model: ['8', 0], add_noise: true, noise_seed: '__SEED__', cfg: 3, positive: ['7', 0], negative: ['7', 1], sampler: ['10', 0], sigmas: ['9', 0], latent_image: ['6', 2] }
        },
        '12': { class_type: 'VAEDecode', inputs: { samples: ['11', 0], vae: ['1', 2] } },
        '13': { class_type: 'CreateVideo', inputs: { images: ['12', 0], fps: '__FPS__' } },
        '14': { class_type: 'SaveVideo', inputs: { video: ['13', 0], filename_prefix: 'video/storyforge', format: 'auto', codec: 'auto' } }
    };
}

export async function loadVideoWorkflow(cfg: Config['video']): Promise<Workflow> {
    if (cfg.workflow === 'wan22-5b') return wan22(cfg);
    if (cfg.workflow === 'ltxv') return ltxv(cfg);
    try {
        return JSON.parse(await fs.readFile(cfg.workflow, 'utf8')) as Workflow;
    } catch (err) {
        throw new Error(`Could not load ComfyUI video workflow "${cfg.workflow}". Use "wan22-5b", "ltxv", or a path to an API-format JSON file. (${(err as Error).message})`);
    }
}

/** Frames for a clip: video models want 8n+1 frames (works for both Wan and LTX). */
export function clipFrames(seconds: number, fps: number, maxSeconds: number): number {
    const want = Math.min(seconds, maxSeconds) * fps;
    return Math.max(9, Math.ceil((want - 1) / 8) * 8 + 1);
}
