import { useEffect, useMemo, useRef, useState } from 'react';
import { projectEvents } from '../lib/audio';
import { loadExportPrefs } from '../lib/exportPrefs';
import { enqueueExport, useExportJobs } from '../lib/exportQueue';
import type { Quality } from '../lib/video';
import { chatPrompt, splitForChat } from '../lib/prompts';
import { displayWords, groupWords } from '../lib/captions';
import { chatStates } from '../lib/chatOverlay';
import { bleepSpans } from '../lib/censor';
import { parseChatAnswer } from '../lib/freepick';
import { drawScene } from '../lib/draw';
import { outputSize } from '../lib/geometry';
import { CutPlayer, nextJump } from '../lib/cutPlayer';
import type { Followed } from '../lib/follow';
import { useFollow, withFound } from '../lib/useFollow';
import { outputDuration, skipCut } from '../lib/timeline';
import { segmentsFromWords } from '../lib/localAsr';
import { joinVideos, renderCard, renderClip } from '../lib/video';
import { chatSpikes, parseChat, keepMessages } from '../lib/chat';
import { textOverlayPng, wrap } from '../lib/draw';
import { perLine, TITLE_FONT } from '../lib/templates';
import type { Brand, Clip, ContentMode, Picker, Project } from '../lib/types';
import { isMoment, MOMENT_HELP } from '../lib/types';
import { MODES, PICKERS } from './Home';
import { MODE_LABEL, modesOf } from '../lib/modes';
import type { LoadedVideo } from './Studio';
import { fmt, MissingVideo, scoreTone } from './ui';
import type { Reopened } from '../lib/videoLinks';
import { ArrowLeft, Clapperboard, Download, Pencil, Play, RefreshCw } from 'lucide-react';

type Props = {
    project: Project;
    video?: LoadedVideo;
    progress?: { label: string; ratio: number };
    error?: string;
    brand: Brand;
    onOpenClip: (clipId: string) => void;
    onAttach: (f: File) => void;
    /** whether this PC still knows where the video is */
    link?: Reopened['state'];
    onReconnect: () => void;
    onRegenerate: (options: Project['options']) => void;
    onRecaption: (scope: 'clips' | 'clips-best' | 'all') => void;
    onDelete: () => void;
    onChange: (p: Project) => void;
    /** change part of the newest project (for work that takes a while) */
    onPatch: (change: (p: Project) => Project) => Project | undefined;
    onPaste: (answer: string) => Promise<void>;
    onSwitchCaptions: () => void;
    onBack?: () => void;
};

export function saveBlob(blob: Blob, name: string) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 20_000);
}

function lastStep(id: string): string {
    try {
        return (localStorage.getItem(`clipsmith.lastStep.${id}`) ?? '').replace(/ · about \d+ min left/, '');
    } catch {
        return '';
    }
}

/** A title as a file name: letters of every language stay, signs Windows doesn't allow go. */
export const safeName = (t: string) => {
    const n = [...t.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}_\- ]+/gu, '').replace(/\s+/g, ' ').trim()].slice(0, 60).join('').trim();
    // names Windows keeps for itself
    return !n || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n) ? 'clip' : n;
};

