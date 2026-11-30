import { promises as fs } from 'node:fs';
import path from 'node:path';
import { resolveStoragePath } from '@/lib/storage';

const TYPES: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg',
    '.json': 'application/json'
};

/** Serves generated files from ./storage (images now; clips and audio in later phases). */
export async function GET(_req: Request, { params }: { params: Promise<{ path: string[] }> }) {
    const rel = (await params).path.join('/');
    let full: string;
    try {
        full = resolveStoragePath(rel);
    } catch {
        return new Response('Not found', { status: 404 });
    }
    try {
        const data = await fs.readFile(full);
        const type = TYPES[path.extname(full).toLowerCase()] ?? 'application/octet-stream';
        // Generated files never change (new versions get new names), so they can be cached forever.
        // SVGs come from practice mode; the CSP stops any script inside an SVG from running.
        return new Response(new Uint8Array(data), {
            headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" }
        });
    } catch {
        return new Response('Not found', { status: 404 });
    }
}
