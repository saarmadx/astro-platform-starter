import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SfxName } from '../types';
import { ffmpeg } from './ffmpeg';

/**
 * Built-in sound effects, synthesized by FFmpeg (no downloads, no licences to worry about).
 * To use your own sound instead, put e.g. "whoosh.wav" or "whoosh.mp3" in storage/sfx/.
 */
const RECIPES: Record<Exclude<SfxName, 'none'>, string[]> = {
    whoosh: ['-f', 'lavfi', '-i', 'anoisesrc=d=0.7:c=pink:a=0.6', '-af', 'bandpass=f=900:w=1400,afade=t=in:d=0.35:curve=qsin,afade=t=out:st=0.35:d=0.35:curve=qsin,volume=1.6'],
    impact: ['-f', 'lavfi', '-i', "aevalsrc='0.9*sin(2*PI*(45+90*exp(-14*t))*t)*exp(-4.5*t)':d=1.1:s=44100", '-af', 'lowpass=f=900'],
    pop: ['-f', 'lavfi', '-i', "aevalsrc='0.7*sin(2*PI*(1300-700*t*6)*t)*exp(-35*t)':d=0.18:s=44100"],
    riser: ['-f', 'lavfi', '-i', "aevalsrc='0.35*sin(2*PI*(180+520*t*t)*t)*min(1,t)':d=1.3:s=44100", '-af', 'afade=t=out:st=1.1:d=0.2'],
    shimmer: ['-f', 'lavfi', '-i', "aevalsrc='0.18*(sin(2*PI*1800*t)+sin(2*PI*2420*t)+sin(2*PI*3150*t))*exp(-3*t)':d=1.2:s=44100", '-af', 'aecho=0.8:0.6:60:0.4'],
    heartbeat: ['-f', 'lavfi', '-i', "aevalsrc='0.9*sin(2*PI*55*t)*(exp(-28*t)+0.8*between(t,0.24,2)*exp(-28*(t-0.24)))':d=0.8:s=44100", '-af', 'lowpass=f=300,volume=1.5']
};

/** Path to the sound file for an effect: your own file if present, otherwise the built-in (made once, cached). */
export async function sfxFile(name: SfxName, storageDir: string): Promise<string | null> {
    if (name === 'none') return null;
    for (const ext of ['wav', 'mp3', 'ogg', 'flac', 'm4a']) {
        const own = path.join(storageDir, 'sfx', `${name}.${ext}`);
        try {
            await fs.access(own);
            return own;
        } catch {
            /* not provided */
        }
    }
    const cached = path.join(storageDir, 'cache', 'sfx', `${name}.wav`);
    try {
        await fs.access(cached);
        return cached;
    } catch {
        await fs.mkdir(path.dirname(cached), { recursive: true });
        await ffmpeg([...RECIPES[name], '-ac', '1', '-ar', '44100', cached]);
        return cached;
    }
}

/** Music files the user dropped into storage/music. */
export async function listMusic(storageDir: string): Promise<string[]> {
    try {
        const files = await fs.readdir(path.join(storageDir, 'music'));
        return files.filter((f) => /\.(mp3|wav|m4a|ogg|flac|aac)$/i.test(f)).sort();
    } catch {
        return [];
    }
}
