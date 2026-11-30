import type { HealthStatus, LLMProvider } from '../types';

/** Extract a JSON object from model output (tolerates <think> blocks and stray text). */
export function parseJSONLoose(text: string): unknown {
    const cleaned = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    try {
        return JSON.parse(cleaned);
    } catch {
        const start = cleaned.indexOf('{');
        const end = cleaned.lastIndexOf('}');
        if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
        throw new Error(`The AI did not return valid JSON. First part of its answer: ${cleaned.slice(0, 200)}`);
    }
}

/** Free local LLM via Ollama (https://ollama.com). */
export class OllamaLLM implements LLMProvider {
    readonly name: string;
    constructor(
        private url: string,
        private model: string
    ) {
        this.name = `ollama:${model}`;
    }

    async generateJSON({ system, user, schema, temperature = 0.8 }: { system: string; user: string; schema: object; temperature?: number }) {
        let res: Response;
        try {
            res = await fetch(`${this.url}/api/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: this.model,
                    messages: [
                        { role: 'system', content: system },
                        { role: 'user', content: user }
                    ],
                    stream: false,
                    // Structured output: Ollama constrains the answer to this JSON Schema.
                    format: schema,
                    options: { temperature, num_ctx: 8192 },
                    // Unload right away so the 8 GB GPU is free for image/video models.
                    keep_alive: 0
                }),
                signal: AbortSignal.timeout(15 * 60 * 1000)
            });
        } catch (err) {
            throw new Error(`Could not reach Ollama at ${this.url}. Is Ollama running? (${(err as Error).message})`);
        }
        if (!res.ok) {
            const body = await res.text();
            if (res.status === 404 && body.includes('not found')) {
                throw new Error(`Ollama doesn't have the model "${this.model}" yet. Open a terminal and run: ollama pull ${this.model}`);
            }
            throw new Error(`Ollama error ${res.status}: ${body.slice(0, 300)}`);
        }
        const data = (await res.json()) as { message?: { content?: string } };
        return parseJSONLoose(data.message?.content ?? '');
    }

    async health(): Promise<HealthStatus> {
        try {
            const res = await fetch(`${this.url}/api/tags`, { signal: AbortSignal.timeout(3000) });
            const data = (await res.json()) as { models?: { name: string }[] };
            const names = (data.models ?? []).map((m) => m.name);
            const has = names.some((n) => n === this.model || n === `${this.model}:latest`);
            return has
                ? { name: 'Ollama (script)', ok: true, detail: `Running, model ${this.model} installed` }
                : { name: 'Ollama (script)', ok: false, detail: `Running, but model missing. Run: ollama pull ${this.model}` };
        } catch {
            return { name: 'Ollama (script)', ok: false, detail: `Not reachable at ${this.url}. Start the Ollama app.` };
        }
    }
}
