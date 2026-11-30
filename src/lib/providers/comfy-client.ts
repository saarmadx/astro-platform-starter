import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { HealthStatus } from './types';

type OutputFile = { filename: string; subfolder: string; type: string };
type HistoryEntry = {
    outputs?: Record<string, Record<string, unknown>>;
    status?: { status_str?: string; completed?: boolean; messages?: [string, Record<string, unknown>][] };
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** All files a finished prompt produced (images, videos, gifs — whatever key ComfyUI used). */
function outputFiles(entry: HistoryEntry): OutputFile[] {
    const files: OutputFile[] = [];
    for (const node of Object.values(entry.outputs ?? {})) {
        for (const v of Object.values(node)) {
            if (!Array.isArray(v)) continue;
            for (const f of v) if (f && typeof f === 'object' && typeof (f as OutputFile).filename === 'string') files.push(f as OutputFile);
        }
    }
    // Prefer final outputs over temp previews.
    return files.sort((a, b) => Number(b.type === 'output') - Number(a.type === 'output'));
}

/** Talks to a running ComfyUI: upload inputs, queue a workflow, wait, download the result. */
export class ComfyClient {
    constructor(
        readonly url: string,
        private pollMs = 1000
    ) {}

    private async call(pathname: string, init?: RequestInit): Promise<Response> {
        try {
            return await fetch(`${this.url}${pathname}`, { ...init, signal: init?.signal ?? AbortSignal.timeout(60_000) });
        } catch (err) {
            throw new Error(`Could not reach ComfyUI at ${this.url}. Is ComfyUI running? (${(err as Error).message})`);
        }
    }

    /** Upload an image into ComfyUI's input folder; returns the name to put in a LoadImage node. */
    async upload(file: string): Promise<string> {
        const form = new FormData();
        form.append('image', new Blob([new Uint8Array(await fs.readFile(file))]), `storyforge_${randomUUID().slice(0, 8)}${path.extname(file)}`);
        form.append('overwrite', 'true');
        const res = await this.call('/upload/image', { method: 'POST', body: form });
        if (!res.ok) throw new Error(`ComfyUI upload failed (${res.status}): ${await res.text()}`);
        const { name, subfolder } = (await res.json()) as { name: string; subfolder?: string };
        return subfolder ? `${subfolder}/${name}` : name;
    }

    async run(workflow: object, timeoutMs: number, onProgress?: (msg: string) => void): Promise<{ data: Buffer; filename: string }> {
        const res = await this.call('/prompt', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt: workflow, client_id: 'storyforge' })
        });
        if (!res.ok) throw new Error(`ComfyUI rejected the workflow: ${describeComfyError(await res.text())}`);
        const { prompt_id } = (await res.json()) as { prompt_id: string };

        const started = Date.now();
        while (Date.now() - started < timeoutMs) {
            await sleep(this.pollMs);
            const h = await this.call(`/history/${prompt_id}`);
            if (!h.ok) continue;
            const entry = ((await h.json()) as Record<string, HistoryEntry>)[prompt_id];
            if (!entry) {
                onProgress?.(`${Math.round((Date.now() - started) / 1000)}s`);
                continue; // still queued or running
            }
            if (entry.status?.status_str === 'error') {
                const err = entry.status.messages?.find(([t]) => t === 'execution_error')?.[1];
                throw new Error(`ComfyUI failed: ${String(err?.exception_message ?? 'unknown error').trim()}`);
            }
            const file = outputFiles(entry)[0];
            if (!file) {
                if (entry.status?.completed) throw new Error('ComfyUI finished but produced no file. Does the workflow end with a Save node (SaveImage / SaveVideo)?');
                continue;
            }
            const q = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder, type: file.type });
            const dl = await this.call(`/view?${q}`, { signal: AbortSignal.timeout(10 * 60_000) });
            if (!dl.ok) throw new Error(`Could not download the result from ComfyUI (${dl.status})`);
            return { data: Buffer.from(await dl.arrayBuffer()), filename: file.filename };
        }
        throw new Error(`ComfyUI took longer than ${Math.round(timeoutMs / 60000)} minutes. Check the ComfyUI window for errors.`);
    }

    /** Ask ComfyUI to unload models so another tool (e.g. Ollama) can use the GPU. Best effort. */
    async freeMemory(): Promise<void> {
        try {
            await fetch(`${this.url}/free`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ unload_models: true, free_memory: true }),
                signal: AbortSignal.timeout(5000)
            });
        } catch {
            /* ComfyUI not running — nothing to free */
        }
    }

    async health(name: string, detail: string): Promise<HealthStatus> {
        try {
            const res = await fetch(`${this.url}/system_stats`, { signal: AbortSignal.timeout(3000) });
            const data = (await res.json()) as { devices?: { name: string; vram_total: number }[] };
            const gpu = data.devices?.[0];
            const vram = gpu ? ` · ${gpu.name.replace(/^cuda:\d+\s*/, '')} ${(gpu.vram_total / 1024 ** 3).toFixed(0)} GB` : '';
            return { name, ok: true, detail: `Running, ${detail}${vram}` };
        } catch {
            return { name, ok: false, detail: `Not reachable at ${this.url}. Start ComfyUI.` };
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
        let msg = parts.join('; ') || [j.error?.message, j.error?.details].filter(Boolean).join(': ') || body;
        if (/value not in list/i.test(msg)) msg += ' — a model file is probably missing or named differently. Check the model names in your .env.local.';
        if (/does not exist/i.test(msg)) msg += ' — your ComfyUI is missing this node: update ComfyUI (update folder → update_comfyui.bat) or install the needed add-on.';
        return msg;
    } catch {
        return body.slice(0, 400);
    }
}