export default function ProjectView({ project, video, progress, error, brand, onOpenClip, onAttach, link, onReconnect, onRegenerate, onRecaption, onDelete, onChange, onPatch, onPaste, onSwitchCaptions, onBack }: Props) {
    const [sort, setSort] = useState<'score' | 'time'>('score');
    // "Export all" adds every clip to the shared export queue; this shows how far that batch is
    const jobs = useExportJobs();
    // the latest "Export all" of this project (still found after leaving the page and coming back)
    const group = [...jobs].reverse().find((j) => j.projectId === project.id && j.group)?.group ?? '';
    const batchJobs = group ? jobs.filter((j) => j.group === group) : [];
    const batchLeft = batchJobs.filter((j) => j.status === 'waiting' || j.status === 'rendering');
    const batchNow = batchJobs.find((j) => j.status === 'rendering');
    const batch = batchLeft.length ? { i: batchJobs.findIndex((j) => j === (batchNow ?? batchLeft[0])), n: batchJobs.length, ratio: batchNow?.progress ?? 0 } : null;
    const failed = batchJobs.filter((j) => j.status === 'error');
    const batchError = failed.length ? `${failed.length} export${failed.length > 1 ? 's' : ''} failed: ${failed[0].error}` : '';
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [reel, setReel] = useState(false);
    const [compile, setCompile] = useState(false);
    const [chatMsg, setChatMsg] = useState('');
    const busy = !!progress;
    const [redoOpen, setRedoOpen] = useState(false);

    const clips = useMemo(() => [...project.clips].sort((a, b) => (sort === 'score' ? b.score - a.score : a.start - b.start)), [project.clips, sort]);
    const [filter, setFilter] = useState('');
    const categories = useMemo(() => {
        const m = new Map<string, number>();
        for (const c of project.clips) if (c.category) m.set(c.category, (m.get(c.category) ?? 0) + 1);
        return [...m.entries()].sort((a, b) => b[1] - a[1]);
    }, [project.clips]);
    const shown = filter ? clips.filter((c) => c.category === filter) : clips;
    const [reelStart, setReelStart] = useState(0);

    function exportOne(clip: Project['clips'][number], i: number) {
        if (!video || !project.transcript) return;
        const prefs = loadExportPrefs();
        const words = project.transcript.words;
        enqueueExport({
            label: clip.title || `Clip ${i + 1}`,
            projectId: project.id,
            clipId: clip.id,
            filename: `${safeName(clip.title)}.mp4`,
            again: { quality: prefs.quality, fps: prefs.fps },
            save: saveBlob,
            run: (onProgress) =>
                renderClip({ file: video.file, clip, words, style: project.style, brand, quality: prefs.quality, fps: prefs.fps, videoWidth: project.width, videoHeight: project.height, speakers: project.speakers, music: project.music, chat: project.chat?.messages, onProgress })
        });
    }

    function exportAll() {
        if (!video || !project.transcript) return;
        const g = `all-${Date.now()}`;
        const prefs = loadExportPrefs();
        const words = project.transcript.words;
        // the notes file is written first, so it is there even if you stop halfway
        const notes = clips
            .map((c, i) => {
                const tags = c.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)).join(' ');
                return `${String(i + 1).padStart(2, '0')}. ${c.title}\n${isMoment(c) ? 'Moment strength' : 'Score'}: ${c.score}\n\n${c.description}\n\n${tags}\n`;
            })
            .join('\n------------------------------\n\n');
        saveBlob(new Blob([notes], { type: 'text/plain' }), `${safeName(project.name)} - titles and descriptions.txt`);
        clips.forEach((clip, i) =>
            enqueueExport({
                label: clip.title || `Clip ${i + 1}`,
                projectId: project.id,
                clipId: clip.id,
                group: g,
                filename: `${String(i + 1).padStart(2, '0')} ${safeName(clip.title)}.mp4`,
                again: { quality: prefs.quality, fps: prefs.fps },
                save: saveBlob,
                run: (onProgress) =>
                    renderClip({ file: video.file, clip, words, style: project.style, brand, quality: prefs.quality, fps: prefs.fps, videoWidth: project.width, videoHeight: project.height, speakers: project.speakers, music: project.music, chat: project.chat?.messages, onProgress })
            })
        );
    }

    const thumbBox = project.style.aspect === '16:9' ? 'w-full sm:w-[260px] aspect-video' : project.style.aspect === '1:1' ? 'w-[150px] sm:w-[190px] aspect-square' : 'w-[120px] sm:w-[150px] aspect-[9/16]';
    return (
        <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-5">
                <div className="flex flex-wrap items-end justify-between gap-4">
                    <div className="min-w-0 grow">
                        {onBack && (
                            <button onClick={onBack} className="mb-2 inline-flex items-center gap-1.5 text-sm font-semibold text-muted transition hover:text-white">
                                <ArrowLeft size={14} /> All projects
                            </button>
                        )}
                        <input
                            className="w-full rounded-lg bg-transparent text-[28px] leading-tight font-extrabold tracking-[-0.025em] outline-none transition focus:bg-white/[0.04]"
                            value={project.name}
                            onChange={(e) => onChange({ ...project, name: e.target.value })}
                            aria-label="Project name"
                        />
                        <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm font-medium text-muted">
                            <span>{fmt(project.duration)} video</span>
                            <span>{project.clips.length} clips</span>
                            <span>{project.style.aspect}</span>
                            {project.chat && <span>💬 {project.chat.messages?.length ?? 0} chat messages</span>}
                        </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <button className="btn-ghost h-10" disabled={busy || !video} onClick={() => onRegenerate(project.options)}>
                            <RefreshCw size={15} /> Find new clips
                        </button>
                        <button className="btn-ghost h-10" disabled={!video || clips.length < 2} onClick={() => setCompile(true)} title="Join your best clips into one video">
                            <Clapperboard size={15} /> Compilation
                        </button>
                        <button className="btn-ghost h-10" disabled={!video || clips.length === 0} onClick={() => { setReelStart(0); setReel(true); }}>
                            <Play size={15} /> Watch all
                        </button>
                        <button className="btn-accent h-10 !rounded-[10px] !py-0 text-sm" disabled={busy || !video || !!batch || clips.length === 0} onClick={exportAll}>
                            <Download size={15} />
                            {batch ? `Exporting ${batch.i + 1}/${batch.n} · ${Math.round(batch.ratio * 100)}%` : `Export all (${loadExportPrefs().quality}p)`}
                        </button>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 border-b border-line pb-4">
                    {categories.length > 0 && (
                        <>
                            <button onClick={() => setFilter('')} className={`h-8 rounded-full border px-3.5 text-[13px] font-bold transition ${!filter ? 'border-accent bg-accent text-ink' : 'border-line2 text-muted hover:text-white'}`}>
                                All <span className="opacity-75">{project.clips.length}</span>
                            </button>
                            {categories.map(([cat, n]) => (
                                <button key={cat} onClick={() => setFilter(filter === cat ? '' : cat)} className={`h-8 rounded-full border px-3.5 text-[13px] font-bold transition ${filter === cat ? 'border-accent bg-accent text-ink' : 'border-line2 text-muted hover:text-white'}`}>
                                    {catIcon(cat)} {cat} <span className="opacity-75">{n}</span>
                                </button>
                            ))}
                            <span className="mx-1 hidden h-5 w-px bg-line2 sm:block" />
                        </>
                    )}
                    <ModesMenu
                        modes={modesOf(project.options)}
                        onChange={(ms) => onChange({ ...project, options: { ...project.options, mode: ms[0], modes: ms } })}
                    />
                    <select
                        className="input h-8 !w-auto !rounded-full !py-0 text-[13px] font-semibold"
                        value={project.options.picker ?? 'laughs'}
                        onChange={(e) => onChange({ ...project, options: { ...project.options, picker: e.target.value as Picker } })}
                        aria-label="How to pick clips"
                    >
                        {PICKERS.map((m) => (
                            <option key={m.id} value={m.id}>
                                {m.label}
                            </option>
                        ))}
                    </select>
                    <div className="relative">
                        <button
                            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line2 px-3.5 text-[13px] font-semibold transition hover:border-white/30 disabled:opacity-40"
                            disabled={busy || !video || !project.transcript || project.status !== 'ready'}
                            title="Makes the captions again with the improved timing and the Accurate setting. Your clips and edits stay."
                            onClick={() => setRedoOpen(!redoOpen)}
                        >
                            🔁 Redo captions
                        </button>
                        {redoOpen && (
                            <>
                            <div className="fixed inset-0 z-20" onClick={() => setRedoOpen(false)} />
                            <div className="rise-in absolute top-full left-0 z-30 mt-1.5 flex w-72 flex-col gap-1 rounded-xl border border-line2 bg-raised p-2 shadow-2xl">
                                <button className="rounded-lg px-3 py-2 text-left hover:bg-white/10" disabled={clips.length === 0} onClick={() => { setRedoOpen(false); onRecaption('clips'); }}>
                                    <span className="block text-sm font-bold">⚡ Just the clips (fast)</span>
                                    <span className="block text-xs text-muted">Accurate captions for your clips only. Much faster on long videos.</span>
                                </button>
                                <button className="rounded-lg px-3 py-2 text-left hover:bg-white/10" disabled={clips.length === 0 || (project.options.asr ?? 'local') !== 'local'} onClick={() => { setRedoOpen(false); onRecaption('clips-best'); }} data-redo-best>
                                    <span className="block text-sm font-bold">🎯 Best quality, just the clips</span>
                                    <span className="block text-xs text-muted">The most accurate speech model (about 40% fewer mistakes than Accurate). Slower, and a ~1 GB download the first time.</span>
                                </button>
                                <button className="rounded-lg px-3 py-2 text-left hover:bg-white/10" onClick={() => { setRedoOpen(false); onRecaption('all'); }}>
                                    <span className="block text-sm font-bold">Whole video</span>
                                    <span className="block text-xs text-muted">Every minute again. Takes about as long as the video.</span>
                                </button>
                                <p className="px-3 pb-1 text-[11px] text-muted">Your clips and edits stay. Words you fixed by hand in those parts need fixing again.</p>
                            </div>
                            </>
                        )}
                    </div>
                    <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-line2 px-3.5 text-[13px] font-semibold transition hover:border-white/30" title="Add the stream's chat replay to find moments where chat exploded">
                        💬 {project.chat ? 'Chat added' : 'Add chat'}
                        <input
                            type="file"
                            accept=".json,.txt,.log,application/json,text/plain"
                            className="sr-only"
                            onChange={async (e) => {
                                const input = e.target;
                                const f = input.files?.[0];
                                if (!f) return;
                                const text = await f.text().catch(() => '');
                                input.value = ''; // so the same file can be chosen again
                                const msgs = parseChat(text);
                                if (!msgs.length) {
                                    // the wrong file must not replace a chat that works
                                    setChatMsg(`No chat messages with times were found in “${f.name}”. Choose a Twitch or YouTube chat replay (.json), or a text file with lines like “12:34 name: message”.${project.chat ? ' The chat you added before is still here.' : ''}`);
                                    return;
                                }
                                const spikes = chatSpikes(msgs);
                                onPatch((p) => ({ ...p, chat: { name: f.name, spikes, messages: keepMessages(msgs) } }));
                                setChatMsg(
                                    (spikes.length ? `Found ${spikes.length} moments where chat exploded. Click “Find new clips” to use them.` : 'The chat was added, but it has no moments where chat exploded.') +
                                        (msgs.length ? ` ${msgs.length} messages can also be shown on screen: Effects tab → Chat on screen.` : '')
                                );
                            }}
                        />
                    </label>
                    <div className="ml-auto flex rounded-[10px] border border-line bg-surface p-[3px] text-[13px]">
                        {(['score', 'time'] as const).map((s) => (
                            <button key={s} onClick={() => setSort(s)} className={`rounded-[7px] px-3 py-1 font-bold transition ${sort === s ? 'bg-line2 text-white' : 'text-muted hover:text-white'}`}>
                                {s === 'score' ? 'Best first' : 'In order'}
                            </button>
                        ))}
                    </div>
                </div>
            </div>

            {!video && <MissingVideo fileName={project.fileName} link={link} onAttach={onAttach} onReconnect={onReconnect} className="panel p-4" />}

            {progress && (
                <div className="panel flex flex-col gap-3 p-5">
                    <div className="flex items-center gap-3">
                        <span className="size-5 animate-spin rounded-full border-2 border-white/15 border-t-accent" />
                        <span className="font-semibold">{progress.label}…</span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-white/10">
                        <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${Math.round(progress.ratio * 100)}%` }} />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs text-muted">Keep this tab open. Free captions run on your PC, so long videos take a while.</p>
                        {project.status === 'transcribing' && (project.options.asr ?? 'local') === 'local' && (project.options.asrQuality ?? 'fast') !== 'fastest' && (
                            <button className="btn-ghost !py-1.5 text-xs" onClick={onSwitchCaptions}>
                                Too slow? Switch to faster captions ({({ best: 'Accurate', accurate: 'Balanced', fast: 'Fastest' } as Record<string, string>)[project.options.asrQuality ?? 'fast']})
                            </button>
                        )}
                    </div>
                </div>
            )}
            {(project.status === 'transcribing' || project.status === 'clipping') && !progress && (
                <section className="panel flex flex-wrap items-center justify-between gap-3 border-amber-300/40 p-5">
                    <div>
                        <p className="font-semibold">Processing stopped</p>
                        <p className="text-sm text-muted">
                            The page was closed or refreshed while it was working.
                            {project.partial ? ` Captions are saved up to ${Math.round((project.partial.nextChunk * 120) / 60)} min, so it continues from there.` : ''}
                        </p>
                        {lastStep(project.id) && <p className="text-xs text-muted">It stopped during: {lastStep(project.id)}</p>}
                    </div>
                    <button className="btn-accent !py-2" disabled={!video} onClick={() => onRegenerate(project.options)}>
                        {video ? 'Continue' : 'Select the video first (above)'}
                    </button>
                </section>
            )}

            {project.status === 'awaiting-paste' && project.transcript && !progress && <PastePanel project={project} onPaste={onPaste} />}
            {!!project.previousClips?.length && !progress && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/[0.04] px-3 py-2 text-sm text-muted" data-previous-clips>
                    <span>Your {project.previousClips.length} earlier clip{project.previousClips.length > 1 ? 's are' : ' is'} kept, with the edits you made.</span>
                    <button className="tl-btn" onClick={() => onChange({ ...project, clips: project.previousClips!, previousClips: project.clips.length ? project.clips : undefined, status: 'ready' })}>↩ Switch back to them</button>
                </div>
            )}
            {chatMsg && <p className="rounded-lg bg-sky-500/10 px-3 py-2 text-sm text-sky-100">{chatMsg}</p>}
            {compile && video && <CompilationMaker project={project} clips={clips} video={video} brand={brand} onClose={() => setCompile(false)} />}
            {reel && video && <ReelPreview project={project} clips={clips} start={reelStart} video={video} brand={brand} onClose={() => setReel(false)} onOpen={onOpenClip} onFound={(id, found, before) => onPatch((p) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? withFound(c, found, before) : c)) }))} />}

            {(error || batchError) && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-200">
                    <p>{error || batchError}</p>
                    {error && project.status === 'error' && !progress && video && <button className="btn-ghost shrink-0 !py-1.5 text-xs" onClick={() => onRegenerate(project.options)}>Try again</button>}
                </div>
            )}

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                {shown.map((c, i) => {
                    const job = jobs.find((j) => j.clipId === c.id && j.projectId === project.id && (j.status === 'waiting' || j.status === 'rendering'));
                    const rank = clips.indexOf(c);
                    return (
                        <div
                            key={c.id}
                            role="button"
                            tabIndex={0}
                            onClick={() => onOpenClip(c.id)}
                            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget && (e.preventDefault(), onOpenClip(c.id))}
                            className="panel group rise-in flex cursor-pointer gap-4 p-3.5 text-left transition duration-200 hover:border-white/25 sm:gap-5"
                            style={{ animationDelay: `${Math.min(i, 8) * 30}ms` }}
                        >
                            <div className={`relative shrink-0 self-start overflow-hidden rounded-[10px] bg-black ${thumbBox}`}>
                                {c.thumb ? <img src={c.thumb} alt="" className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.04]" /> : <div className="h-full w-full animate-pulse bg-white/5" />}
                                <span className="absolute inset-0 grid place-items-center opacity-0 transition duration-200 group-hover:opacity-100">
                                    <span className="grid size-11 place-items-center rounded-full bg-white/90 text-ink shadow-xl"><Pencil size={17} /></span>
                                </span>
                                <span className="absolute bottom-2 left-2 rounded-md bg-black/75 px-1.5 py-0.5 text-[11px] font-bold text-white/85">#{rank + 1}</span>
                                <span className="absolute right-2 bottom-2 rounded-md bg-black/75 px-1.5 py-0.5 text-[11px] font-bold tabular-nums">{fmt(outputDuration(c))}</span>
                            </div>
                            <div className="flex min-w-0 grow flex-col">
                                <div className="flex items-center gap-3">
                                    <span className={`text-[38px] leading-none font-extrabold tracking-[-0.04em] tabular-nums ${scoreText(c.score)}`}>
                                        {c.score}
                                        <small className="ml-0.5 text-[15px] font-bold tracking-normal text-white/30">/100</small>
                                    </span>
                                    <span className="text-xs leading-tight font-semibold text-muted" title={isMoment(c) ? MOMENT_HELP : undefined} data-score-kind={isMoment(c) ? 'moment' : 'claude'}>
                                        <b className="block text-[13px] text-white">{isMoment(c) ? 'Moment strength' : 'Viral score'}</b>
                                        {isMoment(c)
                                            ? c.score >= 85 ? 'A lot going on' : c.score >= 60 ? 'Lively' : c.score >= 35 ? 'Some action' : 'Quiet'
                                            : c.score >= 90 ? 'Top clip' : c.score >= 85 ? 'Strong' : c.score >= 70 ? 'Good' : 'Okay'}
                                    </span>
                                </div>
                                <p className="mt-3 line-clamp-2 text-base leading-snug font-extrabold tracking-[-0.01em]">{c.title}</p>
                                <div className="mt-2 flex flex-wrap gap-1.5 text-xs font-bold">
                                    {c.category && <span className="rounded-md bg-rose-400/15 px-2 py-0.5 text-rose-100">{catIcon(c.category)} {c.category}</span>}
                                    <span className="rounded-md bg-raised px-2 py-0.5 text-muted tabular-nums">{fmt(c.start)} – {fmt(c.end)}</span>
                                </div>
                                {(c.reason || c.hook) && (
                                    <p className="mt-2.5 line-clamp-2 text-[13px] leading-relaxed text-muted">
                                        {c.reason ? <><b className="font-bold text-white">Why it works:</b> {c.reason}</> : <>“{c.hook}”</>}
                                    </p>
                                )}
                                {c.subscores && !isMoment(c) && (
                                    <div className="mt-auto grid grid-cols-4 gap-2 pt-3">
                                        <Sub label="Hook" value={c.subscores.hook} />
                                        <Sub label="Flow" value={c.subscores.flow} />
                                        <Sub label={c.category === 'Funny' ? 'Funny' : 'Value'} value={c.subscores.value} />
                                        <Sub label="Shareable" value={c.subscores.shareability} />
                                    </div>
                                )}
                                <div className={`flex ${c.subscores && !isMoment(c) ? 'mt-3' : 'mt-auto pt-3'} flex-wrap gap-2`} onClick={(e) => e.stopPropagation()}>
                                    <button className="btn-accent h-9 !rounded-[10px] !px-4 !py-0 text-[13px]" onClick={() => onOpenClip(c.id)}>
                                        <Pencil size={14} /> Edit
                                    </button>
                                    <button className="btn-ghost h-9 !py-0 text-[13px]" disabled={!video || !project.transcript || !!job} onClick={() => exportOne(c, rank)} data-export-one>
                                        <Download size={14} /> {job ? (job.status === 'waiting' ? 'Waiting…' : `Exporting ${Math.round((job.progress ?? 0) * 100)}%`) : 'Export'}
                                    </button>
                                    <button className="btn-ghost h-9 !py-0 text-[13px]" disabled={!video} onClick={() => { setReelStart(Math.max(0, rank)); setReel(true); }}>
                                        <Play size={14} /> Watch
                                    </button>
                                </div>
                            </div>
                        </div>
                    );
                })}
            </div>

            {project.status === 'ready' && clips.length === 0 && <p className="text-muted">No clips yet.</p>}

            <div className="mt-6 flex justify-end">
                {confirmDelete ? (
                    <div className="flex items-center gap-2 text-sm">
                        <span className="text-muted">Delete this project?</span>
                        <button className="btn-ghost !border-red-400/50 !text-red-300" onClick={onDelete}>Delete</button>
                        <button className="btn-ghost" onClick={() => setConfirmDelete(false)}>Cancel</button>
                    </div>
                ) : (
                    <button className="text-sm text-muted hover:text-red-300" onClick={() => setConfirmDelete(true)}>Delete project</button>
                )}
            </div>
        </div>
    );
}

/** Free clip picking: copy a prompt into a Claude chat, paste the answer back. Long videos are split into parts. */
function PastePanel({ project, onPaste }: { project: Project; onPaste: (answer: string) => Promise<void> }) {
    const parts = useMemo(() => {
        const t = project.transcript!;
        const o = project.options;
        const opts = { mode: o.mode ?? 'funny', modes: modesOf(o), minSeconds: o.minSeconds, maxSeconds: o.maxSeconds, maxClips: o.maxClips, topic: o.topic };
        const chunks = splitForChat(segmentsFromWords(t.words), projectEvents(project));
        const perPart = Math.max(2, Math.ceil(o.maxClips / chunks.length) + 1);
        return chunks.map((c, i) => chatPrompt(c.segments, c.events, { ...opts, maxClips: chunks.length > 1 ? perPart : o.maxClips }, { index: i, count: chunks.length }));
    }, [project.transcript, project.options, project.chat, project.visual, project.gameScreens]);
    const [rawAnswers, setAnswers] = useState<string[]>(() => parts.map(() => ''));
    // one answer box per part, even if the number of parts changes (e.g. after redoing captions)
    const answers = parts.map((_, i) => rawAnswers[i] ?? '');
    const [copied, setCopied] = useState<number | null>(null);
    const [err, setErr] = useState('');
    const [busy, setBusy] = useState(false);

    async function copy(i: number) {
        try {
            await navigator.clipboard.writeText(parts[i]);
            setCopied(i);
        } catch {
            setErr('Copying failed. Click inside the grey box, press Ctrl+A then Ctrl+C.');
        }
    }

    async function create() {
        setErr('');
        setBusy(true);
        try {
            // check every part by itself, so a bad one can be named
            answers.forEach((a, i) => {
                if (!a.trim() || parts.length < 2) return;
                try {
                    parseChatAnswer(a, project.duration);
                } catch (e) {
                    // Claude may answer [] when a part has nothing good in it
                    if (!/^\s*(```(json)?)?\s*\[\s*\]\s*(```)?\s*$/.test(a)) throw new Error(`Part ${i + 1}: ${(e as Error).message} You can also empty that box and continue with the other parts.`);
                }
            });
            await onPaste(answers.filter((a) => a.trim()).join('\n'));
        } catch (e) {
            setErr((e as Error).message);
        } finally {
            setBusy(false);
        }
    }

    return (
        <section className="panel flex flex-col gap-5 p-5 sm:p-6">
            <div>
                <h2 className="text-xl font-bold">Captions are ready. Now let Claude pick the clips (free)</h2>
                <p className="mt-1 text-sm text-muted">
                    Uses your normal Claude chat, so it costs nothing extra.
                    {parts.length > 1 ? ` Your video is long, so it is split into ${parts.length} parts. Do each part in its own new chat; you can create clips after any of them.` : ''}
                </p>
            </div>
            {parts.map((prompt, i) => (
                <div key={i} className={`flex flex-col gap-3 ${parts.length > 1 ? 'rounded-xl border border-white/10 p-4' : ''}`}>
                    {parts.length > 1 && <p className="font-semibold">Part {i + 1} of {parts.length} {answers[i].trim() ? '✓' : ''}</p>}
                    <ol className="flex flex-col gap-3 text-sm">
                        <li className="flex flex-wrap items-center gap-2">
                            <b>1.</b>
                            <button className="btn-accent !py-2" onClick={() => copy(i)}>{copied === i ? 'Copied ✓' : 'Copy prompt'}</button>
                            <span className="text-xs text-muted">{Math.round(prompt.length / 1000)}k characters</span>
                        </li>
                        <li>
                            <b>2.</b> Open a <b>new chat</b> at <a href="https://claude.ai/new" target="_blank" rel="noreferrer">claude.ai</a>, paste it (Ctrl+V) and send.
                        </li>
                        <li className="flex flex-col gap-2">
                            <span><b>3.</b> Copy Claude’s whole answer and paste it here:</span>
                            <textarea
                                value={answers[i]}
                                onChange={(e) => setAnswers(answers.map((a, k) => (k === i ? e.target.value : a)))}
                                className="input h-24 font-mono text-xs"
                                placeholder='[{"title": "...", "start": 12.3, ...}]'
                                aria-label={parts.length > 1 ? `Claude's answer for part ${i + 1}` : "Claude's answer"}
                            />
                        </li>
                    </ol>
                    <textarea readOnly value={prompt} className="input h-12 font-mono text-[10px] opacity-60" aria-label="Prompt" onFocus={(e) => e.currentTarget.select()} />
                </div>
            ))}
            {err && <p className="rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-200">{err}</p>}
            <button className="btn-accent" disabled={!answers.some((a) => a.trim()) || busy} onClick={create}>{busy ? 'Creating clips…' : 'Create my clips'}</button>
        </section>
    );
}

