// Projects are kept in the browser (IndexedDB) so you can come back to them.
// The video itself is not stored; re-select the same file to keep editing.
import type { Brand, Project } from './types';

const DB = 'clipsmith';
const STORE = 'projects';

function open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await open();
    try {
        return await new Promise<T>((resolve, reject) => {
            const t = db.transaction(STORE, mode);
            const req = fn(t.objectStore(STORE));
            // a full disk only shows when the transaction finishes, not when the request succeeds
            t.oncomplete = () => resolve(req.result);
            t.onerror = () => reject(t.error ?? req.error);
            t.onabort = () => reject(t.error ?? req.error ?? new Error('Saving was stopped by the browser.'));
        });
    } finally {
        db.close();
    }
}

export const listProjects = async () => ((await tx('readonly', (s) => s.getAll())) as Project[]).sort((a, b) => b.createdAt - a.createdAt);
export const getProject = (id: string) => tx('readonly', (s) => s.get(id)) as Promise<Project | undefined>;

// ---------- several windows, and saves that fail ----------

/** This window's own id (used to tell windows apart). */
export const WINDOW_ID = Math.random().toString(36).slice(2, 10);

type Message = { from: string; type: 'saved' | 'deleted'; id: string };
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('clipsmith');
const tell = (type: Message['type'], id: string) => channel?.postMessage({ from: WINDOW_ID, type, id } satisfies Message);

/** Another Ocean Flow window saved or deleted a project. */
export function onOtherWindow(fn: (type: Message['type'], id: string) => void): () => void {
    if (!channel) return () => {};
    const on = (e: MessageEvent<Message>) => e.data?.from !== WINDOW_ID && fn(e.data.type, e.data.id);
    channel.addEventListener('message', on);
    return () => channel.removeEventListener('message', on);
}

/** Saves a project. False when the browser couldn't store it (e.g. the disk is full). */
export async function saveProject(p: Project): Promise<boolean> {
    try {
        await tx('readwrite', (s) => s.put(p));
        tell('saved', p.id);
        return true;
    } catch {
        return false;
    }
}
export async function deleteProject(id: string): Promise<void> {
    try {
        await tx('readwrite', (s) => s.delete(id));
        tell('deleted', id);
    } catch {
        /* it is still removed from this window */
    }
}

const BRAND_KEY = 'clipsmith.brand';
export const DEFAULT_BRAND: Brand = { logoCorner: 'tr', logoSize: 0.16, accent: '#c8ff3d' };

export function loadBrand(): Brand {
    try {
        return { ...DEFAULT_BRAND, ...JSON.parse(localStorage.getItem(BRAND_KEY) ?? '{}') };
    } catch {
        return DEFAULT_BRAND;
    }
}
export function saveBrand(b: Brand) {
    try {
        localStorage.setItem(BRAND_KEY, JSON.stringify(b));
    } catch {}
}

// ---------- backup ----------

/** Settings that go into a backup. The access code is left out on purpose. */
const SETTINGS = ['brand', 'export', 'faceZoom', 'lastStyle', 'plan', 'presets', 'vocab'].map((k) => `clipsmith.${k}`);
const LAST_BACKUP = 'clipsmith.lastBackup';

export function backupText(projects: Project[]): string {
    const settings: Record<string, string> = {};
    for (const k of SETTINGS) {
        const v = localStorage.getItem(k);
        if (v !== null) settings[k] = v;
    }
    // music files are left out to keep the backup small
    return JSON.stringify({ app: 'clipsmith', version: 2, projects: projects.map((p) => ({ ...p, music: undefined })), settings });
}

export function readBackup(text: string): { projects: Project[]; settings: Record<string, string> } {
    const data = JSON.parse(text);
    if (data?.app !== 'clipsmith' || !Array.isArray(data.projects)) throw new Error('not a backup');
    const projects = (data.projects as Project[]).filter((p) => p && typeof p.id === 'string' && Array.isArray(p.clips));
    const settings = Object.fromEntries(Object.entries((data.settings ?? {}) as Record<string, unknown>).filter(([k, v]) => SETTINGS.includes(k) && typeof v === 'string')) as Record<string, string>;
    return { projects, settings };
}

/** Would restoring these settings change something already set up on this PC? */
export const settingsDiffer = (settings: Record<string, string>) =>
    Object.entries(settings).some(([k, v]) => {
        const cur = localStorage.getItem(k);
        return cur !== null && cur !== v;
    });
export function restoreSettings(settings: Record<string, string>, replace: boolean) {
    for (const [k, v] of Object.entries(settings)) if (replace || localStorage.getItem(k) === null) localStorage.setItem(k, v);
}

export function lastBackup(): number | null {
    try {
        return Number(localStorage.getItem(LAST_BACKUP)) || null;
    } catch {
        return null;
    }
}
export function markBackup() {
    try {
        localStorage.setItem(LAST_BACKUP, String(Date.now()));
    } catch {}
}
