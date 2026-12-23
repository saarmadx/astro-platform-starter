// One queue for every export. Renders run one at a time (the video engine can only do one
// render well at once) and keep going while you edit other clips or switch pages.
import { useSyncExternalStore } from 'react';
import { WINDOW_ID } from './store';

export type ExportJob = {
    id: string;
    /** shown in the queue panel */
    label: string;
    /** project/clip it belongs to, so the editor can show its own progress */
    projectId: string;
    clipId?: string;
    /** jobs added together by "Export all" share a group */
    group?: string;
    status: 'waiting' | 'rendering' | 'done' | 'error';
    progress: number;
    error?: string;
    /** makes the file; the result is downloaded as `filename` */
    run: (onProgress: (r: number) => void) => Promise<Blob>;
    filename: string;
    /** settings to make this export again after Ocean Flow was closed */
    again?: { quality: 720 | 1080 | 1440; fps?: 30 | 60 };
    save: (blob: Blob, name: string) => void;
};

let jobs: ExportJob[] = [];
const listeners = new Set<() => void>();
let running = false;

// ---------- exports that were still waiting when Ocean Flow was closed ----------

export type SavedExport = Pick<ExportJob, 'label' | 'projectId' | 'clipId' | 'group' | 'filename'> & { again: NonNullable<ExportJob['again']> };
const SAVED = 'clipsmith.exports.';
const LOCK = 'clipsmith-exports-';
let locked = false;
let lastSaved = '';
/** Writes down what is still to do. Each window has its own list, and holds a lock while it is open. */
function remember() {
    const todo = jobs.filter((j) => j.again && (j.status === 'waiting' || j.status === 'rendering')).map(({ label, projectId, clipId, group, filename, again }) => ({ label, projectId, clipId, group, filename, again }));
    const text = todo.length ? JSON.stringify(todo) : '';
    if (text === lastSaved) return; // progress changes don't matter
    lastSaved = text;
    if (!locked && text) {
        locked = true;
        void navigator.locks?.request(LOCK + WINDOW_ID, () => new Promise(() => {}));
    }
    try {
        if (text) localStorage.setItem(SAVED + WINDOW_ID, text);
        else localStorage.removeItem(SAVED + WINDOW_ID);
    } catch {
        /* storage full: the exports still run */
    }
}
/** Exports left behind by windows that are closed now. */
export async function leftoverExports(): Promise<SavedExport[]> {
    if (!navigator.locks) return [];
    const open = new Set((await navigator.locks.query()).held?.map((l) => l.name) ?? []);
    const out: SavedExport[] = [];
    for (const k of Object.keys(localStorage).filter((x) => x.startsWith(SAVED) && !open.has(LOCK + x.slice(SAVED.length)) && x !== SAVED + WINDOW_ID)) {
        try {
            out.push(...(JSON.parse(localStorage.getItem(k) ?? '[]') as SavedExport[]));
        } catch {
            /* unreadable: skip */
        }
    }
    return out;
}
/** Forget the leftovers (all of them, or only the ones of one project). */
export async function clearLeftovers(projectId?: string) {
    const keep = projectId ? (await leftoverExports()).filter((x) => x.projectId !== projectId) : [];
    const open = new Set((await navigator.locks?.query())?.held?.map((l) => l.name) ?? []);
    for (const k of Object.keys(localStorage).filter((x) => x.startsWith(SAVED) && !open.has(LOCK + x.slice(SAVED.length)) && x !== SAVED + WINDOW_ID)) localStorage.removeItem(k);
    if (keep.length) localStorage.setItem(`${SAVED}old`, JSON.stringify(keep));
}

function emit() {
    jobs = [...jobs];
    remember();
    listeners.forEach((l) => l());
}
function patch(id: string, p: Partial<ExportJob>) {
    const j = jobs.find((x) => x.id === id);
    if (j) Object.assign(j, p);
    emit();
}

async function pump() {
    if (running) return;
    running = true;
    try {
        for (;;) {
            const next = jobs.find((j) => j.status === 'waiting');
            if (!next) break;
            patch(next.id, { status: 'rendering', progress: 0 });
            let last = 0;
            try {
                const blob = await next.run((r) => {
                    // fewer re-renders: only report whole-percent changes
                    if (Math.abs(r - last) >= 0.01 || r >= 1) {
                        last = r;
                        patch(next.id, { progress: r });
                    }
                });
                next.save(blob, next.filename);
                patch(next.id, { status: 'done', progress: 1 });
            } catch (e) {
                patch(next.id, { status: 'error', error: (e as Error).message || 'Export failed' });
            }
        }
    } finally {
        running = false;
    }
}

let n = 0;
export function enqueueExport(job: Omit<ExportJob, 'id' | 'status' | 'progress'>): string {
    const id = `x${Date.now().toString(36)}${n++}`;
    jobs.push({ ...job, id, status: 'waiting', progress: 0 });
    emit();
    void pump();
    return id;
}

export function retryExport(id: string) {
    patch(id, { status: 'waiting', progress: 0, error: undefined });
    void pump();
}
export function removeExport(id: string) {
    jobs = jobs.filter((j) => j.id !== id || j.status === 'rendering');
    emit();
}
export function clearFinishedExports() {
    jobs = jobs.filter((j) => j.status === 'waiting' || j.status === 'rendering');
    emit();
}
/** true while anything is waiting or rendering (used to warn before closing the tab) */
export const exportsBusy = () => jobs.some((j) => j.status === 'waiting' || j.status === 'rendering');

const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
};
const snapshot = () => jobs;
export function useExportJobs(): ExportJob[] {
    return useSyncExternalStore(subscribe, snapshot, snapshot);
}
