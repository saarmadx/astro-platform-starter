// The page needs the app itself (the black start-windows window) for the video engine and a few
// other files. If that window was closed, wait for it and carry on, instead of "Failed to fetch".

let waiting = 0;
const listeners = new Set<(waiting: boolean) => void>();
/** Tells the page when work is waiting for the app to be started again. */
export function onAppWaiting(f: (waiting: boolean) => void): () => void {
    listeners.add(f);
    f(waiting > 0);
    return () => void listeners.delete(f);
}
const tell = () => listeners.forEach((f) => f(waiting > 0));

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function reachable(): Promise<boolean> {
    try {
        await fetch('/app/manifest.webmanifest', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
        return true;
    } catch (e) {
        // no answer in time means busy, not gone: only a refused connection counts
        return (e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError';
    }
}

/** Resolves when the app answers: right away normally, or as soon as it has been started again. */
export async function appUp(): Promise<void> {
    if (await reachable()) return;
    waiting++;
    tell();
    try {
        do await pause(1500);
        while (!(await reachable()));
    } finally {
        waiting--;
        tell();
    }
}

/** fetch() for the app's own files and pages: when the connection fails, waits for the app and tries again. */
export async function appFetch(url: string, init?: RequestInit): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await fetch(url, init);
        } catch (e) {
            if (!(e instanceof TypeError) || attempt >= 2) throw e;
            await appUp();
        }
    }
}

/** The browser's own words for "no connection" (Chrome/Edge, Firefox, Safari). */
export const isConnectionError = (msg: string) => /^(TypeError: )?(Failed to fetch|NetworkError when attempting|Load failed)/i.test(msg);
export const CONNECTION_HELP = 'Ocean Flow lost its connection. Check that the black Ocean Flow window (start-windows.bat) is still open, then click “Try again”.';
