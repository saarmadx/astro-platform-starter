'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import type { Character, Job, Project } from '@/lib/types';
import { FinalVideoPanel } from './FinalVideoPanel';
import { ShotCard } from './ShotCard';
import { Btn, fileUrl, SmallBtn, type Act } from './ui';

type Data = { project: Project; jobs: Job[]; ahead: number };

const isActive = (j: Job) => j.status === 'queued' || j.status === 'running';

const JOB_LABEL: Record<Job['type'], string> = { script: 'Script', reference: 'Reference image', keyframe: 'Keyframe', clip: 'Clip', voice: 'Narration', render: 'Final video' };

export function ProjectBoard({ id, styles }: { id: string; styles: { id: string; name: string }[] }) {
    const router = useRouter();
    const [data, setData] = useState<Data | null>(null);
    const [error, setError] = useState('');

    const load = useCallback(async () => {
        const res = await fetch(`/api/projects/${id}`, { cache: 'no-store' });
        if (res.status === 404) return router.push('/');
        if (res.ok) setData(await res.json());
    }, [id, router]);

    const active = data?.jobs.some(isActive) ?? true;
    useEffect(() => {
        load();
        const t = setInterval(load, active ? 1500 : 6000);
        return () => clearInterval(t);
    }, [load, active]);

    const act: Act = useCallback(
        async (body) => {
            setError('');
            const res = await fetch(`/api/projects/${id}/actions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'Request failed');
            await load();
        },
        [id, load]
    );

    if (!data) return <p className="text-white/50">Loading…</p>;
    const { project, jobs, ahead } = data;
    const running = jobs.find((j) => j.status === 'running');
    const queued = jobs.filter((j) => j.status === 'queued');
    const recentFailures = jobs.filter((j) => j.status === 'failed').slice(-3).reverse();
    const scriptJob = [...jobs].reverse().find((j) => j.type === 'script');
    const totalSec = project.shots.reduce((a, s) => a + s.durationSec, 0);
    const missing = project.shots.filter((s) => s.keyframes.length === 0).length + project.characters.filter((c) => !c.reference).length;

    async function remove() {
        if (!confirm('Delete this video and all its images?')) return;
        await fetch(`/api/projects/${id}`, { method: 'DELETE' });
        router.push('/');
    }

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                    <Link href="/" className="text-xs text-white/40 hover:text-white">
                        ← All videos
                    </Link>
                    <h1 className="text-2xl font-bold">{project.script?.title ?? 'Writing script…'}</h1>
                    <p className="text-sm text-white/50">{project.topic}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                    <select
                        value={project.settings.stylePresetId}
                        onChange={(e) => act({ action: 'update-settings', stylePresetId: e.target.value })}
                        className="rounded-lg border border-white/10 bg-black/40 p-2"
                        title="Look (applies to images rendered from now on)"
                    >
                        {styles.map((s) => (
                            <option key={s.id} value={s.id}>
                                {s.name}
                            </option>
                        ))}
                    </select>
                    <label className="flex items-center gap-1.5 rounded-lg border border-white/10 px-2 py-2 text-white/70">
                        <input type="checkbox" checked={project.settings.practice} onChange={(e) => act({ action: 'update-settings', practice: e.target.checked })} />
                        Practice
                    </label>
                    <Btn onClick={() => confirm('Write a brand-new script? This replaces all shots and images.') && act({ action: 'regenerate-script' })}>New script</Btn>
                    {missing > 0 && !active && <Btn onClick={() => act({ action: 'generate-missing' })}>Render missing ({missing})</Btn>}
                    {project.shots.length > 0 && <Btn onClick={() => confirm(`Re-render all ${project.shots.length} keyframes?`) && act({ action: 'regenerate-all-keyframes' })}>Re-render all</Btn>}
                    {project.shots.length > 0 && (
                        <Btn
                            onClick={() => {
                                const todo = project.shots.filter((s) => s.keyframes.length && !s.clips.length).length;
                                const engine = project.settings.motion;
                                if (!todo) return act({ action: 'animate-all' });
                                const warn = engine === 'ai' && !project.settings.practice ? `\n\nAI animation is slow on an 8 GB card (several minutes per shot) — good to leave running overnight.` : '';
                                if (confirm(`Animate ${todo} shot(s) with ${engine === 'ai' ? 'AI video' : 'camera moves'}?${warn}`)) act({ action: 'animate-all' });
                            }}
                        >
                            Animate all
                        </Btn>
                    )}
                    <Btn onClick={remove} danger>
                        Delete
                    </Btn>
                </div>
            </div>

            {/* Queue status */}
            {(running || queued.length > 0) && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/30 bg-amber-400/5 px-4 py-3 text-sm">
                    <div className="flex items-center gap-3">
                        <span className="h-3 w-3 animate-pulse rounded-full bg-amber-400" />
                        <span>
                            {running ? (running.message ?? `${JOB_LABEL[running.type]}…`) : ahead > 0 ? `Waiting for ${ahead} job(s) from other videos…` : 'Starting…'}
                            {queued.length > 0 && <span className="text-white/50"> · {queued.length} more in line</span>}
                        </span>
                    </div>
                    <button onClick={() => act({ action: 'cancel-jobs' })} className="text-xs text-white/50 hover:text-white">
                        Cancel all
                    </button>
                </div>
            )}
            {recentFailures.map((j) => (
                <div key={j.id} className="rounded-xl border border-red-400/30 bg-red-400/5 px-4 py-3 text-sm">
                    <span className="font-semibold text-red-300">{JOB_LABEL[j.type]} failed:</span> <span className="text-white/80">{j.error}</span>
                </div>
            ))}
            {error && <p className="text-sm text-red-400">{error}</p>}

            {project.script ? (
                <>
                    {/* Script + fact check */}
                    <section className="grid gap-4 lg:grid-cols-2">
                        <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
                            <div className="mb-2 flex items-baseline justify-between">
                                <h2 className="text-sm font-semibold uppercase tracking-wide text-white/50">Narration</h2>
                                <span className="text-xs text-white/40">
                                    {project.shots.length} shots · ~{Math.round(totalSec)}s{project.shots.every((s) => s.voice) ? '' : ' (estimated)'}
                                </span>
                            </div>
                            <p className="leading-relaxed text-white/85">{project.script.narration}</p>
                        </div>
                        <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
                            <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-white/50">Fact check</h2>
                            {project.settings.kind === 'story' ? (
                                <p className="text-sm text-white/40">Story mode — no fact check.</p>
                            ) : !project.script.factCheck?.claims.length ? (
                                <p className="text-sm text-white/40">No claims found.</p>
                            ) : (
                                <ul className="space-y-2 text-sm">
                                    {project.script.factCheck.claims.map((c, i) => (
                                        <li key={i} className="flex gap-2">
                                            <span className={`mt-0.5 h-fit shrink-0 rounded px-1.5 text-xs font-semibold ${c.status === 'ok' ? 'bg-emerald-400/15 text-emerald-300' : c.status === 'false' ? 'bg-red-400/15 text-red-300' : 'bg-amber-400/15 text-amber-300'}`}>
                                                {c.status === 'ok' ? 'OK' : c.status === 'false' ? 'WRONG' : 'CHECK'}
                                            </span>
                                            <span>
                                                <span className="text-white/85">{c.claim}</span>
                                                {c.note && <span className="block text-xs text-white/45">{c.note}</span>}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    </section>

                    <FinalVideoPanel project={project} jobs={jobs} act={act} />

                    {/* Characters */}
                    {project.characters.length > 0 && (
                        <section>
                            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/50">Recurring characters &amp; objects</h2>
                            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                                {project.characters.map((c) => (
                                    <CharacterCard key={c.id} character={c} busy={jobs.some((j) => isActive(j) && j.targetId === c.id)} act={act} />
                                ))}
                            </div>
                        </section>
                    )}

                    {/* Shot board */}
                    <section>
                        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-white/50">Shot board</h2>
                        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                            {project.shots.map((s, i) => (
                                <ShotCard key={s.id} shot={s} index={i} characters={project.characters} jobs={jobs.filter((j) => j.targetId === s.id)} act={act} defaultEngine={project.settings.motion} />
                            ))}
                        </div>
                    </section>
                </>
            ) : (
                scriptJob?.status !== 'failed' && (
                    <div className="rounded-xl border border-white/10 p-10 text-center text-white/50">
                        Writing the script… with a local AI this usually takes 1–3 minutes.
                        <div className="mt-1 text-xs text-white/30">You can leave this page — work continues in the background.</div>
                    </div>
                )
            )}
        </div>
    );
}

function CharacterCard({ character, busy, act }: { character: Character; busy: boolean; act: Act }) {
    const [editing, setEditing] = useState(false);
    const [desc, setDesc] = useState(character.description);
    useEffect(() => {
        if (!editing) setDesc(character.description);
    }, [character.description, editing]);

    return (
        <div className="flex gap-3 rounded-xl border border-white/10 bg-white/[0.02] p-3">
            <div className="relative aspect-[9/16] w-24 shrink-0 overflow-hidden rounded-lg bg-white/5">
                {character.reference && <img src={fileUrl(character.reference.path)} alt={character.name} className="h-full w-full object-cover" />}
                {busy && <div className="absolute inset-0 grid place-items-center bg-black/50 text-xs">Rendering…</div>}
            </div>
            <div className="min-w-0 flex-1 space-y-2 text-sm">
                <div className="font-semibold">{character.name}</div>
                {editing ? (
                    <textarea value={desc} onChange={(e) => setDesc(e.target.value)} rows={4} className="w-full rounded border border-white/10 bg-black/40 p-2 text-xs" />
                ) : (
                    <p className="line-clamp-4 text-xs text-white/55">{character.description}</p>
                )}
                <div className="flex flex-wrap gap-2 text-xs">
                    {editing ? (
                        <>
                            <SmallBtn
                                onClick={async () => {
                                    await act({ action: 'update-character', characterId: character.id, description: desc });
                                    setEditing(false);
                                }}
                            >
                                Save
                            </SmallBtn>
                            <SmallBtn onClick={() => setEditing(false)}>Cancel</SmallBtn>
                        </>
                    ) : (
                        <SmallBtn onClick={() => setEditing(true)}>Edit look</SmallBtn>
                    )}
                    <SmallBtn disabled={busy} onClick={() => act({ action: 'regenerate-reference', characterId: character.id })}>
                        Regenerate
                    </SmallBtn>
                </div>
            </div>
        </div>
    );
}
