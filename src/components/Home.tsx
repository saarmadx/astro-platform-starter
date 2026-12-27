import { useEffect, useMemo, useRef, useState } from 'react';
import { TEMPLATES } from '../lib/templates';
import { loadStylePrefs } from '../lib/stylePrefs';
import { LANGUAGES } from '../lib/localAsr';
import type { Aspect, AsrEngine, AsrQuality, ContentMode, Picker, Project } from '../lib/types';
import { TemplateSwatch } from './ui';
import { droppedFiles, pickVideos } from '../lib/videoLinks';
import { lastBackup, readBackup } from '../lib/store';
import { BUILT_IN_TEMPLATES, loadPresets, type Preset } from '../lib/presets';
import { Captions, ChevronDown, Download, Film, Languages, Layers, LayoutTemplate, SlidersHorizontal, Smartphone, Sparkles, Target, Timer, Upload, UploadCloud, Wand2 } from 'lucide-react';

export type NewProjectInput = {
    file: File;
    chatFile?: File;
    aspect: Aspect;
    template: string;
    highlight: string;
    options: Project['options'];
    /** captions-only: keep the video's own shape */
    keepShape?: boolean;
    /** a look applied to every clip */
    preset?: Preset;
};

const LONG_MINUTES = 40;
/** Video length in minutes, read from the file's header (0 if the browser can't tell). */
function videoMinutes(f: File): Promise<number> {
    return new Promise((res) => {
        const v = document.createElement('video');
        const url = URL.createObjectURL(f);
        // let go of the video before its link is deleted, or a late read can miss the file
        const done = (m: number) => { v.onloadedmetadata = v.onerror = null; v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); res(m); };
        const t = setTimeout(() => done(0), 8000);
        v.preload = 'metadata';
        v.onloadedmetadata = () => { clearTimeout(t); done(Number.isFinite(v.duration) ? v.duration / 60 : 0); };
        v.onerror = () => { clearTimeout(t); done(0); };
        v.src = url;
    });
}

const LENGTHS = [
    { id: 'auto', label: 'Auto', min: 15, max: 90 },
    { id: 'short', label: 'Under 30s', min: 10, max: 30 },
    { id: 'mid', label: '30–60s', min: 30, max: 60 },
    { id: 'long', label: '60–90s', min: 60, max: 90 }
];

export const MODES: { id: ContentMode; label: string; hint: string }[] = [
    { id: 'viral', label: 'Most viral', hint: 'Best of everything' },
    { id: 'funny', label: '😂 Funny', hint: 'Jokes, banter, reactions' },
    { id: 'awkward', label: '😬 Awkward', hint: 'Silences, cringe, bombs' },
    { id: 'gaming', label: '🎮 Gaming', hint: 'Fails, chaos, hype' },
    { id: 'rage', label: '🤬 Rage', hint: 'Yelling, losing it' },
    { id: 'insightful', label: 'Insightful', hint: 'Advice and facts' },
    { id: 'story', label: 'Stories', hint: 'Anecdotes with a payoff' },
    { id: 'hot-takes', label: 'Hot takes', hint: 'Bold opinions, debates' }
];

export const PICKERS: { id: Picker; label: string; hint: string }[] = [
    { id: 'chat', label: 'With Claude chat', hint: 'Free · smartest · copy & paste once' },
    { id: 'laughs', label: 'Laugh detector', hint: 'Free · automatic · needs audible laughs' },
    { id: 'api', label: 'Claude API', hint: 'Paid · automatic · needs a key' }
];

const ASPECTS: { id: Aspect; label: string; hint: string }[] = [
    { id: '9:16', label: '9:16', hint: 'Shorts, TikTok, Reels' },
    { id: '1:1', label: '1:1', hint: 'Feed posts' },
    { id: '16:9', label: '16:9', hint: 'YouTube, X' }
];

type Props = {
    projects: Project[];
    running: Record<string, { label: string; ratio: number }>;
    onCreate: (inputs: NewProjectInput[]) => Promise<{ name: string; reason: string }[]>;
    onOpen: (id: string) => void;
    onOpenClip: (projectId: string, clipId: string) => void;
    onRestore: (b: { projects: Project[]; settings: Record<string, string> }) => { added: number; kept: number };
    onBackup: () => void;
    accessCode: string;
    setAccessCode: (c: string) => void;
};

