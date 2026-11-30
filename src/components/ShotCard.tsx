'use client';

import { useEffect, useState } from 'react';
import { CAMERA_MOVES, type Character, type Job, type Shot } from '@/lib/types';
import { fileUrl, SmallBtn, type Act } from './ui';

export function ShotCard({ shot, index, characters, jobs, act }: { shot: Shot; index: number; characters: Character[]; jobs: Job[]; act: Act }) {
    const [editing, setEditing] = useState(false);
    const [narration, setNarration] = useState(shot.narration);
    const [visual, setVisual] = useState(shot.visual);
    const [camera, setCamera] = useState(shot.camera);
    useEffect(() => {
        if (editing) return;
        setNarration(shot.narration);
        setVisual(shot.visual);
        setCamera(shot.camera);
    }, [shot.narration, shot.visual, shot.camera, editing]);

    const pending = jobs.filter((j) => j.status === 'queued' || j.status === 'running');
    const running = pending.some((j) => j.status === 'running');
    const lastJob = jobs.at(-1);
    const failed = lastJob?.status === 'failed' ? lastJob : undefined;
    const selected = shot.keyframes.find((k) => k.id === shot.selectedKeyframeId) ?? shot.keyframes.at(-1);
    const names = shot.characterIds.map((id) => characters.find((c) => c.id === id)?.name).filter(Boolean);

    async function save(rerender: boolean) {
        await act({ action: 'update-shot', shotId: shot.id, narration, visual, camera });
        if (rerender) await act({ action: 'regenerate-keyframe', shotId: shot.id });
        setEditing(false);
    }

    return (
        <div className="flex flex-col overflow-hidden rounded-xl border border-white/10 bg-white/[0.02]">
            <div className="relative aspect-[9/16] bg-white/5">
                {selected ? (
                    <a href={fileUrl(selected.path)} target="_blank" rel="noreferrer">
                        <img src={fileUrl(selected.path)} alt={`Shot ${index + 1}`} className="h-full w-full object-cover" />
                    </a>
                ) : (
                    <div className="grid h-full place-items-center text-sm text-white/30">{pending.length ? '' : 'No image yet'}</div>
                )}
                {pending.length > 0 && (
                    <div className="absolute inset-x-0 bottom-0 bg-black/70 px-3 py-2 text-xs">
                        <span className={running ? 'text-amber-300' : 'text-white/60'}>{running ? 'Rendering…' : 'In queue'}</span>
                        {pending.length > 1 && <span className="text-white/50"> · {pending.length} images</span>}
                    </div>
                )}
                <div className="absolute left-2 top-2 flex gap-1 text-[11px] font-semibold">
                    <span className="rounded bg-black/70 px-1.5 py-0.5">#{index + 1}</span>
                    <span className="rounded bg-black/70 px-1.5 py-0.5">{shot.camera}</span>
                    <span className="rounded bg-black/70 px-1.5 py-0.5">{shot.durationSec}s</span>
                </div>
            </div>

            {shot.keyframes.length > 1 && (
                <div className="flex gap-1.5 overflow-x-auto border-b border-white/5 p-2">
                    {shot.keyframes.map((k) => (
                        <div key={k.id} className="group relative shrink-0">
                            <button
                                onClick={() => act({ action: 'select-keyframe', shotId: shot.id, assetId: k.id })}
                                className={`block aspect-[9/16] w-11 overflow-hidden rounded border-2 ${k.id === selected?.id ? 'border-amber-400' : 'border-transparent opacity-60 hover:opacity-100'}`}
                                title="Use this image"
                            >
                                <img src={fileUrl(k.path)} alt="" className="h-full w-full object-cover" />
                            </button>
                            <button
                                onClick={() => act({ action: 'delete-keyframe', shotId: shot.id, assetId: k.id })}
                                className="absolute -right-1 -top-1 hidden h-4 w-4 rounded-full bg-black text-[10px] leading-4 text-white/70 group-hover:block"
                                title="Delete this image"
                            >
                                ×
                            </button>
                        </div>
                    ))}
                </div>
            )}

            <div className="flex flex-1 flex-col gap-2 p-3 text-sm">
                {editing ? (
                    <>
                        <label className="text-xs text-white/50">
                            Narration
                            <textarea value={narration} onChange={(e) => setNarration(e.target.value)} rows={2} className="mt-1 w-full rounded border border-white/10 bg-black/40 p-2 text-sm text-white" />
                        </label>
                        <label className="text-xs text-white/50">
                            Visual (what the image shows)
                            <textarea value={visual} onChange={(e) => setVisual(e.target.value)} rows={4} className="mt-1 w-full rounded border border-white/10 bg-black/40 p-2 text-xs text-white" />
                        </label>
                        <label className="text-xs text-white/50">
                            Camera
                            <select value={camera} onChange={(e) => setCamera(e.target.value as Shot['camera'])} className="mt-1 w-full rounded border border-white/10 bg-black/40 p-1.5 text-white">
                                {CAMERA_MOVES.map((m) => (
                                    <option key={m}>{m}</option>
                                ))}
                            </select>
                        </label>
                        <div className="flex flex-wrap gap-2 text-xs">
                            <SmallBtn onClick={() => save(true)}>Save &amp; re-render</SmallBtn>
                            <SmallBtn onClick={() => save(false)}>Save</SmallBtn>
                            <SmallBtn onClick={() => setEditing(false)}>Cancel</SmallBtn>
                        </div>
                    </>
                ) : (
                    <>
                        <p className="font-medium leading-snug">“{shot.narration}”</p>
                        <p className="line-clamp-3 text-xs text-white/45" title={shot.visual}>
                            {shot.visual}
                        </p>
                        {names.length > 0 && <p className="text-[11px] text-white/35">With: {names.join(', ')}</p>}
                        {failed && <p className="text-xs text-red-300">Failed: {failed.error}</p>}
                        <div className="mt-auto flex flex-wrap gap-2 pt-1 text-xs">
                            <SmallBtn onClick={() => act({ action: 'regenerate-keyframe', shotId: shot.id })} title="Replace the image with a new one">
                                Regenerate image
                            </SmallBtn>
                            <SmallBtn onClick={() => act({ action: 'add-variations', shotId: shot.id, count: 2 })} title="Make 2 more options to pick from">
                                +2 variations
                            </SmallBtn>
                            <SmallBtn onClick={() => setEditing(true)}>Edit</SmallBtn>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}
