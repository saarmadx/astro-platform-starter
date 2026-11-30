import { spawn } from 'node:child_process';
import { getConfig } from '../config';

/** Run FFmpeg (or ffprobe) without a shell. Rejects with the end of FFmpeg's log on failure. */
export function run(bin: string, args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): Promise<string> {
    return new Promise((resolve, reject) => {
        let child;
        try {
            child = spawn(bin, args, { cwd: opts.cwd, windowsHide: true });
        } catch (err) {
            return reject(notInstalled(bin, err as Error));
        }
        let out = '';
        let err = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => {
            err += d;
            if (err.length > 20000) err = err.slice(-10000);
        });
        const timer = opts.timeoutMs ? setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs) : undefined;
        child.on('error', (e) => {
            clearTimeout(timer);
            reject(notInstalled(bin, e));
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            if (code === 0) resolve(out);
            else reject(new Error(`${bin} failed (exit ${code}): ${err.trim().split('\n').slice(-6).join(' | ')}`));
        });
    });
}

function notInstalled(bin: string, e: Error): Error {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        return new Error(`"${bin}" was not found. Install FFmpeg (see README, step "FFmpeg") or set FFMPEG_PATH / FFPROBE_PATH in .env.local.`);
    }
    return e;
}

export function ffmpeg(args: string[], opts?: { cwd?: string; timeoutMs?: number }) {
    return run(getConfig().ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], opts);
}

/** Duration of a media file in seconds. */
export async function probeDuration(file: string): Promise<number> {
    const out = await run(getConfig().ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file]);
    const d = parseFloat(out.trim());
    if (!Number.isFinite(d)) throw new Error(`Could not read the length of ${file}`);
    return d;
}

export async function ffmpegVersion(): Promise<string | null> {
    try {
        const out = await run(getConfig().ffmpeg, ['-version'], { timeoutMs: 5000 });
        return out.split('\n')[0].replace(/ Copyright.*/, '');
    } catch {
        return null;
    }
}
