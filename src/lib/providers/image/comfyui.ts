import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Config } from '../../config';
import type { HealthStatus, ImageProvider, ImageRequest, ImageResult } from '../types';
import { fillWorkflow, loadWorkflow, usesToken } from './workflows';

type HistoryEntry = {
    outputs?: Record<string, { images?: { filename: string; subfolder: string; type: string }[] }>;
    status?: { status_str?: string; completed?: boolean; messages?: [string, Record<string, unknown>][] };
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Free local image generation via a running ComfyUI (https://github.com/comfyanonymous/ComfyUI). */
export class ComfyUIImage implements ImageProvider {
    readonly name: string;
    constructor(
        private cfg: Config['comfyui'],
        private pollMs = 1000
    ) {
        this.name = `comfyui:${cfg.workflow}`;
    }

    private async call(pathname: string, init?: RequestInit): Promise<Response> {
        try {
            return await fetch(`${this.cfg.url}${pathname}`, { ...init, signal: init?.signal ?? AbortSignal.timeout(60_000) });
        } catch (err) {
            throw new Error(`Could not reach ComfyUI at ${this.cfg.url}. Is ComfyUI running? (${(err as Error).message})`);
        }
    }

    private async upload(file: string): Promise<string> {
        const form = new FormData();
        form.append('image', new Blob([new Uint8Array(await fs.readFile(file))]), `storyforge_ref_${randomUUID().slice(0, 8)}${path.extname(file)}`);
        form.append('overwrite', 'true');
        const res = await this.call('/upload/image', { method: 'POST', body: form });
        if (!res.ok) throw new Error(`ComfyUI upload failed (${res.status}): ${await res.text()}`);
        const { name, subfolder } = (await res.json()) as { name: string; subfolder?: string };
        return subfolder ? `${subfolder}/${name}` : name;
    }

    async generate(req: ImageRequest): Promise<ImageResult> {
        const workflow = await loadWorkflow(this.cfg);
        let ref = '';
        if (usesToken(workflow, '__REF_IMAGE__')) {
            if (!req.referenceImages?.length) throw new Error('This ComfyUI workflow needs a reference image, but the shot has no character with a reference image.');
            ref = await this.upload(req.referenceImages[0]);
        }
        const prompt = fillWorkflow(workflow, {
            __PROMPT__: req.prompt,
            __NEGATIVE__: req.negative,
            __SEED__: req.seed,
            __WIDTH__: req.width,
            __HEIGHT__: req.height,
            __REF_IMAGE__: ref
        });

        const res = await this.call('/prompt', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt, client_id: 'storyforge' })
        });
        if (!res.ok) throw new Error(`ComfyUI rejected the workflow: ${describeComfyError(await res.text())}`);
        const { prompt_id } = (await res.json()) as { prompt_id: string };

        const deadline = Date.now() + this.cfg.timeoutMs;
        while (Date.now() < deadline) {
            await sleep(this.pollMs);
            const h = await this.call(`/history/${prompt_id}`);
            if (!h.ok) continue;
            const entry = ((await h.json()) as Record<string, HistoryEntry>)[prompt_id];
            if (!entry) continue; // still queued or running
            if (entry.status?.status_str === 'error') {
                const err = entry.status.messages?.find(([t]) => t === 'execution_error')?.[1];
                throw new Error(`ComfyUI failed: ${String(err?.exception_message ?? 'unknown error').trim()}`);
            }
            const image = Object.values(entry.outputs ?? {}).flatMap((o) => o.images ?? []).find((i) => i.type === 'output') ?? Object.values(entry.outputs ?? {}).flatMap((o) => o.images ?? [])[0];
            if (!image) {
                if (entry.status?.completed) throw new Error('ComfyUI finished but produced no image. Does the workflow end with a SaveImage node?');
                continue;
            }
            const q = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder, type: image.type });
            const file = await this.call(`/view?${q}`);
            if (!file.ok) throw new Error(`Could not download the image from ComfyUI (${file.status})`);
            return { data: Buffer.from(await file.arrayBuffer()), ext: path.extname(image.filename).slice(1) || 'png' };
        }
        throw new Error(`ComfyUI took longer than ${Math.round(this.cfg.timeoutMs / 60000)} minutes. Check the ComfyUI window for errors.`);
    }

    /** Ask ComfyUI to unload models so another tool (e.g. Ollama) can use the GPU. Best effort. */
    async freeMemory(): Promise<void> {
        try {
            await fetch(`${this.cfg.url}/free`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ unload_models: true, free_memory: true }),
                signal: AbortSignal.timeout(5000)
            });
        } catch {
            /* ComfyUI not running — nothing to free */
        }
    }

    async health(): Promise<HealthStatus> {
        try {
            const res = await fetch(`${this.cfg.url}/system_stats`, { signal: AbortSignal.timeout(3000) });
            const data = (await res.json()) as { devices?: { name: string; vram_total: number }[] };
            const gpu = data.devices?.[0];
            const vram = gpu ? ` · ${gpu.name.replace(/^cuda:\d+\s*/, '')} ${(gpu.vram_total / 1024 ** 3).toFixed(0)} GB` : '';
            return { name: 'ComfyUI (images)', ok: true, detail: `Running, workflow "${this.cfg.workflow}"${vram}` };
        } catch {
            return { name: 'ComfyUI (images)', ok: false, detail: `Not reachable at ${this.cfg.url}. Start ComfyUI.` };
        }
    }
}

/** Turn ComfyUI's validation error JSON into a readable sentence (e.g. a missing model file). */
export function describeComfyError(body: string): string {
    try {
        const j = JSON.parse(body) as {
            error?: { message?: string; details?: string };
            node_errors?: Record<string, { class_type?: string; errors?: { message?: string; details?: string }[] }>;
        };
        const parts = Object.values(j.node_errors ?? {}).flatMap((n) => (n.errors ?? []).map((e) => `${n.class_type}: ${e.message}${e.details ? ` (${e.details})` : ''}`));
        let msg = parts.join('; ') || j.error?.message || body;
        if (/value not in list/i.test(msg)) msg += ' — a model file is probably missing or named differently. Check the model names in your .env.local.';
        if (/class_type|does not exist|not found/i.test(msg) && /GGUF/i.test(msg)) msg += ' — install the "ComfyUI-GGUF" custom node.';
        return msg;
    } catch {
        return body.slice(0, 400);
    }
}
