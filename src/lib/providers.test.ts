import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ComfyUIImage } from './providers/image/comfyui';
import { OllamaLLM } from './providers/llm/ollama';
import { getConfig } from './config';

let server: Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

async function fake(handler: (req: IncomingMessage, body: string, res: ServerResponse) => void): Promise<string> {
    server = createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => handler(req, body, res));
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

describe('OllamaLLM', () => {
    it('sends schema + keep_alive 0 and parses the answer', async () => {
        let sent: Record<string, unknown> = {};
        const url = await fake((_req, body, res) => {
            sent = JSON.parse(body);
            res.end(JSON.stringify({ message: { content: '{"title":"x"}' } }));
        });
        const out = await new OllamaLLM(url, 'qwen3:8b').generateJSON({ system: 's', user: 'u', schema: { type: 'object' } });
        expect(out).toEqual({ title: 'x' });
        expect(sent).toMatchObject({ model: 'qwen3:8b', stream: false, keep_alive: 0, format: { type: 'object' } });
    });

    it('tells you to pull a missing model', async () => {
        const url = await fake((_req, _body, res) => {
            res.statusCode = 404;
            res.end(JSON.stringify({ error: "model 'qwen3:8b' not found" }));
        });
        await expect(new OllamaLLM(url, 'qwen3:8b').generateJSON({ system: '', user: '', schema: {} })).rejects.toThrow(/ollama pull qwen3:8b/);
    });

    it('explains when Ollama is not running', async () => {
        await expect(new OllamaLLM('http://127.0.0.1:1', 'm').generateJSON({ system: '', user: '', schema: {} })).rejects.toThrow(/Is Ollama running/);
    });
});

describe('ComfyUIImage', () => {
    it('queues the filled workflow, waits for history and downloads the image', async () => {
        let queued: { prompt: Record<string, { class_type: string; inputs: Record<string, unknown> }> } | undefined;
        let polls = 0;
        const url = await fake((req, body, res) => {
            if (req.url === '/prompt') {
                queued = JSON.parse(body);
                return res.end(JSON.stringify({ prompt_id: 'p1' }));
            }
            if (req.url === '/history/p1') {
                if (++polls < 2) return res.end('{}'); // still running
                return res.end(JSON.stringify({ p1: { outputs: { '9': { images: [{ filename: 'storyforge_0001.png', subfolder: '', type: 'output' }] } }, status: { status_str: 'success', completed: true } } }));
            }
            if (req.url?.startsWith('/view?filename=storyforge_0001.png')) return res.end(Buffer.from('PNGDATA'));
            res.statusCode = 404;
            res.end();
        });
        const cfg = { ...getConfig().comfyui, url, workflow: 'sdxl' };
        const img = await new ComfyUIImage(cfg, 5).generate({ prompt: 'a cat', negative: 'text', width: 768, height: 1344, seed: 7 });
        expect(img).toEqual({ data: Buffer.from('PNGDATA'), ext: 'png' });
        const nodes = Object.values(queued!.prompt);
        expect(nodes.find((n) => n.class_type === 'KSampler')!.inputs.seed).toBe(7);
        expect(nodes.find((n) => n.class_type === 'EmptyLatentImage')!.inputs).toMatchObject({ width: 768, height: 1344 });
        expect(nodes.filter((n) => n.class_type === 'CLIPTextEncode').map((n) => n.inputs.text)).toEqual(['a cat', 'text']);
    });

    it('reports execution errors from ComfyUI', async () => {
        const url = await fake((req, _body, res) => {
            if (req.url === '/prompt') return res.end(JSON.stringify({ prompt_id: 'p2' }));
            res.end(JSON.stringify({ p2: { outputs: {}, status: { status_str: 'error', completed: false, messages: [['execution_error', { exception_message: 'CUDA out of memory' }]] } } }));
        });
        const cfg = { ...getConfig().comfyui, url, workflow: 'sdxl' };
        await expect(new ComfyUIImage(cfg, 5).generate({ prompt: '', negative: '', width: 8, height: 8, seed: 1 })).rejects.toThrow(/CUDA out of memory/);
    });
});
