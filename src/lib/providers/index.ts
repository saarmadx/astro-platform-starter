import { getConfig } from '../config';
import type { HealthStatus, ImageProvider, LLMProvider } from './types';
import { OllamaLLM } from './llm/ollama';
import { MockLLM } from './llm/mock';
import { ComfyUIImage } from './image/comfyui';
import { MockImage } from './image/mock';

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

/** Before running the LLM, ask ComfyUI to release the GPU (both won't fit in 8 GB together). */
export async function freeImageGPU(): Promise<void> {
    const cfg = getConfig();
    if (cfg.imageProvider === 'comfyui') await new ComfyUIImage(cfg.comfyui).freeMemory();
}

export async function healthCheck(): Promise<HealthStatus[]> {
    const cfg = getConfig();
    const out: HealthStatus[] = [];
    out.push(
        cfg.llmProvider === 'ollama'
            ? await new OllamaLLM(cfg.ollama.url, cfg.ollama.model).health()
            : { name: 'Script engine', ok: true, detail: 'Practice mode (set LLM_PROVIDER=ollama for real scripts)' }
    );
    out.push(
        cfg.imageProvider === 'comfyui'
            ? await new ComfyUIImage(cfg.comfyui).health()
            : { name: 'Image engine', ok: true, detail: 'Practice mode (set IMAGE_PROVIDER=comfyui for real images)' }
    );
    return out;
}