export default function Home({ projects, running, onCreate, onOpen, onOpenClip, onRestore, onBackup, accessCode, setAccessCode }: Props) {
    const [files, setFiles] = useState<File[]>([]);
    const file = files[0] ?? null;
    const [presetName, setPresetName] = useState('');
    const [savedPresets, setSavedPresets] = useState<Preset[]>([]);
    useEffect(() => setSavedPresets(loadPresets()), []);
    const allPresets = [...BUILT_IN_TEMPLATES, ...savedPresets];
    const [job, setJob] = useState<'clips' | 'captions'>('clips');
    const [keepShape, setKeepShape] = useState(true);
    const captionsOnly = job === 'captions';
    const [length, setLength] = useState('auto');
    const [maxClips, setMaxClips] = useState(10);
    const [aspect, setAspect] = useState<Aspect>('9:16');
    const [template, setTemplate] = useState('punch');
    // start on the caption style you used last time
    useEffect(() => {
        const t = loadStylePrefs().template;
        if (t && t !== 'none' && TEMPLATES.some((x) => x.id === t)) setTemplate(t);
    }, []);
    const [topic, setTopic] = useState('');
    // one or more kinds of moments; each gets its own best clips
    const [modes, setModes] = useState<ContentMode[]>(['funny']);
    const toggleMode = (m: ContentMode) => setModes((cur) => (cur.includes(m) ? (cur.length > 1 ? cur.filter((x) => x !== m) : cur) : [...cur, m]));
    const [picker, setPicker] = useState<Picker>('chat');
    const [asr, setAsr] = useState<AsrEngine>('local');
    const [language, setLanguage] = useState('english');
    const [asrQuality, setAsrQuality] = useState<AsrQuality>('fast');
    const [speedBoost, setSpeedBoost] = useState(false);
    // look for WASTED / BUSTED screens: on by itself for gaming and rage clips (can be switched off)
    const [gameScan, setGameScan] = useState(false);
    const gameTouched = useRef(false);
    // look at the picture for eye-catching moments (on unless you switch it off)
    const [eyeScan, setEyeScan] = useState(true);
    // redo the clips' captions with Best: on by itself when the graphics card makes it quick
    const [polishBest, setPolishBest] = useState(false);
    const polishTouched = useRef(false);
    // names and game words the speech model can't know (remembered between videos)
    const [vocab, setVocabState] = useState('');
    useEffect(() => {
        try {
            setVocabState(localStorage.getItem('clipsmith.vocab') ?? '');
        } catch {
            /* no storage */
        }
    }, []);
    const setVocab = (v: string) => {
        setVocabState(v);
        try {
            localStorage.setItem('clipsmith.vocab', v);
        } catch {
            /* not important */
        }
    };
    // optional face zoom on awkward silences, off unless you switch it on (remembered)
    const [faceZoom, setFaceZoomState] = useState(false);
    useEffect(() => {
        try {
            setFaceZoomState(localStorage.getItem('clipsmith.faceZoom') === '1');
        } catch {
            /* no storage: stays off */
        }
    }, []);
    const setFaceZoom = (on: boolean) => {
        setFaceZoomState(on);
        try {
            localStorage.setItem('clipsmith.faceZoom', on ? '1' : '0');
        } catch {
            /* not important */
        }
    };
    const boostTouched = useRef(false);
    const [longestMin, setLongestMin] = useState(0);
    const [gpu, setGpu] = useState<boolean | null>(null);
    const [f16, setF16] = useState(false);
    const [chatFile, setChatFile] = useState<File | null>(null);
    const [backupMsg, setBackupMsg] = useState('');
    const [backedUp, setBackedUp] = useState(lastBackup);

    // check once whether free captions can use the graphics card (much faster)
    useEffect(() => {
        const nav = navigator as Navigator & { gpu?: { requestAdapter: () => Promise<{ features: Set<string> } | null> } };
        (nav.gpu ? nav.gpu.requestAdapter().catch(() => null) : Promise.resolve(null)).then((a) => {
            const half = !!a?.features.has('shader-f16');
            setGpu(!!a);
            setF16(half);
            // "Accurate" is the default for the whole video; with a capable graphics card the clips
            // themselves are redone with "Best" (the user can switch that off)
            setAsrQuality('accurate');
            if (!polishTouched.current) setPolishBest(!!a && half);
        });
    }, []);

    const topClips = useMemo(
        () =>
            projects
                .filter((p) => p.status === 'ready')
                .flatMap((p) => p.clips.map((c) => ({ p, c })))
                .sort((a, b) => b.c.score - a.c.score)
                .slice(0, 8),
        [projects]
    );
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    // how long the picked videos are, to protect long streams from running out of memory
    useEffect(() => {
        let alive = true;
        setLongestMin(0);
        Promise.all(files.map((f) => videoMinutes(f))).then((m) => alive && setLongestMin(Math.max(0, ...m)));
        return () => { alive = false; };
    }, [files]);
    const longVideo = longestMin >= LONG_MINUTES;
    const lowMemory = ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 4;
    // a long stream with the heavy caption model is what makes Chrome run out of memory,
    // so Speed boost switches on by itself (unless you turned it off yourself)
    useEffect(() => {
        if (longVideo && !boostTouched.current && asr === 'local' && !captionsOnly && (asrQuality === 'accurate' || asrQuality === 'best')) setSpeedBoost(true);
    }, [longVideo, asr, captionsOnly, asrQuality]);

    useEffect(() => {
        if (!gameTouched.current) setGameScan(modes.includes('gaming') || modes.includes('rage'));
    }, [modes]);

    function pick(list?: FileList | File[] | null) {
        const all = Array.from(list ?? []);
        if (!all.length) return;
        const ok = all.filter((f) => f.type.startsWith('video/') || /\.(mp4|mov|mkv|webm|m4v)$/i.test(f.name));
        if (!ok.length) {
            setError('Please choose a video file (MP4, MOV, WebM or MKV).');
            return;
        }
        setError(ok.length < all.length ? `Skipped ${all.length - ok.length} file(s) that are not videos.` : '');
        setFiles(ok);
    }

    async function start() {
        if (!file) return;
        const len = LENGTHS.find((l) => l.id === length)!;
        const tpl = TEMPLATES.find((t) => t.id === template)!;
        setBusy(true);
        try {
            const preset = captionsOnly ? undefined : allPresets.find((p) => p.name === presetName);
            const skipped = await onCreate(
                files.map((f) => ({
                    file: f,
                    // a chat replay belongs to one stream, so it is only used for a single video
                    chatFile: files.length === 1 ? chatFile ?? undefined : undefined,
                    aspect,
                    template,
                    highlight: tpl.defaultHighlight,
                    keepShape: captionsOnly && keepShape,
                    preset,
                    options: { minSeconds: len.min, maxSeconds: len.max, maxClips, topic, mode: modes[0], modes, picker, asr, language, asrQuality, captionsOnly, speedBoost: speedBoost && asr === 'local' && !captionsOnly, faceZoom: faceZoom && !captionsOnly, gameScan: gameScan && !captionsOnly, eyeScan: eyeScan && !captionsOnly, polishBest: polishBest && asr === 'local' && !captionsOnly, vocab: vocab.trim() || undefined }
                }))
            );
            // a batch stays on this page: get ready for the next one (videos that didn't work stay named below)
            setBusy(false);
            if (skipped.length && files.length === 1) return setError(skipped[0].reason);
            setError(skipped.length ? `${skipped.length === files.length ? 'None of the videos could be used' : `The other videos are being worked on. Skipped ${skipped.length}`}: ${skipped.map((s) => `“${s.name}”. ${s.reason}`).join(' ')}` : '');
            setFiles([]);
        } catch (e) {
            setError((e as Error).message);
            setBusy(false);
        }
    }

    const [openPill, setOpenPill] = useState<Pill | null>(null);
    const togglePill = (k: Pill) => setOpenPill((cur) => (cur === k ? null : k));
    const choice = (on: boolean) => `rounded-xl border px-3 py-2 text-left transition duration-150 active:scale-[0.98] ${on ? 'border-accent bg-accent/10' : 'border-line2 bg-raised hover:border-white/25'}`;
    const short = (label: string) => label.replace(/^[^\p{L}\p{N}]+/u, '').trim();
    const tplName = TEMPLATES.find((t) => t.id === template)?.name ?? template;
    const langName = LANGUAGES.find((l) => l.id === language)?.label ?? language;
    const pills: { id: Pill; icon: React.ReactNode; label: string; value: string }[] = [
        ...(!captionsOnly
            ? ([
                  { id: 'template', icon: <LayoutTemplate size={14} />, label: 'Template', value: presetName || 'None' },
                  { id: 'find', icon: <Target size={14} />, label: 'Find', value: modes.map((m) => short(MODES.find((x) => x.id === m)!.label)).join(', ') },
                  { id: 'pick', icon: <Wand2 size={14} />, label: 'Picked by', value: picker === 'chat' ? 'Claude chat' : picker === 'laughs' ? 'Laugh detector' : 'Claude API' },
                  { id: 'length', icon: <Timer size={14} />, label: 'Length', value: LENGTHS.find((l) => l.id === length)!.label },
                  { id: 'count', icon: <Layers size={14} />, label: 'Clips', value: String(maxClips) }
              ] as const)
            : []),
        { id: 'shape', icon: <Smartphone size={14} />, label: 'Shape', value: captionsOnly && keepShape ? 'Same as video' : aspect },
        { id: 'captions', icon: <Captions size={14} />, label: 'Captions', value: tplName },
        { id: 'language', icon: <Languages size={14} />, label: 'Language', value: langName }
    ];
    const runningIds = Object.keys(running);

    return (
        <div className="flex flex-col gap-14">
            <section className="mx-auto flex w-full max-w-[880px] flex-col items-center pt-4 text-center sm:pt-10">
                <div className="flex w-fit gap-1 rounded-full border border-line bg-surface p-1" role="tablist" aria-label="What to make">
                    {[
                        { id: 'clips', label: '✂ Find clips' },
                        { id: 'captions', label: '💬 Captions only' }
                    ].map((j) => (
                        <button key={j.id} role="tab" aria-selected={job === j.id} onClick={() => { setJob(j.id as 'clips' | 'captions'); setOpenPill(null); }} className={`rounded-full px-4 py-1.5 text-sm font-bold transition duration-200 ${job === j.id ? 'bg-accent text-ink' : 'text-muted hover:text-white'}`}>
                            {j.label}
                        </button>
                    ))}
                </div>
                <h1 className="mt-7 !text-4xl sm:!text-[52px] sm:leading-[1.05]">{captionsOnly ? 'Add captions to your whole video' : 'Turn one long video into viral clips'}</h1>
                <p className="mt-3 max-w-[640px] text-base text-muted sm:text-[17px]">{captionsOnly ? 'No cutting: you get the same video back with animated captions burned in, plus a captions file (.srt) and the transcript (.txt).' : 'Ocean Flow watches the whole stream, finds the best moments, reframes them and adds animated captions.'}</p>

                <div
                    className={`mt-8 flex w-full flex-col gap-2 rounded-[18px] border bg-surface p-2.5 transition duration-200 sm:flex-row sm:items-center ${file ? 'border-accent/50 shadow-[0_30px_80px_-40px_rgba(34,184,255,0.35)]' : 'border-line2 shadow-[0_30px_80px_-40px_rgba(34,184,255,0.18)]'}`}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                        e.preventDefault();
                        pick(droppedFiles(e.dataTransfer));
                    }}
                    data-upload-bar
                >
                    <label onClick={(e) => pickVideos(e, true, pick)} className="flex min-h-14 min-w-0 grow cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-left transition hover:bg-white/[0.03]">
                        <input type="file" accept="video/*,.mkv" multiple className="sr-only" onChange={(e) => pick(e.target.files)} />
                        <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${file ? 'bg-accent text-ink' : 'bg-raised text-accent'}`}>{file ? <Film size={19} /> : <UploadCloud size={20} />}</span>
                        {files.length > 1 ? (
                            <span className="min-w-0">
                                <span className="block font-bold">{files.length} videos</span>
                                <span className="block truncate text-sm text-muted">{files.map((f) => f.name).join(', ')} · processed one after another · click to change</span>
                            </span>
                        ) : file ? (
                            <span className="min-w-0">
                                <span className="block truncate font-bold">{file.name}</span>
                                <span className="block text-sm text-muted">{(file.size / 1048576).toFixed(0)} MB{longestMin ? ` · ${Math.round(longestMin)} min` : ''} · click to change</span>
                            </span>
                        ) : (
                            <span className="min-w-0 text-[15px] text-muted">
                                <b className="font-bold text-white">Drop a video here</b> or click to choose one. Pick several to batch them.
                            </span>
                        )}
                    </label>
                    <button className="btn-accent h-12 shrink-0 !rounded-xl !px-6 text-[15px]" disabled={!file || busy} onClick={start}>
                        <Sparkles size={17} />
                        {busy ? 'Starting…' : files.length > 1 ? (captionsOnly ? `Add captions to ${files.length} videos` : `Get clips from ${files.length} videos`) : captionsOnly ? 'Add captions' : 'Get clips in 1 click'}
                    </button>
                </div>

                <div className="mt-4 flex flex-wrap justify-center gap-2" data-pills>
                    {pills.map((pl) => (
                        <button key={pl.id} onClick={() => togglePill(pl.id)} aria-expanded={openPill === pl.id} data-pill={pl.id} className={`inline-flex h-9 max-w-full items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-semibold transition duration-150 ${openPill === pl.id ? 'border-white/40 bg-raised text-white' : 'border-line bg-surface text-muted hover:border-line2 hover:text-white'}`}>
                            {pl.icon}
                            <span>{pl.label}</span>
                            <b className="truncate font-bold text-white">{pl.value}</b>
                            <ChevronDown size={14} className={`transition duration-200 ${openPill === pl.id ? 'rotate-180' : ''}`} />
                        </button>
                    ))}
                    <button onClick={() => togglePill('more')} aria-expanded={openPill === 'more'} data-pill="more" className={`inline-flex h-9 items-center gap-1.5 rounded-full border border-dashed px-3.5 text-[13px] font-semibold transition duration-150 ${openPill === 'more' ? 'border-white/40 bg-raised text-white' : 'border-line2 text-muted hover:text-white'}`}>
                        <SlidersHorizontal size={14} />
                        More settings
                    </button>
                </div>

                {openPill && (
                    <div key={openPill} className="panel rise-in mt-4 w-full p-5 text-left sm:p-6" data-pill-panel={openPill}>
                        {openPill === 'template' && (
                            <Option label="Template (applied to every clip)">
                                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                                    {[{ name: '', builtIn: true } as Preset & { name: string }, ...allPresets].map((p) => (
                                        <button key={p.name || 'none'} onClick={() => setPresetName(p.name)} className={choice(presetName === p.name)}>
                                            <span className="block truncate text-sm font-bold">{p.name || 'None'}</span>
                                            <span className="block truncate text-xs text-muted">{p.name ? (p.builtIn ? templateHint(p) : 'Your saved preset') : 'Set up each clip yourself'}</span>
                                        </button>
                                    ))}
                                </div>
                            </Option>
                        )}
                        {openPill === 'pick' && (
                            <Option label="How to pick clips">
                                <div className="grid gap-2 sm:grid-cols-3">
                                    {PICKERS.map((m) => (
                                        <button key={m.id} onClick={() => setPicker(m.id)} className={choice(picker === m.id)}>
                                            <span className="block text-sm font-bold">{m.label}</span>
                                            <span className="block text-xs text-muted">{m.hint}</span>
                                        </button>
                                    ))}
                                </div>
                            </Option>
                        )}
                        {openPill === 'find' && (
                            <Option label="What are you looking for? (pick one or more)">
                                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-modes>
                                    {MODES.map((m) => (
                                        <button key={m.id} aria-pressed={modes.includes(m.id)} onClick={() => toggleMode(m.id)} className={`relative ${choice(modes.includes(m.id))}`}>
                                            {modes.includes(m.id) && <span className="absolute top-1.5 right-2 text-xs text-accent">✓</span>}
                                            <span className="block text-sm font-bold">{m.label}</span>
                                            <span className="block text-xs text-muted">{m.hint}</span>
                                        </button>
                                    ))}
                                </div>
                                {modes.length > 1 && (
                                    <span className="text-xs text-muted">
                                        Each kind gets its own best clips: about {Math.max(1, Math.floor(maxClips / modes.length))} each out of {maxClips}.{maxClips < modes.length ? ' Raise the number of clips to get one of each.' : ''}
                                    </span>
                                )}
                            </Option>
                        )}
                        {openPill === 'length' && (
                            <Option label="Clip length">
                                <Segmented value={length} onChange={setLength} items={LENGTHS.map((l) => ({ id: l.id, label: l.label }))} />
                            </Option>
                        )}
                        {openPill === 'count' && (
                            <Option label={`Number of clips: ${maxClips}`}>
                                <input type="range" min={1} max={25} value={maxClips} onChange={(e) => setMaxClips(+e.target.value)} className="w-full accent-[var(--color-accent)]" aria-label="Number of clips" />
                            </Option>
                        )}
                        {openPill === 'shape' && (
                            <Option label="Aspect ratio">
                                <div className={`grid gap-2 ${captionsOnly ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
                                    {captionsOnly && (
                                        <button onClick={() => setKeepShape(true)} className={choice(keepShape)}>
                                            <span className="block font-bold">Same</span>
                                            <span className="block text-xs text-muted">As the video</span>
                                        </button>
                                    )}
                                    {ASPECTS.map((a) => (
                                        <button key={a.id} onClick={() => { setAspect(a.id); setKeepShape(false); }} className={choice(aspect === a.id && !(captionsOnly && keepShape))}>
                                            <span className="block font-bold">{a.label}</span>
                                            <span className="block text-xs text-muted">{a.hint}</span>
                                        </button>
                                    ))}
                                </div>
                            </Option>
                        )}
                        {openPill === 'captions' && (
                            <Option label="Caption style">
                                <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                                    {TEMPLATES.filter((t) => t.id !== 'none').map((t) => (
                                        <TemplateSwatch key={t.id} template={t} highlight={t.defaultHighlight} selected={template === t.id} onClick={() => setTemplate(t.id)} />
                                    ))}
                                </div>
                            </Option>
                        )}
                        {openPill === 'language' && (
                            <Option label="Language spoken in the video">
                                <select className="input" value={language} onChange={(e) => setLanguage(e.target.value)}>
                                    {LANGUAGES.map((l) => (
                                        <option key={l.id} value={l.id}>
                                            {l.label}
                                        </option>
                                    ))}
                                </select>
                            </Option>
                        )}
                        {openPill === 'more' && (
                            <div className="grid gap-6 lg:grid-cols-2">
                                {!captionsOnly && (
                                    <div className="flex flex-col gap-5">
                                        <Option label="Stream chat replay (optional)">
                                            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-line2 bg-raised px-3 py-2.5 text-sm transition hover:border-white/25">
                                                <span className="min-w-0 truncate">{chatFile ? `💬 ${chatFile.name}` : 'Add the chat file to find moments where chat exploded'}</span>
                                                <span className="text-xs font-bold text-accent">{chatFile ? 'Change' : 'Choose'}</span>
                                                <input type="file" accept=".json,.txt,.log,application/json,text/plain" className="sr-only" onChange={(e) => setChatFile(e.target.files?.[0] ?? null)} />
                                            </label>
                                            <span className="text-xs text-muted">Twitch chat JSON (TwitchDownloader), YouTube live chat JSON (yt-dlp) or a text log with timestamps.</span>
                                        </Option>
                                        <Option label="Effects (optional)">
                                            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line2 bg-raised px-3 py-2.5 text-sm transition hover:border-white/25">
                                                <input type="checkbox" className="mt-1 accent-[var(--color-accent)]" checked={faceZoom} onChange={(e) => setFaceZoom(e.target.checked)} data-face-zoom />
                                                <span>
                                                    <b>😶 Face zoom on awkward silences</b>
                                                    <span className="block text-xs text-muted">When nobody talks for a moment, it slowly zooms in on the face, aimed at the eyes and mouth (works on faces that are only eyes and a mouth too). You can switch it off per clip in the editor.</span>
                                                </span>
                                            </label>
                                            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line2 bg-raised px-3 py-2.5 text-sm transition hover:border-white/25">
                                                <input type="checkbox" className="mt-1 accent-[var(--color-accent)]" checked={eyeScan} onChange={(e) => setEyeScan(e.target.checked)} data-eye-scan />
                                                <span>
                                                    <b>👁 Look for eye-catching moments in the picture</b>
                                                    <span className="block text-xs text-muted">Watches the video too, not just the sound: explosions, sudden action, and you jumping up on camera. Adds about 1–5 minutes per hour of video.</span>
                                                </span>
                                            </label>
                                            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line2 bg-raised px-3 py-2.5 text-sm transition hover:border-white/25">
                                                <input type="checkbox" className="mt-1 accent-[var(--color-accent)]" checked={gameScan} onChange={(e) => { gameTouched.current = true; setGameScan(e.target.checked); }} data-game-scan />
                                                <span>
                                                    <b>💀 Spot WASTED / BUSTED screens (GTA)</b>
                                                    <span className="block text-xs text-muted">Looks through the picture for death and arrest screens and makes clips of them too, even when nobody laughs. Takes no extra time when the option above is on.</span>
                                                </span>
                                            </label>
                                        </Option>
                                        <Option label="Game or topic (optional, also added as a hashtag)">
                                            <input className="input" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="e.g. GTA 6" />
                                        </Option>
                                    </div>
                                )}
                                <div className="flex flex-col gap-4">
                                    <details className="text-sm">
                                        <summary className="cursor-pointer font-semibold text-muted">Caption settings</summary>
                                        <div className="mt-3 flex flex-col gap-3">
                                            <Segmented
                                                value={asr}
                                                onChange={(v) => setAsr(v as AsrEngine)}
                                                items={[{ id: 'local', label: 'Free (on your PC)' }, { id: 'openai', label: 'OpenAI (paid, faster)' }]}
                                            />
                                            {asr === 'local' && (
                                                <Segmented
                                                    value={asrQuality}
                                                    onChange={(v) => setAsrQuality(v as AsrQuality)}
                                                    items={[
                                                        { id: 'fastest', label: 'Fastest' },
                                                        { id: 'fast', label: 'Balanced' },
                                                        { id: 'accurate', label: 'Accurate (recommended)' },
                                                        { id: 'best', label: gpu && f16 ? 'Best (most accurate)' : 'Best (most accurate, slow here)' }
                                                    ]}
                                                />
                                            )}
                                            {asr === 'local' && !captionsOnly && (
                                                <label className="flex items-start gap-2 rounded-xl border border-line bg-raised px-3 py-2 text-xs">
                                                    <input type="checkbox" className="mt-0.5 accent-[var(--color-accent)]" checked={speedBoost} onChange={(e) => { boostTouched.current = true; setSpeedBoost(e.target.checked); }} />
                                                    <span>
                                                        <b className="text-white">⚡ Speed boost for long videos (optional)</b>
                                                        <span className="block text-muted">Quick captions to find the moments, then Accurate captions only for your clips. Much faster on long streams; the clips get the same caption quality.</span>
                                                    </span>
                                                </label>
                                            )}
                                            {asr === 'local' && !captionsOnly && asrQuality !== 'best' && (
                                                <label className="flex items-start gap-2 rounded-xl border border-line bg-raised px-3 py-2 text-xs">
                                                    <input type="checkbox" className="mt-0.5 accent-[var(--color-accent)]" checked={polishBest} onChange={(e) => { polishTouched.current = true; setPolishBest(e.target.checked); }} data-polish-best />
                                                    <span>
                                                        <b className="text-white">🎯 Best captions for the clips (most accurate)</b>
                                                        <span className="block text-muted">After the clips are found, their captions are made again with the Best model: about a third fewer mistakes in loud game audio. The model is a ~1 GB download the first time. {gpu && f16 ? 'Quick on your graphics card.' : 'On this computer it runs on the processor, so it adds roughly 3 minutes per minute of clips.'}</span>
                                                    </span>
                                                </label>
                                            )}
                                            {gpu === true && <p className="rounded-xl bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">✓ Your computer can use its graphics card, so captions will be fast. “Accurate” is selected (about 250 MB, downloaded once).{f16 ? ' “Best” makes about 40% fewer mistakes; ~1 GB download, once.' : ''}</p>}
                                            {gpu === false && <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-100">Your browser can’t use the graphics card here, so free captions run on the processor. “Accurate” is selected because it gives the best words and timing; it takes about as long as the video. Balanced or Fastest are quicker but less precise. Up-to-date Chrome or Edge can help.</p>}
                                            <p className="text-xs text-muted">Free captions run on your computer. The first time, the speech model downloads once (about 40 MB for Fastest, 250 MB for Accurate, ~1 GB for Best). “Best” makes about 40% fewer mistakes than Accurate{gpu && f16 ? '' : ' but takes about 3 times as long on this computer; tip: keep Accurate here and use “Redo captions → Best quality, just the clips” on the project page'}.</p>
                                            <label className="flex flex-col gap-1 text-xs">
                                                <span className="font-semibold text-white">Names and words in this video (optional)</span>
                                                <textarea className="input h-16 text-sm" value={vocab} onChange={(e) => setVocab(e.target.value)} placeholder="e.g. Burnt Peanut, Lambo, Los Santos, Kai Cenat" data-vocab />
                                                <span className="text-muted">The speech model can’t know names and game words. Captions that sound like one of these get its right spelling. Remembered for next time.</span>
                                            </label>
                                        </div>
                                    </details>
                                    <details className="text-sm">
                                        <summary className="cursor-pointer font-semibold text-muted">Access code</summary>
                                        <input className="input mt-2" type="password" value={accessCode} onChange={(e) => setAccessCode(e.target.value)} placeholder="Only if your site uses one" />
                                    </details>
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {error && <p className="mt-4 w-full rounded-xl bg-red-500/15 px-3 py-2 text-left text-sm text-red-200">{error}</p>}
                {longVideo && asr === 'local' && (
                    <div className="mt-4 w-full rounded-xl border border-amber-400/20 bg-amber-500/10 px-4 py-3 text-left text-xs text-amber-100" data-long-warning>
                        <b className="text-amber-50">Long video ({Math.round(longestMin)} min).</b>{' '}
                        {!captionsOnly && speedBoost
                            ? '⚡ Speed boost is on, so it uses much less memory and is faster. Your clips still get Accurate captions.'
                            : !captionsOnly && (asrQuality === 'accurate' || asrQuality === 'best')
                              ? 'Accurate captions on a long stream need a lot of memory and Chrome may close the tab.'
                              : 'This takes a while.'}{' '}
                        Close other tabs and games while it works. If the tab closes, open the project, pick the same video and click Continue: it carries on where it stopped.
                        {(lowMemory || longestMin >= 90) && ' For streams over 1.5 hours, splitting the recording into parts is safest.'}
                        {!captionsOnly && !speedBoost && (asrQuality === 'accurate' || asrQuality === 'best') && (
                            <button className="mt-2 block rounded-lg bg-amber-400/20 px-2 py-1 font-semibold text-amber-50 hover:bg-amber-400/30" onClick={() => { boostTouched.current = true; setSpeedBoost(true); }}>
                                ⚡ Turn on Speed boost
                            </button>
                        )}
                    </div>
                )}
                <p className="mt-5 text-xs text-muted">Only clip videos you own or have permission to use. Your video stays on your computer; only the audio is sent for transcription when you pick a paid service.</p>
            </section>

            {topClips.length > 1 && projects.filter((p) => p.status === 'ready').length > 1 && (
                <section>
                    <div className="mb-4 flex items-baseline justify-between gap-3">
                        <h2 className="text-lg font-extrabold">Best clips across all your videos</h2>
                        <span className="text-sm text-muted">Post these first</span>
                    </div>
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-8">
                        {topClips.map(({ p, c }) => (
                            <button key={`${p.id}-${c.id}`} onClick={() => onOpenClip(p.id, c.id)} className="group text-left">
                                <div className="relative aspect-[9/16] overflow-hidden rounded-xl border border-line bg-black/40 transition duration-200 group-hover:border-white/30">
                                    {c.thumb && <img src={c.thumb} alt="" className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]" />}
                                    <span className="absolute top-2 left-2 rounded-md bg-accent px-1.5 text-xs font-extrabold text-ink">{c.score}</span>
                                </div>
                                <p className="mt-2 line-clamp-2 text-[13px] font-bold">{c.title}</p>
                                <p className="truncate text-xs text-muted">{p.name}</p>
                            </button>
                        ))}
                    </div>
                </section>
            )}

            <section>
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-lg font-extrabold">Your projects{projects.length ? <span className="ml-2 text-sm font-semibold text-muted">{projects.length}</span> : null}</h2>
                    <div className="flex flex-wrap gap-2">
                        <button
                            className="btn-ghost !py-1.5"
                            disabled={!projects.length}
                            onClick={() => {
                                onBackup();
                                setBackedUp(Date.now());
                                setBackupMsg(`Saved a backup of ${projects.length} project${projects.length > 1 ? 's' : ''}, your brand kit, planner and settings (music files are not included). Keep the file somewhere safe, like a USB stick or Google Drive.`);
                            }}
                        >
                            <Download size={14} /> Back up everything
                        </button>
                        <label className="btn-ghost cursor-pointer !py-1.5">
                            <Upload size={14} /> Restore backup
                            <input
                                type="file"
                                accept=".json,application/json"
                                className="sr-only"
                                onChange={async (e) => {
                                    const f = e.target.files?.[0];
                                    if (!f) return;
                                    try {
                                        const { added, kept } = onRestore(readBackup(await f.text()));
                                        setBackupMsg(`Added ${added} project${added === 1 ? '' : 's'}.${kept ? ` ${kept} you already have ${kept === 1 ? 'was' : 'were'} left as ${kept === 1 ? 'it is' : 'they are'}.` : ''}${added ? ' Select each video again when you open it.' : ''}`);
                                    } catch {
                                        setBackupMsg('That file is not an Ocean Flow backup.');
                                    }
                                }}
                            />
                        </label>
                    </div>
                </div>
                {projects.length > 0 && !backupMsg && (!backedUp || Date.now() - backedUp > 14 * 864e5) && (
                    <p className="mb-3 text-sm text-muted" data-backup-reminder>
                        {backedUp ? `Last backup: ${Math.floor((Date.now() - backedUp) / 864e5)} days ago.` : 'You have no backup yet.'} Projects are only on this PC, so a PC reset would delete them.
                    </p>
                )}
                {backupMsg && <p className="mb-3 text-sm text-accent">{backupMsg}</p>}
                {projects.length === 0 ? (
                    <div className="grid place-items-center rounded-2xl border border-dashed border-line2 px-6 py-12 text-center">
                        <p className="font-bold">No projects yet</p>
                        <p className="mt-1 text-sm text-muted">Drop a stream in the bar above. Each video becomes a project you can come back to and keep editing.</p>
                    </div>
                ) : (
                    <div className="grid grid-cols-2 gap-x-5 gap-y-6 sm:grid-cols-3 lg:grid-cols-4">
                        {projects.map((p) => {
                            const run = running[p.id];
                            return (
                                <button key={p.id} onClick={() => onOpen(p.id)} className="group text-left" data-project-card>
                                    <div className="relative aspect-video overflow-hidden rounded-xl border border-line bg-surface transition duration-200 group-hover:border-white/30">
                                        {p.thumb ? <img src={p.thumb} alt="" className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]" /> : <span className="grid h-full place-items-center text-muted"><Film size={22} /></span>}
                                        <span className={`absolute bottom-2 left-2 rounded-md px-2 py-0.5 text-xs font-bold ${run ? 'bg-accent text-ink' : p.status === 'ready' ? 'bg-black/75 text-white' : 'bg-amber-400 text-ink'}`}>{statusText(p, run)}</span>
                                        {run && (
                                            <span className="absolute inset-x-0 bottom-0 h-[3px] bg-white/15">
                                                <span className="block h-full bg-accent transition-[width] duration-500" style={{ width: `${Math.round(run.ratio * 100)}%` }} />
                                            </span>
                                        )}
                                    </div>
                                    <p className="mt-2.5 truncate text-sm font-bold">{p.name}</p>
                                    <p className="text-xs text-muted">
                                        {p.duration ? `${fmtLen(p.duration)} · ` : ''}
                                        {new Date(p.createdAt).toLocaleDateString()}
                                    </p>
                                </button>
                            );
                        })}
                    </div>
                )}
                {runningIds.length > 0 && <span className="sr-only">{runningIds.length} working</span>}
            </section>
        </div>
    );
}

type Pill = 'template' | 'find' | 'pick' | 'length' | 'count' | 'shape' | 'captions' | 'language' | 'more';

function fmtLen(sec: number) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

function Option({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="flex flex-col gap-2">
            <span className="text-sm font-bold text-white">{label}</span>
            {children}
        </div>
    );
}

export function Segmented({ value, onChange, items }: { value: string; onChange: (v: string) => void; items: { id: string; label: string }[] }) {
    return (
        <div className="flex flex-wrap gap-1 rounded-xl border border-line bg-surface p-1">
            {items.map((i) => (
                <button key={i.id} onClick={() => onChange(i.id)} aria-pressed={value === i.id} className={`grow rounded-lg px-3 py-1.5 text-sm font-semibold transition duration-150 ${value === i.id ? 'bg-accent text-ink shadow-sm' : 'text-muted hover:bg-white/[0.04] hover:text-white'}`}>
                    {i.label}
                </button>
            ))}
        </div>
    );
}

function statusText(p: Project, run?: { label: string; ratio: number }) {
    if (p.status === 'ready') return `${p.clips.length} clips`;
    if (p.status === 'error') return 'Needs attention';
    if (p.status === 'awaiting-paste') return 'Your turn: paste Claude’s answer';
    if (run?.label.startsWith('Waiting in line')) return 'In line, waiting';
    if (run) return `Working… ${Math.round(run.ratio * 100)}%`;
    return 'Stopped – open to continue';
}

function templateHint(p: Preset): string {
    const bits: string[] = [];
    if (p.style.layout === 'split') bits.push('facecam on top');
    if (p.style.layout === 'pip') bits.push('facecam bubble');
    if (p.style.layout === 'react') bits.push('big facecam');
    if (p.style.layout === 'card') bits.push('facecam + whole game');
    if (p.fx.transition && p.fx.transition.kind !== 'none') bits.push(`${p.fx.transition.kind} cuts`);
    if (p.fx.replay) bits.push('replay');
    if (p.fx.silences) bits.push('no pauses');
    if (p.fx.sfx) bits.push('sounds');
    return bits.join(' · ') || 'Title + zooms';
}
