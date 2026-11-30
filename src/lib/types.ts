export const CAMERA_MOVES = ['push-in', 'pull-out', 'orbit', 'macro', 'cutaway', 'pan', 'tilt', 'tracking', 'static'] as const;
export type CameraMove = (typeof CAMERA_MOVES)[number];

export type TopicKind = 'facts' | 'story';

/** A generated file (image now; clips/audio later). `path` is relative to the storage root. */
export interface Asset {
    id: string;
    path: string;
    provider: string;
    seed?: number;
    prompt?: string;
    createdAt: string;
}

export interface Character {
    id: string;
    name: string;
    /** Detailed visual description, injected verbatim into every shot it appears in. */
    description: string;
    reference?: Asset;
}

export interface Shot {
    id: string;
    narration: string;
    visual: string;
    camera: CameraMove;
    /** Estimated seconds on screen (from word count until real narration timing exists). */
    durationSec: number;
    characterIds: string[];
    keyframes: Asset[];
    selectedKeyframeId?: string;
}

export type ClaimStatus = 'ok' | 'uncertain' | 'false';
export interface FactClaim {
    claim: string;
    status: ClaimStatus;
    note: string;
}

export interface Script {
    title: string;
    narration: string;
    factCheck?: { claims: FactClaim[]; checkedAt: string };
}

export interface ProjectSettings {
    targetSeconds: number;
    kind: TopicKind;
    stylePresetId: string;
    /** Practice mode: use mock providers (no AI tools needed). */
    practice: boolean;
}

export interface Project {
    id: string;
    topic: string;
    createdAt: string;
    updatedAt: string;
    settings: ProjectSettings;
    script?: Script;
    characters: Character[];
    shots: Shot[];
}

export type JobType = 'script' | 'reference' | 'keyframe';
export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface Job {
    id: string;
    projectId: string;
    type: JobType;
    /** shotId for keyframe jobs, characterId for reference jobs. */
    targetId?: string;
    /** keyframe: 'replace' swaps the selected image, 'variation' adds another option. */
    mode?: 'replace' | 'variation';
    /** script: queue references + keyframes automatically when done. */
    continueAfter?: boolean;
    status: JobStatus;
    message?: string;
    error?: string;
    createdAt: string;
    startedAt?: string;
    finishedAt?: string;
}
