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
            model: env.OLLAMA_MODEL || 'qwen3:14b'
        },
        comfyui: {
            url: (env.COMFYUI_URL || 'http://127.0.0.1:8188').replace(/\/$/, ''),
            /** Built-in workflow name ('flux-dev-gguf' | 'flux-schnell-gguf' | 'sdxl') or a path to an API-format workflow JSON. */
            workflow: env.COMFYUI_WORKFLOW || 'flux-dev-gguf',
            sdxlCheckpoint: env.COMFYUI_SDXL_CHECKPOINT || 'sd_xl_base_1.0.safetensors',
            fluxUnet: env.COMFYUI_FLUX_UNET || 'flux1-dev-Q4_K_S.gguf',
            fluxSteps: Number(env.COMFYUI_FLUX_STEPS || 24),
            /** Same character in every shot: 'kontext' redraws shots from the character's reference picture. */
            characterConsistency: (env.CHARACTER_CONSISTENCY || 'kontext') as 'kontext' | 'off',
            kontextUnet: env.COMFYUI_KONTEXT_UNET || 'flux1-kontext-dev-Q4_K_S.gguf',
            kontextSteps: Number(env.COMFYUI_KONTEXT_STEPS || 24),
            fluxClipT5: env.COMFYUI_FLUX_T5 || 't5xxl_fp8_e4m3fn.safetensors',
            fluxClipL: env.COMFYUI_FLUX_CLIP_L || 'clip_l.safetensors',
            fluxVae: env.COMFYUI_FLUX_VAE || 'ae.safetensors',
            timeoutMs: Number(env.COMFYUI_TIMEOUT_MS || 15 * 60 * 1000)
        },
        /** Keyframe size (9:16). FLUX: 832x1472, SDXL: 768x1344 (its native size). Upscaled to 1080x1920 in the video. */
        keyframe: {
            width: Number(env.KEYFRAME_WIDTH || ((env.COMFYUI_WORKFLOW || 'flux-dev-gguf') === 'sdxl' ? 768 : 832)),
            height: Number(env.KEYFRAME_HEIGHT || ((env.COMFYUI_WORKFLOW || 'flux-dev-gguf') === 'sdxl' ? 1344 : 1472))
        },
        video: {
            /** 'comfyui' = AI image-to-video; 'camera' = FFmpeg camera move only (fast, no GPU). */
            provider: (env.VIDEO_PROVIDER || 'comfyui') as 'comfyui' | 'camera',
            /** Built-in 'wan22-5b' | 'ltxv', or a path to an API-format workflow JSON. */
            workflow: env.COMFYUI_VIDEO_WORKFLOW || 'wan22-5b',
            width: Number(env.VIDEO_WIDTH || 704),
            height: Number(env.VIDEO_HEIGHT || 1280),
            fps: Number(env.VIDEO_FPS || 24),
            maxSeconds: Number(env.VIDEO_MAX_SECONDS || 5),
            wanModel: env.COMFYUI_WAN_MODEL || 'wan2.2_ti2v_5B_fp16.safetensors',
            wanTextEncoder: env.COMFYUI_WAN_TEXT_ENCODER || 'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
            wanVae: env.COMFYUI_WAN_VAE || 'wan2.2_vae.safetensors',
            wanSteps: Number(env.COMFYUI_WAN_STEPS || 20),
            ltxCheckpoint: env.COMFYUI_LTX_CHECKPOINT || 'ltx-video-2b-v0.9.5.safetensors',
            ltxTextEncoder: env.COMFYUI_LTX_TEXT_ENCODER || 't5xxl_fp16.safetensors',
            timeoutMs: Number(env.COMFYUI_VIDEO_TIMEOUT_MS || 60 * 60 * 1000)
        },
        tts: {
            /** 'kokoro' = free local voice; 'mock' = beeps (practice mode). */
            provider: (env.TTS_PROVIDER || 'kokoro') as 'kokoro' | 'mock',
            kokoroModel: env.KOKORO_MODEL || 'onnx-community/Kokoro-82M-v1.0-ONNX',
            kokoroDtype: (env.KOKORO_DTYPE || 'fp32') as 'fp32' | 'fp16' | 'q8' | 'q4' | 'q4f16'
        },
        ffmpeg: env.FFMPEG_PATH || 'ffmpeg',
        ffprobe: env.FFPROBE_PATH || 'ffprobe',
        captionFont: env.CAPTION_FONT || 'Arial Black',
        mockDelayMs: Number(env.MOCK_DELAY_MS ?? 400)
    };
}

export type Config = ReturnType<typeof getConfig>;
