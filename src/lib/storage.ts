import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getConfig } from './config';
import { upgradeProject, type Project } from './types';

/**
 * Process-wide lock, kept on globalThis because Next.js may load this module more than once
 * (route handlers and the background worker can live in different bundles of the same process).
 */
const g = globalThis as unknown as { __storyforgeLocks?: Map<string, Promise<unknown>> };
const locks = (g.__storyforgeLocks ??= new Map());

export async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = locks.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
    const tail = run.catch(() => undefined);
    locks.set(key, tail);
    try {
        return await run;
    } finally {
        if (locks.get(key) === tail) locks.delete(key);
    }
}

export function newId(): string {
    return randomUUID().replace(/-/g, '').slice(0, 12);
}

export function storageRoot(): string {
    return getConfig().storageDir;
}

/** Resolve a storage-relative path, refusing anything that escapes the storage folder. */
export function resolveStoragePath(rel: string): string {
    const root = storageRoot();
    const full = path.resolve(root, rel);
    if (full !== root && !full.startsWith(root + path.sep)) throw new Error('Path outside storage');
    return full;
}

export async function readJSON<T>(rel: string, fallback: T): Promise<T> {
    try {
        return JSON.parse(await fs.readFile(resolveStoragePath(rel), 'utf8')) as T;
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
        throw err;
    }
}

/** Atomic write: write a temp file then rename, so a crash never leaves half a JSON file. */
export async function writeJSON(rel: string, data: unknown): Promise<void> {
    const full = resolveStoragePath(rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    const tmp = `${full}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2));
    // On Windows, antivirus or a reader can briefly lock the file; retry a few times.
    for (let attempt = 0; ; attempt++) {
        try {
            await fs.rename(tmp, full);
            return;
        } catch (err) {
            const code = (err as NodeJS.ErrnoException).code;
            if (attempt >= 5 || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw err;
            await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
        }
    }
}

export async function writeFileRel(rel: string, data: Buffer | string): Promise<void> {
    const full = resolveStoragePath(rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, data);
}

const projectFile = (id: string) => path.join('projects', id, 'project.json');

export async function getProject(id: string): Promise<Project | null> {
    if (!/^[a-z0-9]+$/i.test(id)) return null;
    const p = await readJSON<Project | null>(projectFile(id), null);
    return p && upgradeProject(p);
}

export async function saveProject(project: Project): Promise<void> {
    project.updatedAt = new Date().toISOString();
    await writeJSON(projectFile(project.id), project);
}

/** Read-modify-write a project under its lock. */
export async function updateProject(id: string, fn: (p: Project) => void | Promise<void>): Promise<Project> {
    return withLock(`project:${id}`, async () => {
        const project = await getProject(id);
        if (!project) throw new Error(`Project ${id} not found`);
        await fn(project);
        await saveProject(project);
        return project;
    });
}

export async function listProjects(): Promise<Project[]> {
    const dir = resolveStoragePath('projects');
    let ids: string[] = [];
    try {
        ids = await fs.readdir(dir);
    } catch {
        return [];
    }
    const projects = await Promise.all(ids.map((id) => getProject(id)));
    return projects.filter((p): p is Project => !!p).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function deleteProject(id: string): Promise<void> {
    if (!/^[a-z0-9]+$/i.test(id)) return;
    await withLock(`project:${id}`, () => fs.rm(resolveStoragePath(path.join('projects', id)), { recursive: true, force: true }));
}
