'use client';

import { useEffect, useRef, useState } from 'react';
import { CAMERA_MOVES, SFX_NAMES, type Character, type Job, type MotionEngine, type Shot, type SfxName } from '@/lib/types';
import { fileUrl, SmallBtn, type Act } from './ui';

const active = (j: Job) => j.status === 'queued' || j.status === 'running';

export function ShotCard({ shot, index, characters, jobs, act, defaultEngine }: { shot: Shot; index: number; characters: Character[]; jobs: Job[]; act: Act; defaultEngine: MotionEngine }) {
    const [editing, setEditing] = useState(false);
    const [narration, setNarration] = useState(shot.narration);
    const [visual, setVisual] = useState(shot.visual);
    const [action, setAction] = useState(shot.action);
    const [camera, setCamera] = useState(shot.camera);
    const [sfx, setSfx] = useState<SfxName>(shot.sfx);
    const [engine, setEngine] = useState<MotionEngine>(defaultEngine);
    const [showStill, setShowStill] = useState(false);
    const audio = useRef<HTMLAudioElement | null>(null);
    useEffect(() => setEngine(defaultEngine), [defaultEngine]);
    useEffect(() => {
        if (editing) return;
        setNarration(shot.narration);
        setVisual(shot.visual);
        setAction(shot.action);
        setCamera(shot.camera);
        setSfx(shot.sfx);
    }, [shot.narration, shot.visual, shot.action, shot.camera, shot.sfx, editing]);

    const imgJobs = jobs.filter((j) => j.type === 'keyframe' && active(j));
    const clipJobs = jobs.filter((j) => j.type === 'clip' && active(j));
    const pending = [...imgJobs, ...clipJobs];
    const running = pending.find((j) => j.status === 'running');
    const lastJob = jobs.at(-1);
    const failed = lastJob?.status === 'failed' ? lastJob : undefined;
    const still = shot.keyframes.find((k) => k.id === shot.selectedKeyframeId) ?? shot.keyframes.at(-1);
    const clip = shot.clips.find((c) => c.id === shot.selectedClipId);
    const names = shot.characterIds.map((id) => characters.find((c) => c.id === id)?.name).filter(Boolean);
    const voiceFresh = shot.voice && shot.voice.text === shot.narration;

    async function save(then?: 'image' | 'clip') {
        await act({ action: 'update-shot', shotId: shot.id, narration, visual, shotAction: action, camera, sfx });
        if (then === 'image') await act({ action: 'regenerate-keyframe', shotId: shot.id });
        if (then === 'clip') await act({ action: 'animate', shotId: shot.id, engine });
        setEditing(false);
    }

    function playVoice() {
        if (!shot.voice) return;
        audio.current?.pause();
        audio.current = new Audio(fileUrl(shot.voice.path));
        void audio.current.play();
    }

    return (
        <div className="flex flex-col overflow-hidden rounded-xl border border-white/10 bg-white/[0.02]">
            <div className="relative aspect-[9/16] bg-white/5">
                {clip && !showStill ? (
                    <video key={clip.id} src={fileUrl(clip.path)} poster={still ? fileUrl(still.path) : undefined} autoPlay muted loop playsInline className="h-full w-full object-cover" />
                ) : still ? (
                    <a href={fileUrl(still.path)} target="_blank" rel="noreferrer">
                        <img src={fileUrl(still.path)} alt={`Shot ${index + 1}`} className="h-full w-full object-cover" />
                    </a>
                ) : (
                    <div className="grid h-full place-items-center text-sm text-white/30">{pending.length ? '' : 'No image yet'}</div>
                )}
                {pending.length > 0 && (
                    <div className="absolute inset-x-0 bottom-0 bg-black/70 px-3 py-2 text-xs">
                        <span className={running ? 'text-amber-300' : 'text-white/60'}>
                            {running ? (running.type === 'clip' ? 'Animating…' : 'Rendering image…') : 'In queue'}
                        </span>
                        {pending.length > 1 && <span className="text-white/50"> · {pending.length} jobs</span>}
                    </div>
                )}
                <div className="absolute left-2 top-2 flex flex-wrap gap-1 text-[11px] font-semibold">
                    <span className="rounded bg-black/70 px-1.5 py-0.5">#{index + 1}</span>
                    <span className="rounded bg-black/70 px-1.5 py-0.5">{shot.camera}</span>
                    <span className="rounded bg-black/70 px-1.5 py-0.5" title={shot.voice ? 'From the recorded narration' : 'Estimated'}>
                        {shot.durationSec}s{shot.voice ? '' : '*'}
                    </span>
                    {shot.sfx !== 'none' && <span className="rounded bg-black/70 px-1.5 py-0.5">♪ {shot.sfx}</span>}
                </div>
                {clip && (
                    <button onClick={() => setShowStill(!showStill)} className="absolute right-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-[11px] font-semibold">
                        {showStill ? '▶ clip' : 'image'}
                    </button>
                )}
            </div>

            <Thumbs label="Images" items={shot.keyframes} selectedId={still?.id} onPick={(id) => act({ action: 'select-keyframe', shotId: shot.id, assetId: id })} onDelete={(id) => act({ action: 'delete-keyframe', shotId: shot.id, assetId: id })} />
            <Thumbs
                label="Clips"
                video
                items={shot.clips}
                selectedId={clip?.id}
                onPick={(id) => {
                    setShowStill(false);
                    act({ action: 'select-clip', shotId: shot.id, assetId: id });
                }}
                onDelete={(id) => act({ action: 'delete-clip', shotId: shot.id, assetId: id })}
            />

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
                            Action (what moves in the clip)
                            <textarea
                                value={action}
                                onChange={(e) => setAction(e.target.value)}
                                rows={3}
                                placeholder="e.g. the woman turns her head toward the camera and smiles"
                                className="mt-1 w-full rounded border border-white/10 bg-black/40 p-2 text-xs text-white"
                            />
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                            <label className="text-xs text-white/50">
                                Camera
                                <select value={camera} onChange={(e) => setCamera(e.target.value as Shot['camera'])} className="mt-1 w-full rounded border border-white/10 bg-black/40 p-1.5 text-white">
                                    {CAMERA_MOVES.map((m) => (
                                        <option key={m}>{m}</option>
                                    ))}
                                </select>
                            </label>
                            <label className="text-xs text-white/50">
                                Sound effect
                                <select value={sfx} onChange={(e) => setSfx(e.target.value as SfxName)} className="mt-1 w-full rounded border border-white/10 bg-black/40 p-1.5 text-white">
                                    {SFX_NAMES.map((m) => (
                                        <option key={m}>{m}</option>
                                    ))}
                                </select>
                            </label>
                        </div>
                        <div className="flex flex-wrap gap-2 text-xs">
                            <SmallBtn onClick={() => save('image')}>Save &amp; new image</SmallBtn>
                            <SmallBtn disabled={!still} onClick={() => save('clip')} title="Keep the image, make a new clip with this action">
                                Save &amp; re-animate
                            </SmallBtn>
                            <SmallBtn onClick={() => save()}>Save</SmallBtn>
                            <SmallBtn onClick={() => setEditing(false)}>Cancel</SmallBtn>
                        </div>
                    </>
                ) : (
                    <>
                        <p className="font-medium leading-snug">
                            {voiceFresh && (
                                <button onClick={playVoice} title="Play narration" className="mr-1.5 inline-grid h-5 w-5 place-items-center rounded-full bg-amber-400 text-[10px] text-black">
                                    ▶
                                </button>
                            )}
                            “{shot.narration}”
                        </p>
                        <p className="line-clamp-3 text-xs text-white/45" title={shot.visual}>
                            {shot.visual}
                        </p>
                        {shot.action && (
                            <p className="line-clamp-2 text-xs text-sky-300/70" title={shot.action}>
                                <span className="font-semibold">Action:</span> {shot.action}
                            </p>
                        )}
                        {names.length > 0 && <p className="text-[11px] text-white/35">With: {names.join(', ')}</p>}
                        {failed && <p className="text-xs text-red-300">Failed: {failed.error}</p>}
                        <div className="mt-auto space-y-2 pt-1 text-xs">
                            <div className="flex flex-wrap gap-2">
                                <SmallBtn onClick={() => act({ action: 'regenerate-keyframe', shotId: shot.id })} title="Replace the image with a new one">
                                    New image
                                </SmallBtn>
                                <SmallBtn onClick={() => act({ action: 'add-variations', shotId: shot.id, count: 2 })} title="Make 2 more images to pick from">
                                    +2 images
                                </SmallBtn>
                                <SmallBtn onClick={() => setEditing(true)}>Edit</SmallBtn>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                                <SmallBtn disabled={!still} onClick={() => act({ action: 'animate', shotId: shot.id, engine })} title="Turn the chosen image into a video clip">
                                    {shot.clips.length ? 'New clip' : 'Animate'}
                                </SmallBtn>
                                <SmallBtn disabled={!still} onClick={() => act({ action: 'animate', shotId: shot.id, engine, mode: 'variation', count: 2 })} title="Make 2 more clips to pick from">
                                    +2 clips
                                </SmallBtn>
                                <select value={engine} onChange={(e) => setEngine(e.target.value as MotionEngine)} className="rounded-md border border-white/15 bg-black/40 px-1 py-1" title="Animation engine">
                                    <option value="ai">AI</option>
                                    <option value="camera">Camera</option>
                                </select>
                                {clip && (
                                    <SmallBtn onClick={() => act({ action: 'use-still', shotId: shot.id })} title="Use a camera move over the image instead of a clip">
                                        Use image
                                    </SmallBtn>
                                )}
                            </div>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}

function Thumbs({
    label,
    items,
    selectedId,
    onPick,
    onDelete,
    video,
    minCount = 2
}: {
    label: string;
    items: { id: string; path: string; engine?: string }[];
    selectedId?: string;
    onPick: (id: string) => void;
    onDelete: (id: string) => void;
    video?: boolean;
    minCount?: number;
}) {
    if (items.length < minCount) return null;
    return (
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-white/5 px-2 py-1.5">
            <span className="w-10 shrink-0 text-[10px] uppercase text-white/35">{label}</span>
            {items.map((k, i) => (
                <div key={k.id} className="group relative shrink-0">
                    <button
                        onClick={() => onPick(k.id)}
                        className={`relative block aspect-[9/16] w-9 overflow-hidden rounded border-2 ${k.id === selectedId ? 'border-amber-400' : 'border-transparent opacity-60 hover:opacity-100'}`}
                        title={`Use this ${video ? 'clip' : 'image'}`}
                    >
                        {video ? <video src={`${fileUrl(k.path)}#t=0.5`} muted preload="metadata" className="h-full w-full object-cover" /> : <img src={fileUrl(k.path)} alt="" className="h-full w-full object-cover" />}
                        {video && <span className="absolute bottom-0 right-0 bg-black/70 px-0.5 text-[8px]">{k.engine === 'camera' ? 'cam' : `${i + 1}`}</span>}
                    </button>
                    <button onClick={() => onDelete(k.id)} className="absolute -right-1 -top-1 hidden h-4 w-4 rounded-full bg-black text-[10px] leading-4 text-white/70 group-hover:block" title="Delete">
                        ×
                    </button>
                </div>
            ))}
        </div>
    );
}
