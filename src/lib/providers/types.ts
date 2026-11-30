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
    /** Which workflow actually drew it (e.g. "kontext" when the character reference was used). */
    engine?: string;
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

export interface VideoRequest {
    /** Absolute path of the keyframe image (first frame). */
    image: string;
    /** Motion prompt: what moves and how the camera moves. */
    prompt: string;
    negative: string;
    seconds: number;
    seed: number;
    camera: import('../types').CameraMove;
}

export interface VideoResult {
    data: Buffer;
    ext: string;
    durationSec: number;
}

export interface VideoProvider {
    readonly name: string;
    animate(req: VideoRequest, onProgress?: (msg: string) => void): Promise<VideoResult>;
}

export interface SpeechResult {
    /** Mono samples, -1..1, silence already trimmed. */
    samples: Float32Array;
    sampleRate: number;
    /** Word timings if the engine provides them; otherwise they are estimated. */
    words?: import('../types').Word[];
}

export interface TTSProvider {
    readonly name: string;
    speak(text: string, opts: { voice: string; speed: number }): Promise<SpeechResult>;
}
