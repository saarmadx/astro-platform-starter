'use client';

import { useEffect, useState } from 'react';
import type { Job, Project } from '@/lib/types';
import { Btn, fileUrl, type Act } from './ui';

type Options = { voices: { id: string; label: string }[]; music: string[] };

/** Narration / captions / sound / music settings, the "Make final video" button and the finished MP4s. */
export function FinalVideoPanel({ project, jobs, act }: { project: Project; jobs: Job[]; act: Act }) {
    const [opts, setOpts] = useState<Options | null>(null);
    useEffect(() => {
        fetch('/api/options')
            .then((r) => r.json())
            .then(setOpts)
            .catch(() => setOpts({ voices: [], music: [] }));
    }, []);

    const s = project.settings;
    const [speed, setSpeed] = useState(s.voiceSpeed);
    useEffect(() => setSpeed(s.voiceSpeed), [s.voiceSpeed]);
    const rendering = jobs.some((j) => j.type === 'render' && (j.status === 'queued' || j.status === 'running'));
    const voicing = jobs.some((j) => j.type === 'voice' && (j.status === 'queued' || j.status === 'running'));
    const latest = project.renders.at(-1);
    const withClips = project.shots.filter((x) => x.selectedClipId).length;
    const withVoice = project.shots.filter((x) => x.voice && x.voice.text === x.narration && x.voice.voiceId === s.voice && x.voice.speed === s.voiceSpeed && x.voice.engine !== 'mock').length;
    const beeps = project.shots.filter((x) => x.voice?.engine === 'mock').length;
    const total = project.shots.length;

    const set = (patch: Record<string, unknown>) => act({ action: 'update-settings', ...patch });
    const sel = 'rounded-lg border border-white/10 bg-black/40 p-1.5 text-sm';

    return (
        <section className="grid gap-4 rounded-xl border border-white/10 bg-white/[0.02] p-4 lg:grid-cols-[1fr_300px]">
            <div className="space-y-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h2 className="text-sm font-semibold uppercase tracking-wide text-white/50">Final video</h2>
                    <span className="text-xs text-white/40">
                        {withClips}/{total} shots animated · {withVoice}/{total} lines narrated
                        {withClips < total && ' · shots without a clip get a camera move over the image'}
                    </span>
                </div>
                <div className="grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-3">
                    <label className="space-y-1">
                        <span className="block text-xs text-white/50">Narrator voice</span>
                        <select value={s.voice} onChange={(e) => set({ voice: e.target.value })} className={`w-full ${sel}`}>
                            {(opts?.voices ?? [{ id: s.voice, label: s.voice }]).map((v) => (
                                <option key={v.id} value={v.id}>
                                    {v.label}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className="space-y-1">
                        <span className="block text-xs text-white/50">Speaking speed: {speed.toFixed(2)}×</span>
                        <input
                            type="range"
                            min={0.8}
                            max={1.4}
                            step={0.05}
                            value={speed}
                            onChange={(e) => setSpeed(Number(e.target.value))}
                            onPointerUp={() => speed !== s.voiceSpeed && set({ voiceSpeed: speed })}
                            onKeyUp={() => speed !== s.voiceSpeed && set({ voiceSpeed: speed })}
                            className="w-full accent-amber-400"
                        />
                    </label>
                    <label className="space-y-1">
                        <span className="block text-xs text-white/50">Animate with</span>
                        <select value={s.motion} onChange={(e) => set({ motion: e.target.value })} className={`w-full ${sel}`}>
                            <option value="ai">AI video (slow, best)</option>
                            <option value="camera">Camera moves (instant)</option>
                        </select>
                    </label>
                    <label className="space-y-1">
                        <span className="block text-xs text-white/50">Background music</span>
                        <select value={s.music} onChange={(e) => set({ music: e.target.value })} className={`w-full ${sel}`}>
                            <option value="">None</option>
                            {opts?.music.map((m) => (
                                <option key={m} value={m}>
                                    {m}
                                </option>
                            ))}
                        </select>
                        {opts && opts.music.length === 0 && <span className="block text-[11px] text-white/35">Put .mp3 files in the storage\music folder to use them here.</span>}
                    </label>
                    <label className="flex items-center gap-2 pt-5 text-white/75">
                        <input type="checkbox" checked={s.captions} onChange={(e) => set({ captions: e.target.checked })} /> Word-by-word captions
                    </label>
                    <label className="flex items-center gap-2 pt-5 text-white/75">
                        <input type="checkbox" checked={s.sfx} onChange={(e) => set({ sfxOn: e.target.checked })} /> Sound effects
                    </label>
                </div>
                <div className="flex flex-wrap gap-2">
                    <Btn onClick={() => act({ action: 'voice' })} disabled={voicing || withVoice === total}>
                        {voicing ? 'Recording narration…' : withVoice === total ? 'Narration ready' : 'Record narration'}
                    </Btn>
                    <button onClick={() => act({ action: 'render' })} disabled={rendering || total === 0} className="rounded-lg bg-amber-400 px-4 py-2 text-sm font-semibold text-black disabled:opacity-40">
                        {rendering ? 'Making video…' : latest ? 'Make video again' : 'Make final video'}
                    </button>
                </div>
                {beeps > 0 && (
                    <p className="text-xs text-amber-300/80">
                        {beeps} line(s) have beeps instead of a voice because the voice model couldn&apos;t load (it downloads ~330 MB the first time — check your internet). Click
                        &quot;Record narration&quot; to try again.
                    </p>
                )}
                <p className="text-xs text-white/35">
                    Tip: record the narration before animating — each shot then gets its exact length, so AI clips are made at the right duration.
                </p>
            </div>

            <div>
                {latest ? (
                    <div className="space-y-2">
                        <video key={latest.id} src={fileUrl(latest.path)} controls playsInline className="aspect-[9/16] w-full rounded-lg bg-black" />
                        <div className="flex items-center justify-between text-xs text-white/50">
                            <span>
                                {latest.durationSec}s · {new Date(latest.createdAt).toLocaleString()}
                            </span>
                            <a href={fileUrl(latest.path)} download={`${(project.script?.title ?? 'storyforge').replace(/[^\w -]/g, '')}.mp4`} className="text-amber-300 hover:underline">
                                Download MP4
                            </a>
                        </div>
                        {project.renders.length > 1 && (
                            <details className="text-xs text-white/50">
                                <summary className="cursor-pointer">Earlier versions ({project.renders.length - 1})</summary>
                                <ul className="mt-1 space-y-1">
                                    {project.renders
                                        .slice(0, -1)
                                        .reverse()
                                        .map((r) => (
                                            <li key={r.id} className="flex justify-between gap-2">
                                                <a href={fileUrl(r.path)} target="_blank" rel="noreferrer" className="hover:text-white">
                                                    {new Date(r.createdAt).toLocaleString()} · {r.durationSec}s
                                                </a>
                                                <button onClick={() => act({ action: 'delete-render', assetId: r.id })} className="hover:text-red-300">
                                                    delete
                                                </button>
                                            </li>
                                        ))}
                                </ul>
                            </details>
                        )}
                    </div>
                ) : (
                    <div className="grid aspect-[9/16] w-full place-items-center rounded-lg border border-dashed border-white/10 p-6 text-center text-sm text-white/35">
                        {rendering ? 'Your video is being made…' : 'Your finished video will appear here.'}
                    </div>
                )}
            </div>
        </section>
    );
}
