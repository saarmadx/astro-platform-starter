import path from 'node:path';

/** All settings come from environment variables (.env.local). Nothing secret is hardcoded. */
export function getConfig() {
    const env = process.env;
    return {
        storageDir: path.resolve(/*turbopackIgnore: true*/ env.STORAGE_DIR || 'storage'),
        llmProvider: (env.LLM_PROVIDER || 'mock') as 'ollama' | 'mock',
        imageProvider: (env.IMAGE_PROVIDER || 'mock') as 'comfyui' | 'mock',
        ollama: {
            url: (env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, ''),
            model: env.OLLAMA_MODEL || 'qwen3:8b'
        },
        comfyui: {
            url: (env.COMFYUI_URL || 'http://127.0.0.1:8188').replace(/\/$/, ''),
            /** Built-in workflow name ('sdxl' | 'flux-schnell-gguf') or a path to an API-format workflow JSON. */
            workflow: env.COMFYUI_WORKFLOW || 'sdxl',
            sdxlCheckpoint: env.COMFYUI_SDXL_CHECKPOINT || 'sd_xl_base_1.0.safetensors',
            fluxUnet: env.COMFYUI_FLUX_UNET || 'flux1-schnell-Q4_K_S.gguf',
            fluxClipT5: env.COMFYUI_FLUX_T5 || 't5xxl_fp8_e4m3fn.safetensors',
            fluxClipL: env.COMFYUI_FLUX_CLIP_L || 'clip_l.safetensors',
            fluxVae: env.COMFYUI_FLUX_VAE || 'ae.safetensors',
            timeoutMs: Number(env.COMFYUI_TIMEOUT_MS || 15 * 60 * 1000)
        },
        /** Keyframe size (9:16). 768x1344 is SDXL-native; the final video is upscaled to 1080x1920. */
        keyframe: {
            width: Number(env.KEYFRAME_WIDTH || 768),
            height: Number(env.KEYFRAME_HEIGHT || 1344)
        },
        mockDelayMs: Number(env.MOCK_DELAY_MS ?? 400)
    };
}

export type Config = ReturnType<typeof getConfig>;
