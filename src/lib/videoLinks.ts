// Remembers where each project's video is on this PC, so it can be opened again after a restart.
// Only a link to the file is kept (a "file handle"), never a copy of the video. Works in Chrome and
// Edge; other browsers simply ask for the file again.
const DB = 'clipsmith-files';
const STORE = 'links';

type Handle = FileSystemFileHandle & {
    queryPermission?: (o: { mode: 'read' }) => Promise<PermissionState>;
    requestPermission?: (o: { mode: 'read' }) => Promise<PermissionState>;
};
type PickerWindow = Window & { showOpenFilePicker?: (o: unknown) => Promise<Handle[]> };

/** files picked in this window -> their link */
const handles = new WeakMap<File, Handle>();

function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
            const db = req.result;
            const t = db.transaction(STORE, mode);
            const r = fn(t.objectStore(STORE));
            t.oncomplete = () => { db.close(); resolve(r.result); };
            t.onabort = t.onerror = () => { db.close(); reject(t.error); };
        };
    });
}

const getLink = (id: string) => run<Handle | undefined>('readonly', (s) => s.get(id)).catch(() => undefined);
export const forgetVideo = (id: string) => run('readwrite', (s) => s.delete(id)).catch(() => undefined);

/** Keep the link for a project (does nothing if the browser gave no link for this file). */
export async function rememberVideo(id: string, file: File) {
    const h = handles.get(file);
    if (h) await run('readwrite', (s) => s.put(h, id)).catch(() => undefined);
}

export type Reopened = { state: 'file'; file: File } | { state: 'ask' } | { state: 'missing' } | { state: 'none' };

/** Open a project's video again. `ask` shows the browser's permission question (needs a click). */
export async function reopenVideo(id: string, ask: boolean): Promise<Reopened> {
    const h = await getLink(id);
    if (!h) return { state: 'none' };
    try {
        let perm = (await h.queryPermission?.({ mode: 'read' })) ?? 'granted';
        if (perm !== 'granted' && ask) perm = (await h.requestPermission?.({ mode: 'read' })) ?? 'denied';
        if (perm !== 'granted') return { state: 'ask' };
        const file = await h.getFile();
        handles.set(file, h);
        return { state: 'file', file };
    } catch (e) {
        // moved, renamed or deleted since last time
        return { state: (e as DOMException)?.name === 'NotFoundError' ? 'missing' : 'ask' };
    }
}

/**
 * For a click on a "choose video" label: opens the picker that also gives a link to the file.
 * Browsers without it keep using the normal file input.
 */
export function pickVideos(e: { preventDefault: () => void }, multiple: boolean, onFiles: (files: File[]) => void) {
    const show = (window as PickerWindow).showOpenFilePicker;
    if (!show) return;
    e.preventDefault();
    void (async () => {
        try {
            const picked = await show.call(window, { multiple, types: [{ description: 'Videos', accept: { 'video/*': ['.mp4', '.mov', '.mkv', '.webm', '.m4v'] } }] });
            const files = await Promise.all(picked.map(async (h) => { const f = await h.getFile(); handles.set(f, h); return f; }));
            if (files.length) onFiles(files);
        } catch {
            /* the picker was closed */
        }
    })();
}

/** Files dropped on the page, with their links where the browser gives them. */
export function droppedFiles(dt: DataTransfer): File[] {
    const out: File[] = [];
    for (const item of Array.from(dt.items ?? [])) {
        if (item.kind !== 'file') continue;
        const f = item.getAsFile();
        if (!f) continue;
        out.push(f);
        const get = (item as DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> }).getAsFileSystemHandle;
        // must be asked for during the drop itself
        void get?.call(item).then((h) => h?.kind === 'file' && handles.set(f, h as Handle)).catch(() => {});
    }
    return out.length ? out : Array.from(dt.files);
}