/** Plays every clip back to back, like scrolling Shorts. */
function ReelPreview({ project, clips, start = 0, video, brand, onClose, onOpen, onFound }: { onFound: (clipId: string, found: Followed, before: Clip['track']) => void; project: Project; clips: Project['clips']; start?: number; video: LoadedVideo; brand: Brand; onClose: () => void; onOpen: (id: string) => void }) {
    const [i, setI] = useState(() => Math.min(start, Math.max(0, clips.length - 1)));
    const vRef = useRef<HTMLVideoElement | null>(null);
    const playerA = useRef<HTMLVideoElement>(null);
    const playerB = useRef<HTMLVideoElement>(null);
    const players = useRef(new CutPlayer());
    const cRef = useRef<HTMLCanvasElement>(null);
    const logo = useMemo(() => {
        if (!brand.logo) return null;
        const img = new Image();
        img.src = brand.logo;
        return img;
    }, [brand.logo]);
    const clip = clips[i];
    useFollow(video.url, clip, project.style, onFound);
    const groups = useMemo(() => groupWords(displayWords(project.transcript?.words ?? [], clip, project.style, project.speakers, false), perLine(project.style)), [clip, project]);
    const size = outputSize(project.style.aspect, 540);
    const chat = useMemo(() => (project.style.chatOverlay?.on ? chatStates(clip, project.chat?.messages) : []), [clip, project]);
    const bleeps = useMemo(() => (project.style.censor === 'bleep' ? bleepSpans((project.transcript?.words ?? []).filter((w) => w.end > clip.start && w.start < clip.end)) : []), [clip, project]);
    // the reel plays the clip itself, without the replay and the freeze ending: its progress bar counts the same way
    const played = useMemo(() => ({ ...clip, replay: undefined, freeze: undefined }), [clip]);
    const ref = useRef({ clip, played, groups, i, chat, bleeps });
    ref.current = { clip, played, groups, i, chat, bleeps };

    useEffect(() => {
        players.current.attach(playerA.current, playerB.current);
        if (!players.current.active) return;
        const v = (vRef.current = players.current.jump(clip.start));
        v.play().catch(() => {});
    }, [i]);

    useEffect(() => {
        let raf = 0;
        const loop = () => {
            players.current.attach(playerA.current, playerB.current);
            let v = (vRef.current = players.current.active);
            const c = cRef.current;
            const r = ref.current;
            if (v && c) {
                const skip = skipCut(r.clip, v.currentTime);
                if (skip - v.currentTime > 0.03) {
                    if (v.paused) v.currentTime = skip;
                    else v = vRef.current = players.current.jump(skip);
                }
                // the other player gets ready at the next cut, or at the start of the next clip
                const cut = nextJump({ ...r.clip, replay: undefined, freeze: undefined }, v.currentTime);
                players.current.prepare(cut === r.clip.start ? clips[(r.i + 1) % clips.length].start : cut);
                if (v.currentTime >= r.clip.end) {
                    // next clip; after the last one, start the whole reel again instead of playing on into the raw video
                    if (r.i + 1 < clips.length) setI(r.i + 1);
                    else if (clips.length > 1) setI(0);
                    else v.currentTime = r.clip.start;
                }
                // swears are silent here (the editor and the export play the beep)
                const quiet = r.bleeps.some((b) => v!.currentTime >= b.start && v!.currentTime < b.end);
                if (quiet !== v.muted) v.muted = quiet;
                const pic = players.current.picture();
                if (pic) drawScene(c.getContext('2d')!, pic, v.currentTime, { clip: r.played, style: project.style, brand, groups: r.groups, logo, chat: r.chat });
            }
            raf = requestAnimationFrame(loop);
        };
        raf = requestAnimationFrame(loop);
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
            if (e.key === 'ArrowDown' || e.key === 'ArrowRight') setI((x) => Math.min(clips.length - 1, x + 1));
            if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') setI((x) => Math.max(0, x - 1));
        };
        window.addEventListener('keydown', onKey);
        return () => {
            cancelAnimationFrame(raf);
            window.removeEventListener('keydown', onKey);
        };
    }, []);

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center gap-4 bg-black/90 p-4" onClick={onClose}>
            <div className="flex flex-col items-center gap-3" onClick={(e) => e.stopPropagation()}>
                <div className="overflow-hidden rounded-2xl border border-white/15" style={{ height: 'min(78vh, 720px)', aspectRatio: `${size.W} / ${size.H}`, maxWidth: '92vw' }}>
                    <canvas ref={cRef} width={size.W} height={size.H} className="h-full w-full" onClick={() => (vRef.current?.paused ? vRef.current.play() : vRef.current?.pause())} />
                </div>
                <p className="max-w-sm text-center font-semibold">{clip.title}</p>
                <div className="flex items-center gap-2 text-sm">
                    <button className="btn-ghost" disabled={i === 0} onClick={() => setI(i - 1)}>↑ Previous</button>
                    <span className="text-muted tabular-nums">{i + 1} / {clips.length}</span>
                    <button className="btn-ghost" disabled={i >= clips.length - 1} onClick={() => setI(i + 1)}>Next ↓</button>
                    <button className="btn-ghost" onClick={() => onOpen(clip.id)}>Edit this clip</button>
                    <button className="btn-ghost" onClick={onClose}>Close</button>
                </div>
            </div>
            {[playerA, playerB].map((el, k) => <video key={k} ref={el} src={video.url} playsInline preload="auto" className="pointer-events-none fixed top-0 left-0 size-px opacity-0" />)}
        </div>
    );
}

