import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Project } from '../types';
import { buildTimeline } from '../timeline';
import { buildASS } from './captions';
import { cameraMove, OUT_FPS, OUT_H, OUT_W } from './camera';
import { ffmpeg, probeDuration } from './ffmpeg';
import { sfxFile } from './sfx';

export interface AssembleOptions {
    storageDir: string;
    /** Folder for temporary files (deleted afterwards by the caller). */
    workDir: string;
    out: string;
    captionFont: string;
    onProgress?: (msg: string) => void;
    isCancelled?: () => Promise<boolean>;
}

const abs = (storageDir: string, rel: string) => path.resolve(storageDir, rel);
const fmt = (n: number) => n.toFixed(3);

/**
 * Build the final 1080x1920 MP4:
 *  1. one video segment per shot, exactly as long as its narration line (AI clip, or camera move over the keyframe)
 *  2. narration lines placed back to back, sound effects on each cut, optional music that ducks under the voice
 *  3. word-by-word captions burned in, loudness normalised for Shorts/TikTok/Reels
 */
export async function assembleVideo(project: Project, o: AssembleOptions): Promise<{ durationSec: number }> {
    const { shots, total, words } = buildTimeline(project.shots);
    if (!shots.length) throw new Error('This video has no shots yet.');
    await fs.mkdir(o.workDir, { recursive: true });

    // 1. Video segments
    const segNames: string[] = [];
    for (const t of shots) {
        if (await o.isCancelled?.()) throw new Error('cancelled');
        o.onProgress?.(`Preparing shot ${t.index + 1}/${shots.length}…`);
        const name = `seg_${String(t.index).padStart(3, '0')}.mp4`;
        const seg = path.join(o.workDir, name);
        const clip = t.shot.clips.find((c) => c.id === t.shot.selectedClipId);
        const key = t.shot.keyframes.find((k) => k.id === t.shot.selectedKeyframeId) ?? t.shot.keyframes.at(-1);
        if (clip) {
            const file = abs(o.storageDir, clip.path);
            const clipDur = clip.durationSec ?? (await probeDuration(file));
            // A clip shorter than its line is slowed down a little (max 1.5x), then holds its last frame.
            const slow = clipDur < t.duration ? Math.min(1.5, t.duration / clipDur) : 1;
            const vf = [
                `setpts=${slow.toFixed(4)}*PTS`,
                `fps=${OUT_FPS}`,
                `scale=${OUT_W}:${OUT_H}:force_original_aspect_ratio=increase:flags=lanczos`,
                `crop=${OUT_W}:${OUT_H}`,
                // Restore crispness lost when upscaling the AI clip to 1080x1920.
                'unsharp=5:5:0.6:5:5:0.0',
                'setsar=1',
                `tpad=stop_mode=clone:stop_duration=${fmt(t.duration)}`,
                'format=yuv420p'
            ].join(',');
            await ffmpeg(['-i', file, '-vf', vf, '-frames:v', String(t.frames), '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-r', String(OUT_FPS), seg]);
        } else if (key) {
            await cameraMove(abs(o.storageDir, key.path), seg, t.shot.camera, t.frames / OUT_FPS);
        } else {
            await ffmpeg(['-f', 'lavfi', '-i', `color=c=black:s=${OUT_W}x${OUT_H}:r=${OUT_FPS}`, '-frames:v', String(t.frames), '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', seg]);
        }
        segNames.push(name);
    }
    await fs.writeFile(path.join(o.workDir, 'segments.txt'), segNames.map((n) => `file '${n}'`).join('\n') + '\n');

    // 2. Audio inputs
    o.onProgress?.('Mixing narration, sound effects and music…');
    const inputs: string[] = ['-f', 'concat', '-safe', '0', '-i', 'segments.txt'];
    let idx = 1;
    const voiceLabels: string[] = [];
    const sfxLabels: string[] = [];
    const filters: string[] = [];
    for (const t of shots) {
        if (!t.shot.voice) continue;
        inputs.push('-i', abs(o.storageDir, t.shot.voice.path));
        const ms = Math.round(t.start * 1000);
        filters.push(`[${idx}:a]aresample=48000,aformat=channel_layouts=mono,adelay=${ms}:all=1[v${idx}]`);
        voiceLabels.push(`[v${idx}]`);
        idx++;
    }
    if (project.settings.sfx) {
        for (const t of shots) {
            const file = await sfxFile(t.shot.sfx, o.storageDir);
            if (!file) continue;
            inputs.push('-i', file);
            // Land the effect just before the cut so it "pulls" into the shot.
            const ms = Math.max(0, Math.round((t.start - 0.08) * 1000));
            filters.push(`[${idx}:a]aresample=48000,aformat=channel_layouts=mono,volume=0.35,adelay=${ms}:all=1[s${idx}]`);
            sfxLabels.push(`[s${idx}]`);
            idx++;
        }
    }
    let musicIdx = -1;
    if (project.settings.music) {
        const file = path.join(o.storageDir, 'music', path.basename(project.settings.music));
        try {
            await fs.access(file);
            inputs.push('-stream_loop', '-1', '-i', file);
            musicIdx = idx++;
        } catch {
            o.onProgress?.(`Music file "${project.settings.music}" not found — continuing without music.`);
        }
    }

    const mix: string[] = [];
    if (voiceLabels.length) filters.push(`${voiceLabels.join('')}amix=inputs=${voiceLabels.length}:normalize=0:dropout_transition=0[voice]`);
    else filters.push(`anullsrc=r=48000:cl=mono,atrim=0:${fmt(total)}[voice]`);
    filters.push('[voice]asplit=2[voicemix][voicekey]');
    mix.push('[voicemix]');
    if (sfxLabels.length) {
        filters.push(`${sfxLabels.join('')}amix=inputs=${sfxLabels.length}:normalize=0:dropout_transition=0[sfx]`);
        mix.push('[sfx]');
    }
    if (musicIdx >= 0) {
        filters.push(
            `[${musicIdx}:a]aresample=48000,aformat=channel_layouts=mono,atrim=0:${fmt(total)},volume=0.22,afade=t=in:d=0.5,afade=t=out:st=${fmt(Math.max(0, total - 1.5))}:d=1.5[music]`,
            // Duck the music whenever the narrator speaks.
            '[music][voicekey]sidechaincompress=threshold=0.03:ratio=8:attack=15:release=350[ducked]'
        );
        mix.push('[ducked]');
    } else {
        filters.push('[voicekey]anullsink');
    }
    filters.push(`${mix.join('')}amix=inputs=${mix.length}:normalize=0:dropout_transition=0,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,apad,atrim=0:${fmt(total)}[aout]`);

    // 3. Captions
    if (project.settings.captions && words.length) {
        await fs.writeFile(path.join(o.workDir, 'captions.ass'), buildASS(words, o.captionFont));
        filters.push('[0:v]ass=captions.ass[vout]');
    } else {
        filters.push('[0:v]null[vout]');
    }

    if (await o.isCancelled?.()) throw new Error('cancelled');
    o.onProgress?.('Encoding final video…');
    await ffmpeg(
        [
            ...inputs,
            '-filter_complex',
            filters.join(';'),
            '-map',
            '[vout]',
            '-map',
            '[aout]',
            '-t',
            fmt(total),
            '-c:v',
            'libx264',
            '-preset',
            'medium',
            '-crf',
            '16',
            '-profile:v',
            'high',
            '-pix_fmt',
            'yuv420p',
            '-r',
            String(OUT_FPS),
            '-c:a',
            'aac',
            '-b:a',
            '192k',
            '-ac',
            '2',
            '-movflags',
            '+faststart',
            path.resolve(o.out)
        ],
        // Relative names (segments.txt, captions.ass) avoid Windows path-escaping problems in FFmpeg filters.
        { cwd: o.workDir }
    );
    return { durationSec: total };
}
