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
        expect(img).toMatchObject({ data: Buffer.from('PNGDATA'), ext: 'png', engine: 'sdxl' });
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

describe('ComfyUIVideo', () => {
    it('uploads the keyframe, fills frames/fps and returns the saved video', async () => {
        const { ComfyUIVideo } = await import('./providers/video');
        const { mkdtemp, writeFile } = await import('node:fs/promises');
        const os = await import('node:os');
        const path = await import('node:path');
        const dir = await mkdtemp(path.join(os.tmpdir(), 'sfv-'));
        const img = path.join(dir, 'key.png');
        await writeFile(img, 'PNG');
        let queued: { prompt: Record<string, { class_type: string; inputs: Record<string, unknown> }> } | undefined;
        const url = await fake((req, body, res) => {
            if (req.url === '/upload/image') return res.end(JSON.stringify({ name: 'storyforge_key.png', subfolder: '' }));
            if (req.url === '/prompt') {
                queued = JSON.parse(body);
                return res.end(JSON.stringify({ prompt_id: 'v1' }));
            }
            if (req.url === '/history/v1') return res.end(JSON.stringify({ v1: { outputs: { '12': { images: [{ filename: 'storyforge_00001.mp4', subfolder: 'video', type: 'output' }], animated: [true] } }, status: { status_str: 'success', completed: true } } }));
            if (req.url?.startsWith('/view?filename=storyforge_00001.mp4&subfolder=video')) return res.end(Buffer.from('MP4DATA'));
            res.statusCode = 404;
            res.end();
        });
        const cfg = { ...getConfig().video, workflow: 'wan22-5b', fps: 24, maxSeconds: 5 };
        const out = await new ComfyUIVideo(url, cfg, 5).animate({ image: img, prompt: 'p', negative: 'n', seconds: 2.4, seed: 3, camera: 'orbit' });
        expect(out.data.toString()).toBe('MP4DATA');
        expect(out.ext).toBe('mp4');
        const nodes = Object.values(queued!.prompt);
        expect(nodes.find((n) => n.class_type === 'LoadImage')!.inputs.image).toBe('storyforge_key.png');
        expect(nodes.find((n) => n.class_type === 'Wan22ImageToVideoLatent')!.inputs).toMatchObject({ length: 65, width: cfg.width, height: cfg.height });
        expect(nodes.find((n) => n.class_type === 'CreateVideo')!.inputs.fps).toBe(24);
    });
});

describe('ComfyUIImage character consistency (FLUX Kontext)', () => {
    async function refFile() {
        const { mkdtemp, writeFile } = await import('node:fs/promises');
        const os = await import('node:os');
        const path = await import('node:path');
        const dir = await mkdtemp(path.join(os.tmpdir(), 'sfk-'));
        const f = path.join(dir, 'girl.png');
        await writeFile(f, 'PNG');
        return f;
    }
    const finished = (id: string) => JSON.stringify({ [id]: { outputs: { '99': { images: [{ filename: 'k.png', subfolder: '', type: 'output' }] } }, status: { status_str: 'success', completed: true } } });

    it('sends the reference picture through ReferenceLatent and asks to keep the character', async () => {
        const ref = await refFile();
        let queued: { prompt: Record<string, { class_type: string; inputs: Record<string, unknown> }> } | undefined;
        const url = await fake((req, body, res) => {
            if (req.url === '/upload/image') return res.end(JSON.stringify({ name: 'storyforge_girl.png', subfolder: '' }));
            if (req.url === '/prompt') {
                queued = JSON.parse(body);
                return res.end(JSON.stringify({ prompt_id: 'k1' }));
            }
            if (req.url === '/history/k1') return res.end(finished('k1'));
            return res.end(Buffer.from('IMG'));
        });
        const cfg = { ...getConfig().comfyui, url, workflow: 'flux-dev-gguf', characterConsistency: 'kontext' as const };
        const out = await new ComfyUIImage(cfg, 5).generate({ prompt: 'she looks into the mirror', negative: '', width: 832, height: 1472, seed: 9, referenceImages: [ref] });
        expect(out.engine).toBe('kontext');
        const nodes = Object.values(queued!.prompt);
        expect(nodes.find((n) => n.class_type === 'LoadImage')!.inputs.image).toBe('storyforge_girl.png');
        expect(nodes.some((n) => n.class_type === 'ReferenceLatent')).toBe(true);
        expect(nodes.find((n) => n.class_type === 'UnetLoaderGGUF')!.inputs.unet_name).toBe(cfg.kontextUnet);
        expect(String(nodes.find((n) => n.class_type === 'CLIPTextEncode')!.inputs.text)).toMatch(/^Keep this exact same character.*New shot: she looks into the mirror$/);
    });

    it('falls back to the normal workflow when the Kontext model is missing', async () => {
        const ref = await refFile();
        const sent: string[] = [];
        const url = await fake((req, body, res) => {
            if (req.url === '/upload/image') return res.end(JSON.stringify({ name: 'r.png', subfolder: '' }));
            if (req.url === '/prompt') {
                const p = JSON.parse(body).prompt as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
                const unet = Object.values(p).find((n) => n.class_type === 'UnetLoaderGGUF')!.inputs.unet_name as string;
                sent.push(unet);
                if (unet.includes('kontext')) {
                    res.statusCode = 400;
                    return res.end(JSON.stringify({ error: { message: 'Prompt outputs failed validation' }, node_errors: { '1': { class_type: 'UnetLoaderGGUF', errors: [{ message: 'Value not in list' }] } } }));
                }
                return res.end(JSON.stringify({ prompt_id: 'n1' }));
            }
            if (req.url === '/history/n1') return res.end(finished('n1'));
            return res.end(Buffer.from('IMG'));
        });
        const cfg = { ...getConfig().comfyui, url, workflow: 'flux-dev-gguf', characterConsistency: 'kontext' as const };
        const out = await new ComfyUIImage(cfg, 5).generate({ prompt: 'p', negative: '', width: 8, height: 8, seed: 1, referenceImages: [ref] });
        expect(out.engine).toBe('flux-dev-gguf');
        expect(sent).toEqual([cfg.kontextUnet, cfg.fluxUnet]);
    });
});
