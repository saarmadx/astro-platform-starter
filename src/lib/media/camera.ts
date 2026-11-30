import type { CameraMove } from '../types';
import { ffmpeg } from './ffmpeg';

export const OUT_W = 1080;
export const OUT_H = 1920;
/** 24 fps = the AI video models' native rate (no judder from frame duplication) and the cinematic standard. */
export const OUT_FPS = 24;

/**
 * Zoom (z), x and y expressions for FFmpeg's zoompan filter, per camera move.
 * `P` is progress 0→1 through the shot. Movements are gentle and eased so they read as a slow camera.
 */
export function zoompanExpr(camera: CameraMove, frames: number): { z: string; x: string; y: string } {
    const n = Math.max(1, frames - 1);
    const P = `(0.5-0.5*cos(PI*on/${n}))`; // ease in-out
    const cx = 'iw/2-(iw/zoom/2)';
    const cy = 'ih/2-(ih/zoom/2)';
    switch (camera) {
        case 'push-in':
            return { z: `1+0.18*${P}`, x: cx, y: cy };
        case 'pull-out':
            return { z: `1.2-0.18*${P}`, x: cx, y: cy };
        case 'macro':
            return { z: `1.25+0.2*${P}`, x: cx, y: cy };
        case 'cutaway':
            return { z: `1.05+0.12*${P}`, x: cx, y: `${cy}+ih*0.02*${P}` };
        case 'pan':
            return { z: '1.15', x: `(iw-iw/zoom)*(0.1+0.8*${P})`, y: cy };
        case 'tilt':
            return { z: '1.15', x: cx, y: `(ih-ih/zoom)*(0.9-0.8*${P})` };
        case 'orbit':
            return { z: `1.1+0.06*${P}`, x: `(iw-iw/zoom)*(0.2+0.6*${P})`, y: cy };
        case 'tracking':
            return { z: '1.12', x: `(iw-iw/zoom)*(0.85-0.7*${P})`, y: `${cy}-ih*0.01*${P}` };
        case 'static':
        default:
            return { z: `1.04+0.03*${P}`, x: cx, y: cy };
    }
}

/** Animate a still image with a camera move: exact length, 1080x1920, 30 fps, H.264, no audio. */
export async function cameraMove(image: string, out: string, camera: CameraMove, seconds: number): Promise<void> {
    const frames = Math.max(1, Math.round(seconds * OUT_FPS));
    const { z, x, y } = zoompanExpr(camera, frames);
    // Upscale 2x first so the slow zoom doesn't jitter.
    const vf = [
        `scale=${OUT_W * 2}:${OUT_H * 2}:force_original_aspect_ratio=increase:flags=lanczos`,
        `crop=${OUT_W * 2}:${OUT_H * 2}`,
        `zoompan=z='${z}':x='${x}':y='${y}':d=${frames}:s=${OUT_W}x${OUT_H}:fps=${OUT_FPS}`,
        'setsar=1',
        'format=yuv420p'
    ].join(',');
    await ffmpeg(['-i', image, '-vf', vf, '-frames:v', String(frames), '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-r', String(OUT_FPS), out]);
}
