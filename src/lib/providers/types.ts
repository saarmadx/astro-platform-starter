/**
 * Every AI engine sits behind one of these interfaces, so engines can be swapped
 * (local ↔ paid, old ↔ newer model) without touching the rest of the app.
 */

export interface LLMProvider {
    readonly name: string;
    /** Ask for JSON matching `schema` (a JSON Schema object). Returns the parsed object. */
    generateJSON(args: { system: string; user: string; schema: object; temperature?: number }): Promise<unknown>;
}

export interface ImageRequest {
    prompt: string;
    negative: string;
    width: number;
    height: number;
    seed: number;
    /** Absolute paths of reference images (used by workflows that support them). */
    referenceImages?: string[];
    /** Short label drawn by the mock provider (e.g. "Shot 3 · macro"). */
    label?: string;
}

export interface ImageResult {
    data: Buffer;
    /** File extension without the dot, e.g. "png". */
    ext: string;
}

export interface ImageProvider {
    readonly name: string;
    generate(req: ImageRequest): Promise<ImageResult>;
}

export interface HealthStatus {
    name: string;
    ok: boolean;
    detail: string;
}
