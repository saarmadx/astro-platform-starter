// Copies browser runtimes (ffmpeg.wasm cores and MediaPipe face detection) into public/
// so the app loads them from its own domain.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

mkdirSync('public/ffmpeg', { recursive: true });
for (const f of ['ffmpeg-core.js', 'ffmpeg-core.wasm']) cpSync(`node_modules/@ffmpeg/core/dist/esm/${f}`, `public/ffmpeg/${f}`);

// the engine's helper in one file, so the page can keep it and start an engine without asking for it again
const esm = (f) => readFileSync(`node_modules/@ffmpeg/ffmpeg/dist/esm/${f}`, 'utf8');
const helper = [esm('const.js'), esm('errors.js'), esm('worker.js').replace(/^import [^;]*;$/gm, '')].join('\n').replace(/^export /gm, '');
if (/^\s*(import|export) /m.test(helper)) throw new Error('The ffmpeg helper has changed: check scripts/copy-ffmpeg.mjs');
writeFileSync('public/ffmpeg/worker.js', helper);

mkdirSync('public/mediapipe', { recursive: true });
cpSync('node_modules/@mediapipe/tasks-vision/wasm', 'public/mediapipe', { recursive: true });

console.log('Copied the ffmpeg core and MediaPipe wasm into public/');