/** Joins chosen clips into one video, optionally with a countdown card before each. */
function CompilationMaker({ project, clips, video, brand, onClose }: { project: Project; clips: Project['clips']; video: LoadedVideo; brand: Brand; onClose: () => void }) {
    const [chosen, setChosen] = useState<string[]>(() => clips.slice(0, Math.min(5, clips.length)).map((c) => c.id));
    const [countdown, setCountdown] = useState(true);
    const [quality, setQuality] = useState<Quality>(1080);
    const [busy, setBusy] = useState<string | null>(null);
    const [err, setErr] = useState('');
    const picked = clips.filter((c) => chosen.includes(c.id));
    // countdown: weakest first, best last
    const order = countdown ? [...picked].sort((a, b) => a.score - b.score) : picked;

    async function make() {
        setErr('');
        try {
            const { W, H } = outputSize(project.style.aspect, quality);
            const parts: Uint8Array[] = [];
            for (let i = 0; i < order.length; i++) {
                const c = order[i];
                if (countdown) {
                    setBusy(`Title card ${i + 1} of ${order.length}`);
                    const num = order.length - i;
                    const png = await textOverlayPng(W, H, (ctx) => {
                        const g = ctx.createLinearGradient(0, 0, 0, H);
                        g.addColorStop(0, '#14171c');
                        g.addColorStop(1, '#0b0d10');
                        ctx.fillStyle = g;
                        ctx.fillRect(0, 0, W, H);
                        ctx.textAlign = 'center';
                        ctx.textBaseline = 'middle';
                        ctx.fillStyle = project.style.highlight;
                        ctx.font = `${W * 0.28}px ${TITLE_FONT.css}, sans-serif`;
                        ctx.fillText(`#${num}`, W / 2, H * 0.4);
                        ctx.fillStyle = '#ffffff';
                        const size = W * 0.065;
                        ctx.font = `${size}px ${TITLE_FONT.css}, 'Apple Color Emoji', 'Segoe UI Emoji', sans-serif`;
                        wrap(ctx, c.title, W * 0.84).slice(0, 3).forEach((l, k) => ctx.fillText(l, W / 2, H * 0.58 + k * size * 1.2));
                    });
                    parts.push(await renderCard(png, 1.5, quality, true));
                }
                setBusy(`Rendering clip ${i + 1} of ${order.length}`);
                const blob = await renderClip({
                    file: video.file,
                    clip: c,
                    words: project.transcript?.words ?? [],
                    style: project.style,
                    brand,
                    quality,
                    videoWidth: project.width,
                    videoHeight: project.height,
                    speakers: project.speakers,
                    music: project.music,
                    chat: project.chat?.messages,
                    needSound: true,
                    onProgress: (r) => setBusy(`Rendering clip ${i + 1} of ${order.length} · ${Math.round(r * 100)}%`)
                });
                parts.push(new Uint8Array(await blob.arrayBuffer()));
            }
            setBusy('Joining everything');
            saveBlob(await joinVideos(parts), `${safeName(project.name)} - compilation.mp4`);
            onClose();
        } catch (e) {
            setErr((e as Error).message);
        } finally {
            setBusy(null);
        }
    }

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => !busy && onClose()}>
            <div className="panel flex max-h-[90vh] w-full max-w-lg flex-col gap-4 overflow-y-auto p-5" onClick={(e) => e.stopPropagation()}>
                <div>
                    <h2 className="text-xl font-bold">Make a compilation</h2>
                    <p className="text-sm text-muted">Join your best clips into one video, for example a “Top 5 funniest moments”.</p>
                </div>
                <div className="flex flex-col gap-1.5">
                    {clips.map((c) => (
                        <label key={c.id} className="flex items-center gap-3 rounded-lg bg-white/[0.04] px-3 py-2 text-sm">
                            <input type="checkbox" checked={chosen.includes(c.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, c.id] : chosen.filter((x) => x !== c.id))} className="size-4 accent-[var(--color-accent)]" />
                            <span className={`rounded px-1.5 text-xs font-bold ${scoreTone(c.score)}`}>{c.score}</span>
                            <span className="min-w-0 flex-1 truncate">{c.title}</span>
                            <span className="text-xs text-muted tabular-nums">{fmt(outputDuration(c))}</span>
                        </label>
                    ))}
                </div>
                <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={countdown} onChange={(e) => setCountdown(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
                    Countdown with numbered title cards (#{picked.length} … #1, best clip last)
                </label>
                <div className="flex gap-2 text-sm">
                    {([720, 1080, 1440] as const).map((q) => (
                        <button key={q} className={`rounded-lg px-3 py-1.5 ${quality === q ? 'bg-accent text-ink' : 'bg-white/[0.06]'}`} onClick={() => setQuality(q)}>{q}p</button>
                    ))}
                </div>
                {err && <p className="rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-200">{err}</p>}
                <div className="flex gap-2">
                    <button className="btn-accent grow" disabled={picked.length < 2 || !!busy} onClick={make}>{busy ?? `Make video from ${picked.length} clips`}</button>
                    <button className="btn-ghost" disabled={!!busy} onClick={onClose}>Close</button>
                </div>
                <p className="text-xs text-muted">Each clip is exported with its own captions and effects, then everything is joined. This takes about as long as exporting each clip.</p>
            </div>
        </div>
    );
}

/** Pick one or more kinds of moments for "Find new clips". */
function ModesMenu({ modes, onChange }: { modes: ContentMode[]; onChange: (m: ContentMode[]) => void }) {
    const [open, setOpen] = useState(false);
    const toggle = (m: ContentMode) => onChange(modes.includes(m) ? (modes.length > 1 ? modes.filter((x) => x !== m) : modes) : [...modes, m]);
    return (
        <div className="relative">
            <button className="inline-flex h-8 items-center gap-1 rounded-full border border-line2 bg-raised px-3.5 text-left text-[13px] font-semibold transition hover:border-white/30" onClick={() => setOpen(!open)} aria-label="Type of moments to find" aria-expanded={open}>
                {modes.map((m) => MODE_LABEL[m]).join(' + ')} ▾
            </button>
            {open && (
                <>
                    <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
                    <div className="absolute z-40 mt-1 flex w-56 flex-col gap-0.5 rounded-xl border border-white/10 bg-surface p-1.5 shadow-xl" data-modes-menu>
                        {MODES.map((m) => (
                            <label key={m.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-white/5">
                                <input type="checkbox" checked={modes.includes(m.id)} onChange={() => toggle(m.id)} className="accent-[var(--color-accent)]" />
                                <span className="font-semibold">{m.label}</span>
                                <span className="ml-auto text-xs text-muted">{m.hint}</span>
                            </label>
                        ))}
                        <p className="px-2 pt-1 text-xs text-muted">Each kind gets its own best clips. Click “Find new clips” to use them.</p>
                    </div>
                </>
            )}
        </div>
    );
}

function scoreText(score: number) {
    return score >= 85 ? 'text-accent' : score >= 70 ? 'text-amber-300' : 'text-white';
}

function catIcon(cat: string) {
    const c = cat.toLowerCase();
    if (c.includes('funn')) return '😂';
    if (c.includes('gam')) return '🎮';
    if (c.includes('rage')) return '🤬';
    if (c.includes('awk')) return '😬';
    if (c.includes('wast') || c.includes('bust')) return '💀';
    if (c.includes('stor')) return '📖';
    if (c.includes('insight')) return '💡';
    if (c.includes('hot')) return '🔥';
    return '✨';
}

function Sub({ label, value }: { label: string; value: number }) {
    const v = Math.max(0, Math.min(100, value));
    return (
        <div className="text-[11.5px] font-semibold text-muted">
            {label}
            <b className="block text-sm font-extrabold text-white tabular-nums">{value}</b>
            <span className="mt-1 block h-[3px] overflow-hidden rounded-full bg-line2">
                <span className="block h-full rounded-full bg-white/85" style={{ width: `${v}%` }} />
            </span>
        </div>
    );
}
