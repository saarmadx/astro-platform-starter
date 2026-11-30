import { getConfig } from '../config';
import { ffmpegVersion } from '../media/ffmpeg';
import type { MotionEngine } from '../types';
import type { HealthStatus, ImageProvider, LLMProvider, TTSProvider, VideoProvider } from './types';
import { OllamaLLM } from './llm/ollama';
import { MockLLM } from './llm/mock';
import { ComfyUIImage } from './image/comfyui';
import { MockImage } from './image/mock';
import { CameraMoveVideo, ComfyUIVideo } from './video';
import { KokoroTTS, MockTTS } from './tts';

/** Pick engines from .env. `practice` forces the free mock engines for one project. */
export function getLLM(practice: boolean): LLMProvider {
    const cfg = getConfig();
    if (practice || cfg.llmProvider === 'mock') return new MockLLM(cfg.mockDelayMs);
    return new OllamaLLM(cfg.ollama.url, cfg.ollama.model);
}

export function getImageProvider(practice: boolean): ImageProvider {
    const cfg = getConfig();
    if (practice || cfg.imageProvider === 'mock') return new MockImage(cfg.mockDelayMs);
    return new ComfyUIImage(cfg.comfyui);
}

/** 'camera' (or practice mode, or VIDEO_PROVIDER=camera) uses the instant FFmpeg camera move. */
export function getVideoProvider(engine: MotionEngine, practice: boolean): VideoProvider {
    const cfg = getConfig();
    if (practice || engine === 'camera' || cfg.video.provider === 'camera') return new CameraMoveVideo();
    return new ComfyUIVideo(cfg.comfyui.url, cfg.video);
}

/**
 * The Kokoro voice runs on the CPU and needs no extra install, so even practice mode uses the real voice.
 * Only TTS_PROVIDER=mock gives practice beeps.
 */
export function getTTS(): TTSProvider {
    const cfg = getConfig();
    if (cfg.tts.provider === 'mock') return new MockTTS();
    return new KokoroTTS(cfg.tts);
}

export { MockTTS };

/** Before running the LLM, ask ComfyUI to release the GPU (both won't fit in 8 GB together). */
export async function freeImageGPU(): Promise<void> {
    const cfg = getConfig();
    if (cfg.imageProvider === 'comfyui') await new ComfyUIImage(cfg.comfyui).freeMemory();
}

export async function healthCheck(): Promise<HealthStatus[]> {
    const cfg = getConfig();
    const [llm, image, video, tts, ff] = await Promise.all([
        cfg.llmProvider === 'ollama'
            ? new OllamaLLM(cfg.ollama.url, cfg.ollama.model).health()
            : { name: 'Script engine', ok: true, detail: 'Practice mode (set LLM_PROVIDER=ollama for real scripts)' },
        cfg.imageProvider === 'comfyui'
            ? new ComfyUIImage(cfg.comfyui).health()
            : { name: 'Image engine', ok: true, detail: 'Practice mode (set IMAGE_PROVIDER=comfyui for real images)' },
        cfg.video.provider === 'comfyui'
            ? new ComfyUIVideo(cfg.comfyui.url, cfg.video).health()
            : { name: 'Video engine', ok: true, detail: 'Camera moves only (set VIDEO_PROVIDER=comfyui for AI animation)' },
        cfg.tts.provider === 'kokoro' ? new KokoroTTS(cfg.tts).health() : { name: 'Voice engine', ok: true, detail: 'Practice mode beeps (set TTS_PROVIDER=kokoro)' },
        ffmpegVersion()
    ]);
    const ffmpeg: HealthStatus = ff
        ? { name: 'FFmpeg (assembly)', ok: true, detail: ff }
        : { name: 'FFmpeg (assembly)', ok: false, detail: 'Not found. Install FFmpeg (see README) — needed for clips and the final video.' };
    return [llm, image, video, tts, ffmpeg];
}
