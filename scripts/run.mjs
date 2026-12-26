// Runs Ocean Flow and keeps it running. If it stops or freezes it is started again (the app window
// waits and carries on by itself), and a new version unzipped over this folder is picked up.
// The reason it stopped is kept in ocean-flow-log.txt.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const PORT = process.env.OCEAN_FLOW_PORT || '4321';
const LOG = 'ocean-flow-log.txt';
const say = (t) => console.log(`\n  ${t}\n`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const stamp = (f) => { try { return statSync(f).mtimeMs; } catch { return 0; } };

let child = null;
let why = ''; // set when we stop it ourselves
let leaving = false;
let parts = read('package-lock.json');
let version = stamp('package.json');

const stop = (reason) => {
    why = reason;
    child?.kill('SIGKILL');
};

/** resolves with the last things it said when it has stopped */
function runOnce() {
    return new Promise((done) => {
        const copied = spawnSync(process.execPath, ['scripts/copy-ffmpeg.mjs'], { encoding: 'utf8' });
        if (copied.status !== 0) return done(copied.stderr || 'Copying the video engine failed.');
        const last = [];
        const keep = (out) => (d) => {
            out.write(d);
            last.push(String(d));
            if (last.length > 60) last.shift();
        };
        child = spawn(process.execPath, ['node_modules/astro/bin/astro.mjs', 'dev', '--port', PORT, '--ignore-lock'], { stdio: ['ignore', 'pipe', 'pipe'], env: { FORCE_COLOR: '1', ...process.env } });
        child.stdout.on('data', keep(process.stdout));
        child.stderr.on('data', keep(process.stderr));
        child.on('error', (e) => last.push(String(e)));
        child.on('close', (code, signal) => {
            child = null;
            // eslint-disable-next-line no-control-regex
            done(`${last.join('').replace(/\x1b\[[0-9;]*m/g, '')}\n(stopped: ${signal ?? code})`);
        });
    });
}

for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { leaving = true; child?.kill('SIGKILL'); process.exit(0); });
process.on('exit', () => child?.kill('SIGKILL'));

// a new version in this folder: wait until all files are there, then start again with it
setInterval(async () => {
    const now = stamp('package.json');
    if (!now || now === version) return;
    version = now;
    await wait(5000);
    if (stamp('package.json') === now) stop('new version');
}, 3000);

// frozen: it runs but hasn't answered for a while
let silent = 0;
let answered = false; // a slow PC may need minutes for the first start: that isn't frozen
setInterval(async () => {
    if (!child) return void (silent = 0);
    try {
        await fetch(`http://localhost:${PORT}/app/manifest.webmanifest`, { signal: AbortSignal.timeout(15_000) });
        silent = 0;
        answered = true;
    } catch {
        if (++silent >= (answered ? 5 : 30)) {
            silent = 0;
            stop('frozen');
        }
    }
}, 20_000);

let quick = 0;
while (!leaving) {
    const t0 = Date.now();
    why = '';
    answered = false;
    version = stamp('package.json');
    const said = await runOnce();
    if (leaving) break;
    if (why === 'new version') {
        say('A new version of Ocean Flow is here. Starting it...');
        const fresh = read('package-lock.json');
        if (fresh !== parts) {
            spawnSync('npm install --no-audit --no-fund', { stdio: 'inherit', shell: true });
            parts = read('package-lock.json');
        }
        // the old window code is still this one: that's fine, it only starts and watches the app
        quick = 0;
        continue;
    }
    try {
        appendFileSync(LOG, `\n===== ${new Date().toLocaleString()} ${why || 'stopped by itself'} =====\n${said}\n`);
    } catch {
        /* no log, then */
    }
    if (/port \d+ is already in use/i.test(said)) {
        say(`Something else on this PC already uses port ${PORT}. Close other black Ocean Flow windows (or restart your PC), then open start-windows.bat again.`);
        break;
    }
    quick = Date.now() - t0 < 30_000 ? quick + 1 : 0;
    if (quick >= 5) {
        say(`Ocean Flow keeps stopping. The reason is in ${LOG} in this folder: send that file to Claude.`);
        break;
    }
    say('Ocean Flow stopped. Starting it again by itself, keep this window open...');
    await wait(1500);
}
process.exitCode = 1;
process.exit();
