import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Captions as CaptionsIcon, ChevronLeft, ChevronRight, Download, Flame, Image as ImageIcon, LayoutPanelTop, Layers, Play, Send, Sparkles } from 'lucide-react';
import { projectEvents } from '../lib/audio';
import { bleepSpans } from '../lib/censor';
import { buildSrt, displayWords, groupWords, moveCaption, type DWord } from '../lib/captions';
import { drawScene, drawVideoLayer, roundRect, sourcePointAt, stickerBox, wrap } from '../lib/draw';
import { allSfx, autoReplay, autoSfx, autoShakes, autoTeaser, cutTimes, PIP_DEFAULT, replayLength, replayMidpoint, teaserAt, teaserLength } from '../lib/fx';
import { LOOKS, lookRecipe } from '../lib/looks';
import { playSfx, SFX_KINDS } from '../lib/sfx';
import { closeVideo, detectFacecam, openVideo } from '../lib/faces';
import { analyseAction } from '../lib/action';
import { makeFaceZooms, withFaceZooms } from '../lib/facezoom';
import { outputSize } from '../lib/geometry';
import { DEFAULT_SPEAKER_COLORS, getTemplate, perLine, TEMPLATES, TITLE_FONT } from '../lib/templates';
import { CutPlayer, nextJump } from '../lib/cutPlayer';
import { pinned } from '../lib/follow';
import { useFollow, withFound } from '../lib/useFollow';
import { ensureSegs, keptSegments, outputDuration, removeRanges, segmentsOf, silenceCuts, skipCut, splitIntoParts, toOutputClamped, toSource, withSegs, trimTo } from '../lib/timeline';
import { titleIdeas } from '../lib/titles';
import { fixPrompts, parseFixes, replacePhrase } from '../lib/fixwords';
import type { Aspect, Brand, CaptionPosition, Clip, Layout, Look, LookKind, Project, SfxKind, StyleSettings, Word } from '../lib/types';
import { isMoment, MOMENT_HELP } from '../lib/types';
import { renderClip } from '../lib/video';
import { enqueueExport, useExportJobs } from '../lib/exportQueue';
import { exportChecks } from '../lib/exportChecks';
import { saveStylePrefs } from '../lib/stylePrefs';
import { chatStates } from '../lib/chatOverlay';
import { readObjects, readTexts, readTime } from '../lib/answers';
import { applyVocab, parseVocab } from '../lib/vocab';
import { DEFAULT_EXPORT, loadExportPrefs, saveExportPrefs, type ExportPrefs } from '../lib/exportPrefs';
import { applyFx, currentFx, loadPresets, lookOf, savePresets, type Preset } from '../lib/presets';
import { Segmented } from './Home';
import { safeName, saveBlob } from './ProjectView';
import type { LoadedVideo } from './Studio';
import { composition, hasCamSize, hasFacecam, hasPosition } from '../lib/layouts';
import Timeline, { LAYOUTS, timecode, type Selection, type TimelineApi } from './Timeline';
import { Bar, MissingVideo, TemplateSwatch } from './ui';
import type { Reopened } from '../lib/videoLinks';

type Props = {
    project: Project;
    clipId: string;
    video?: LoadedVideo;
    brand: Brand;
    onChange: (p: Project) => void;
    /** change part of the newest project (for work that takes a while); nothing happens when it was deleted */
    onPatch: (change: (p: Project) => Project) => Project | undefined;
    onBack: () => void;
    onSelectClip: (id: string) => void;
    onAttach: (f: File) => void;
    /** whether this PC still knows where the video is */
    link?: Reopened['state'];
    onReconnect: () => void;
    attachError?: string;
};

type Tab = 'captions' | 'layout' | 'effects' | 'post' | 'thumbnail' | 'export';
const TABS: { id: Tab; label: string; icon: typeof Play }[] = [
    { id: 'captions', label: 'Captions', icon: CaptionsIcon },
    { id: 'layout', label: 'Layout', icon: LayoutPanelTop },
    { id: 'effects', label: 'Effects', icon: Sparkles },
    { id: 'post', label: 'Post', icon: Send },
    { id: 'thumbnail', label: 'Thumbnail', icon: ImageIcon },
    { id: 'export', label: 'Export', icon: Download }
];

/** one step for Undo: the clip as it was and, when the step changed caption words, the words before and after it */
type Step = { clip: Clip; words?: { before: Word[]; after: Word[] } };

export default function Editor({ project, clipId, video, brand, onChange, onPatch, onBack, onSelectClip, onAttach, link, onReconnect, attachError }: Props) {
    const ordered = useMemo(() => [...project.clips].sort((a, b) => b.score - a.score), [project.clips]);
    const clip = project.clips.find((c) => c.id === clipId) ?? ordered[0];
    const idx = ordered.findIndex((c) => c.id === clip?.id);
    const style = project.style;
    const words = project.transcript?.words ?? [];

    const [tab, setTab] = useState<Tab>('captions');
    const [time, setTime] = useState(clip?.start ?? 0);
    const [playing, setPlaying] = useState(false);
    const [selection, setSelection] = useState<Selection>(null);
    const [exportPrefs, setExportPrefsState] = useState<ExportPrefs>(DEFAULT_EXPORT);
    useEffect(() => setExportPrefsState(loadExportPrefs()), []);
    const setExportPrefs = (p: ExportPrefs) => {
        setExportPrefsState(p);
        saveExportPrefs(p);
    };
    const quality = exportPrefs.quality;
    // face zoom on awkward silences: busy while looking for the eyes; "pick" = next click on the preview aims it
    const [faceBusy, setFaceBusy] = useState(false);
    const [faceMsg, setFaceMsg] = useState('');
    /** the next click on the preview picks the eyes: for face zooms, or for the follow layout */
    const [pickAim, setPickAim] = useState<false | 'zoom' | 'follow'>(false);
    // exports go through the shared queue, so they keep going while you edit other clips
    const allJobs = useExportJobs();
    const myJob = [...allJobs].reverse().find((j) => j.projectId === project.id && j.clipId === clip?.id);
    const myActive = myJob && (myJob.status === 'waiting' || myJob.status === 'rendering') ? myJob : undefined;
    const rendering = myActive?.status === 'rendering' ? myActive.progress : null;
    const ahead = myActive?.status === 'waiting' ? allJobs.filter((j) => j.status === 'rendering' || (j.status === 'waiting' && allJobs.indexOf(j) < allJobs.indexOf(myActive))).length : 0;
    const renderError = myJob?.status === 'error' ? myJob.error ?? 'Export failed' : '';
    const [busy, setBusy] = useState('');
    const [copied, setCopied] = useState(false);
    const [thumbs, setThumbs] = useState<{ t: number; url: string }[]>([]);
    const thumbCache = useRef({ url: '', map: new Map<number, string>() });
    const history = useRef<Step[]>([]);
    const [historyLen, setHistoryLen] = useState(0);

    // two players of the same video, so cuts are seamless; videoRef is the one that plays
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const playerA = useRef<HTMLVideoElement>(null);
    const playerB = useRef<HTMLVideoElement>(null);
    const players = useRef(new CutPlayer());
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const logoRef = useRef<HTMLImageElement | null>(null);
    const freezeRef = useRef<number | null>(null); // performance.now() when the freeze ending started
    const replayRef = useRef(false); // true while the preview plays the instant replay
    const teaserRef = useRef(false); // true while the preview plays the hook-first opening
    const midDoneRef = useRef(false); // the "right after the moment" replay already played this time through
    const flashRef = useRef(0); // performance.now() of the rewind flash after the opening
    const lastTimeRef = useRef(0);
    const lastStateRef = useRef(0);
    const selectedStickerRef = useRef<number | null>(null);
    const stickerDrag = useRef<null | { i: number; dx: number; dy: number }>(null);
    const future = useRef<Step[]>([]);
    const [futureLen, setFutureLen] = useState(0);
    /** what is being typed or slid right now, and when it last changed */
    const typing = useRef({ key: '', at: 0 });
    /** the mouse is down: one press is one step for Undo, however long it takes */
    const pressed = useRef(false);
    useEffect(() => {
        const up = () => (pressed.current = false);
        const events = ['pointerup', 'pointercancel', 'keydown'] as const;
        events.forEach((n) => window.addEventListener(n, up, true));
        return () => events.forEach((n) => window.removeEventListener(n, up, true));
    }, []);
    const capDrag = useRef<null | { words: Word[]; groups: DWord[][]; moved: boolean }>(null);
    const timelineRef = useRef<TimelineApi>(null);
    // the newest project, so several changes in a row each build on the one before
    // (otherwise the second change is made from an old copy and silently undoes the first)
    const latest = useRef(project);
    latest.current = project;
    /**
     * For work that takes a while (searching the video): changes only its own part of the newest project, also when
     * this page was left or the clips were edited meanwhile. Returns nothing when the project was deleted.
     */
    const background = (change: (p: Project) => Project): Project | undefined => {
        const next = onPatch(change);
        if (next) latest.current = next;
        return next;
    };
    const clipNow = useRef('');
    clipNow.current = clip?.id ?? '';
    // the timeline only re-renders when the clip or selection changes: its callbacks never change identity
    const fns = useRef<Record<string, (...a: any[]) => any>>({});
    const tl = useMemo(() => {
        const call = (k: string) => (...a: any[]) => fns.current[k]?.(...a);
        return { seekOut: call('seekOut'), togglePlay: call('togglePlay'), play: call('play'), pause: call('pause'), beginEdit: call('beginEdit'), update: call('update'), undo: call('undo'), redo: call('redo'), select: call('select'), moveCaption: call('moveCaption'), outTime: call('outTime') };
    }, []);

    useEffect(() => {
        if (!brand.logo) {
            logoRef.current = null;
            return;
        }
        const img = new Image();
        img.src = brand.logo;
        logoRef.current = img;
    }, [brand.logo]);

    const groups = useMemo(
        () => (clip ? groupWords(displayWords(words, clip, style, project.speakers, false), perLine(style)) : []),
        [words, clip?.start, clip?.end, clip?.cuts, clip?.segs, clip?.keywords, style, project.speakers]
    );
    const events = useMemo(() => projectEvents(project), [project.transcript, project.chat, project.visual, project.gameScreens]);
    const bleeps = useMemo(() => (style.censor === 'bleep' && clip ? bleepSpans(words.filter((w) => w.end > clip.start && w.start < clip.end)) : []), [style.censor, words, clip?.start, clip?.end]);
    const preview = outputSize(style.aspect, 540);

    // ---------- preview loop: skip cuts, loop, hold the freeze ending ----------
    const musicUrl = useMemo(() => (project.music ? URL.createObjectURL(project.music.blob) : ''), [project.music?.blob]);
    useEffect(() => () => { if (musicUrl) URL.revokeObjectURL(musicUrl); }, [musicUrl]);
    const musicRef = useRef<HTMLAudioElement>(null);
    // stream chat on screen: the box's states for this clip (only worked out when it is switched on)
    const chat = useMemo(() => (clip && style.chatOverlay?.on ? chatStates(clip, project.chat?.messages) : []), [clip, style.chatOverlay?.on, project.chat?.messages]);
    const sceneRef = useRef({ clip, style, brand, groups, music: project.music, words, bleeps, chat });
    sceneRef.current = { clip, style, brand, groups, music: project.music, words, bleeps, chat };
    const beepRef = useRef<{ ctx: AudioContext; osc: OscillatorNode; gain: GainNode } | null>(null);
    useEffect(() => {
        let raf = 0;
        const loop = () => {
            players.current.attach(playerA.current, playerB.current);
            let v = (videoRef.current = players.current.active);
            const c = canvasRef.current;
            const s = sceneRef.current;
            if (v && c && s.clip) {
                /** carry on playing somewhere else in the video, without a gap */
                const jump = (to: number, rate = 1) => {
                    v = videoRef.current = players.current.jump(to, rate);
                };
                let freezing: number | null = null;
                const startFreezeOrLoop = () => {
                    if (s.clip.freeze && s.clip.freeze.seconds > 0) {
                        v!.pause();
                        freezeRef.current = performance.now();
                        freezing = 0;
                    } else jump(s.clip.start);
                };
                if (freezeRef.current !== null) {
                    const fz = s.clip.freeze?.seconds ?? 0;
                    const prog = (performance.now() - freezeRef.current) / 1000 / Math.max(0.1, fz);
                    if (prog >= 1) {
                        freezeRef.current = null;
                        v.currentTime = s.clip.start;
                        v.play().catch(() => {});
                    } else freezing = prog;
                } else if (teaserRef.current) {
                    // hook-first opening: the peak, then a flash and the clip from the start
                    const tz = s.clip.teaser;
                    if (!tz || v.currentTime >= tz.end || v.currentTime < tz.start - 0.5) {
                        teaserRef.current = false;
                        if (tz && !v.paused) {
                            jump(s.clip.start);
                            flashRef.current = performance.now();
                            playSfx('whoosh', s.style.sfxVolume ?? 0.8).catch(() => {});
                        }
                    }
                } else if (replayRef.current) {
                    // instant replay: slowed down, then the freeze ending or back to the start
                    const r = s.clip.replay;
                    if (!r || v.currentTime >= r.end || v.paused) {
                        replayRef.current = false;
                        v.playbackRate = 1;
                        // right after the moment: the clip carries on from where the moment ended
                        if (r && r.at === 'moment' && replayMidpoint(s.clip) !== null && !v.paused) jump(r.end + 0.01);
                        else if (!v.paused) startFreezeOrLoop();
                    }
                } else if (!v.paused) {
                    const skip = skipCut(s.clip, v.currentTime);
                    if (skip - v.currentTime > 0.03) jump(skip);
                    const rm = s.clip.replay;
                    if (rm && rm.at === 'moment' && replayMidpoint(s.clip) !== null && !midDoneRef.current && v.currentTime >= rm.end - 0.02 && v.currentTime < rm.end + 0.6) {
                        // replay right after the moment
                        midDoneRef.current = true;
                        replayRef.current = true;
                        jump(rm.start, rm.speed);
                    } else if (v.currentTime >= s.clip.end) {
                        const r = s.clip.replay;
                        midDoneRef.current = false;
                        if (r && r.end > r.start && (r.at !== 'moment' || replayMidpoint(s.clip) === null)) {
                            replayRef.current = true;
                            jump(r.start, r.speed);
                        } else startFreezeOrLoop();
                    } else if (v.currentTime < s.clip.start - 0.5) v.currentTime = s.clip.start;
                    // sound effects the playhead just passed
                    const prev = lastTimeRef.current;
                    if (v.currentTime > prev && v.currentTime - prev < 0.5) {
                        for (const fx of allSfx(s.clip)) if (fx.t > prev && fx.t <= v.currentTime) playSfx(fx.kind, s.style.sfxVolume ?? 0.8).catch(() => {});
                    }
                }
                if (freezeRef.current === null) players.current.prepare(nextJump(s.clip, v.currentTime, { waiting: v.paused, teaser: teaserRef.current, replaying: replayRef.current, replayDone: midDoneRef.current }));
                lastTimeRef.current = v.currentTime;
                // bleep in the preview too: mute the swear and play a beep, like the export
                const bleeping = !v.paused && !replayRef.current && s.bleeps.some((b) => v!.currentTime >= b.start && v!.currentTime < b.end);
                if (bleeping !== v.muted) v.muted = bleeping;
                try {
                    if (bleeping && !beepRef.current) {
                        const ctx = new AudioContext();
                        const osc = ctx.createOscillator();
                        const gain = ctx.createGain();
                        osc.frequency.value = 1000;
                        gain.gain.value = 0.25;
                        osc.connect(gain).connect(ctx.destination);
                        osc.start();
                        beepRef.current = { ctx, osc, gain };
                    } else if (!bleeping && beepRef.current) {
                        beepRef.current.osc.stop();
                        beepRef.current.ctx.close();
                        beepRef.current = null;
                    }
                } catch {
                    /* no audio device: the export still bleeps */
                }
                // background music follows the video, quieter while someone talks
                const m = musicRef.current;
                if (m && s.music) {
                    const active = !v.paused;
                    if (active && m.paused) m.play().catch(() => {});
                    if (!active && !m.paused) m.pause();
                    const talking = s.music.duck && s.words.some((w) => v!.currentTime >= w.start && v!.currentTime < w.end + 0.3);
                    m.volume = Math.min(1, s.music.volume * (talking ? 0.3 : 1));
                } else if (m && !m.paused) m.pause();
                const ctx = c.getContext('2d');
                const pic = players.current.picture(); // null while a new spot loads: the last picture stays instead of black
                if (ctx && pic) {
                    drawScene(ctx, pic, v.currentTime, { clip: s.clip, style: s.style, brand: s.brand, groups: s.groups, logo: logoRef.current, freezing, replaying: replayRef.current, chat: s.chat });
                    // the white rewind flash right after the hook-first opening
                    const fl = (performance.now() - flashRef.current) / 1000;
                    if (fl < 0.18) {
                        ctx.save();
                        ctx.fillStyle = `rgba(255,255,255,${0.6 * (1 - fl / 0.18)})`;
                        ctx.fillRect(0, 0, c.width, c.height);
                        ctx.restore();
                    }
                    const sel = selectedStickerRef.current;
                    const st = sel !== null ? s.clip.stickers?.[sel] : undefined;
                    if (st && !replayRef.current && freezing === null) {
                        const b = stickerBox(ctx, st);
                        ctx.save();
                        ctx.strokeStyle = '#22b8ff';
                        ctx.lineWidth = 3;
                        ctx.setLineDash([8, 6]);
                        ctx.strokeRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8);
                        ctx.restore();
                    }
                }
                // the timeline playhead moves every frame without re-rendering; React state updates a few times a second
                const len = outputDuration(s.clip);
                const r = s.clip.replay;
                const midAt = replayMidpoint(s.clip);
                const outT = freezing !== null ? len + replayLength(s.clip) + freezing * (s.clip.freeze?.seconds ?? 0) : replayRef.current && r ? (midAt ?? len) + (v.currentTime - r.start) / Math.max(0.1, r.speed) : toOutputClamped(s.clip, v.currentTime);
                timelineRef.current?.setPlayhead(outT);
                const now = performance.now();
                if (v.paused || now - lastStateRef.current > 200) {
                    lastStateRef.current = now;
                    setTime(v.currentTime);
                }
            }
            raf = requestAnimationFrame(loop);
        };
        raf = requestAnimationFrame(loop);
        return () => {
            cancelAnimationFrame(raf);
            // leaving the editor mid-bleep must not leave the beep sounding
            try {
                beepRef.current?.osc.stop();
                beepRef.current?.ctx.close();
            } catch {
                /* already stopped */
            }
            beepRef.current = null;
        };
    }, []);

    // older clips (cut list) are turned into separate parts once, when opened
    useEffect(() => {
        if (clip && !clip.segs?.length) onChange({ ...project, clips: project.clips.map((c) => (c.id === clip.id ? ensureSegs(c) : c)) });
    }, [clip?.id]);

    useEffect(() => {
        players.current.attach(playerA.current, playerB.current);
        const v = (videoRef.current = players.current.active);
        if (v && clip) v.currentTime = clip.start;
        setSelection(null);
        history.current = [];
        setHistoryLen(0);
        future.current = [];
        setFutureLen(0);
        typing.current = { key: '', at: 0 };
        replayRef.current = false;
    }, [clip?.id, video?.url]);

    // ---------- timeline thumbnails ----------
    useEffect(() => {
        if (!video || !clip) return;
        let cancelled = false;
        (async () => {
            const v = document.createElement('video');
            v.muted = true;
            v.src = video.url;
            const ok = await new Promise<boolean>((r) => {
                v.onloadeddata = () => r(true);
                v.onerror = () => r(false);
                setTimeout(() => r(false), 20000);
            });
            if (!ok) {
                v.removeAttribute('src');
                return;
            }
            if (thumbCache.current.url !== video.url) thumbCache.current = { url: video.url, map: new Map() };
            const { map } = thumbCache.current;
            const from = Math.max(0, clip.start - 10);
            const to = Math.min(project.duration, clip.end + 10);
            // always the same grid of times, so pictures made before are used again after a trim
            let step = 0.5;
            while ((to - from) / step > 90) step *= 2;
            const first = Math.ceil(from / step);
            const all = Array.from({ length: Math.max(1, Math.floor((to - step * first) / step) + 1) }, (_, i) => i);
            // a few pictures across the whole strip first, then the ones in between
            const order = [8, 4, 2, 1].flatMap((n) => all.filter((i) => i % n === 0 && (n === 8 || i % (n * 2) !== 0)));
            const show = () => !cancelled && setThumbs([...map].filter(([t]) => t >= from - step && t <= to + step).map(([t, url]) => ({ t, url })).sort((x, y) => x.t - y.t));
            show();
            const c = document.createElement('canvas');
            c.width = 160;
            c.height = Math.round((160 * v.videoHeight) / v.videoWidth) || 90;
            let made = 0;
            for (const i of order) {
                if (cancelled) break;
                const t = (first + i) * step;
                if (map.has(t)) continue;
                const got = await new Promise<boolean>((r) => {
                    const timer = setTimeout(() => r(false), 3000); // a seek that never finishes doesn't stop the strip
                    v.onseeked = () => {
                        clearTimeout(timer);
                        r(true);
                    };
                    v.currentTime = Math.min(t, Math.max(0, v.duration - 0.05) || t);
                });
                if (!got) continue;
                c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height);
                map.set(t, c.toDataURL('image/jpeg', 0.7));
                if (++made % (made < 12 ? 3 : 8) === 0) show();
            }
            show();
            v.removeAttribute('src');
            v.load();
        })();
        return () => {
            cancelled = true;
        };
    }, [clip?.id, video?.url, Math.floor((clip?.start ?? 0) / 15), Math.ceil((clip?.end ?? 0) / 15)]);

    // the follow layout finds the eyes and mouth by itself
    const follow = useFollow(video?.url, clip, project.style, (id, found, before) => {
        background((p) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? withFound(c, found, before) : c)) }));
    });

    selectedStickerRef.current = selection?.type === 'sticker' ? selection.i : null;
    if (!clip) return <p className="text-muted">This clip no longer exists.</p>;

    // ---------- updates ----------
    const commit = (p: Project) => {
        // caption/layout changes are remembered for the next video too
        if (p.style !== latest.current.style) saveStylePrefs(p.style);
        latest.current = p;
        onChange(p);
    };
    const setStyle = (patch: Partial<StyleSettings>) => commit({ ...latest.current, style: { ...latest.current.style, ...patch } });
    const putClip = (patch: Partial<Clip>) => commit({ ...latest.current, clips: latest.current.clips.map((c) => (c.id === clip.id ? { ...c, ...patch } : c)) });
    /** a new step for Undo (what was undone before can't be redone any more) */
    const remember = (c: Clip) => {
        history.current = [...history.current.slice(-49), { clip: c }];
        setHistoryLen(history.current.length);
        future.current = [];
        setFutureLen(0);
        typing.current = { key: '', at: 0 };
    };
    const editClip = (patch: Partial<Clip>) => {
        remember(clip);
        putClip(patch);
    };
    /** typing in a box or moving a slider: one step for Undo per go, not one per letter */
    const setClip = (patch: Partial<Clip>) => {
        const key = Object.keys(patch).join();
        const go = typing.current;
        if (go.key !== key || (!pressed.current && Date.now() - go.at > 1500)) remember(latest.current.clips.find((c) => c.id === clip.id) ?? clip);
        typing.current = { key, at: Date.now() };
        putClip(patch);
    };
    /** put a remembered step back; returns the opposite step */
    const applyStep = (st: Step): Step => {
        const p = latest.current;
        typing.current = { key: '', at: 0 };
        // what was found out about the video stays known
        const next = { ...p, clips: p.clips.map((c) => (c.id === clip.id ? { ...st.clip, ...(st.clip.trackFor || clip.trackKind === 'hand' ? {} : { track: c.track, trackFor: c.trackFor, trackKind: c.trackKind }) } : c)) };
        // words are only put back if nothing else changed them since
        if (st.words && p.transcript && p.transcript.words === st.words.after) next.transcript = { ...p.transcript, words: st.words.before };
        commit(next);
        return { clip, words: st.words && { before: st.words.after, after: st.words.before } };
    };
    const redo = () => {
        const next = future.current.pop();
        setFutureLen(future.current.length);
        if (!next) return;
        history.current.push(applyStep(next));
        setHistoryLen(history.current.length);
    };
    const undo = () => {
        const prev = history.current.pop();
        setHistoryLen(history.current.length);
        if (!prev) return;
        future.current.push(applyStep(prev));
        setFutureLen(future.current.length);
    };
    /** new caption words, as a step that can be undone (`same` = still the same drag) */
    const setWords = (next: Word[], same = false) => {
        const tr = latest.current.transcript;
        if (!tr) return;
        if (!same) remember(clip);
        const st = history.current[history.current.length - 1];
        if (st) st.words = { before: (same && st.words?.before) || tr.words, after: next };
        commit({ ...latest.current, transcript: { ...tr, words: next } });
    };
    /** a caption dragged on the timeline: always worked out from how the words were when the drag began */
    function dragCaption(i: number, delta: number | null) {
        if (delta === null) {
            capDrag.current = null;
            return true;
        }
        const d = (capDrag.current ??= { words: latest.current.transcript?.words ?? [], groups, moved: false });
        const next = moveCaption(d.words, d.groups, i, delta, keptSegments(clip));
        if (!next) return false;
        setWords(next, d.moved);
        d.moved = true;
        return true;
    }

    /** Adds (or redoes) face zooms for some clips; reads frames from a hidden copy of the video. */
    async function addFaceZooms(ids: string[], aim = latest.current.style.faceAim) {
        if (!video || !project.transcript) return;
        setFaceBusy(true);
        setFaceMsg('Looking for awkward silences and the eyes…');
        let v: HTMLVideoElement | null = null;
        let zooms = 0;
        let found = 0;
        try {
            v = await openVideo(video.url);
            for (const id of ids) {
                const c = latest.current.clips.find((x) => x.id === id);
                const tr = latest.current.transcript;
                if (!c || !tr) continue;
                const r = await makeFaceZooms(v, c, tr.words, tr.energy, latest.current.style, aim);
                // the clip as it is now can be another one than when the search began
                let was: Clip | undefined;
                const next = background((p) => {
                    was = p.clips.find((x) => x.id === id);
                    return { ...p, clips: p.clips.map((x) => (x.id === id ? { ...x, zooms: withFaceZooms(x, r.zooms) } : x)) };
                });
                if (!next) return;
                zooms += r.total;
                found += r.found;
                if (was && id === clipNow.current) remember(was);
            }
            const where = ids.length > 1 ? `${ids.length} clips` : 'this clip';
            setFaceMsg(
                !zooms
                    ? `No awkward silences in ${where} (a silence needs about 1.2 s with nobody talking).`
                    : aim
                      ? `Added ${zooms} face zoom${zooms > 1 ? 's' : ''} in ${where}, aimed where you clicked.`
                      : found === zooms
                        ? `Added ${zooms} face zoom${zooms > 1 ? 's' : ''} in ${where}. Found the eyes every time ✓`
                        : `Added ${zooms} face zoom${zooms > 1 ? 's' : ''} in ${where}. Found the eyes in ${found}; the others aim at the middle. Use “Pick the eyes” to aim them.`
            );
        } catch {
            setFaceMsg('Could not read the video to find the eyes.');
        } finally {
            if (v) closeVideo(v);
            setFaceBusy(false);
        }
    }
    function removeFaceZooms(ids: string[]) {
        if (ids.includes(clip.id)) remember(clip);
        commit({ ...latest.current, clips: latest.current.clips.map((x) => (ids.includes(x.id) ? { ...x, zooms: (x.zooms ?? []).filter((z) => !z.face) } : x)) });
        setFaceMsg('');
    }
    /** aim every face zoom (all clips) at the point that was clicked */
    function aimFaceZooms(pt: { x: number; y: number }) {
        const p = latest.current;
        commit({
            ...p,
            style: { ...p.style, faceAim: pt },
            clips: p.clips.map((c) => (c.zooms?.some((z) => z.face) ? { ...c, zooms: c.zooms.map((z) => (z.face ? { ...z, fx: pt.x, fy: pt.y } : z)) } : c))
        });
        setFaceMsg('Face zooms now aim where you clicked (in all clips).');
    }

    function seek(t: number) {
        const v = videoRef.current;
        freezeRef.current = null;
        if (replayRef.current && v) v.playbackRate = 1;
        replayRef.current = false;
        teaserRef.current = false;
        midDoneRef.current = false;
        if (v) v.currentTime = Math.max(0, Math.min(project.duration, t));
    }
    function togglePlay() {
        let v = videoRef.current;
        if (!v) return;
        if (v.paused) {
            if (v.currentTime >= clip.end - 0.02 || v.currentTime < clip.start) v.currentTime = clip.start;
            // from the very start: the hook-first opening plays first, like in the export
            if (clip.teaser && teaserLength(clip) && v.currentTime <= clip.start + 0.05 && !teaserRef.current) {
                teaserRef.current = true;
                v = videoRef.current = players.current.jump(clip.teaser.start);
            }
            v.play().catch(() => {});
        } else v.pause();
    }
    /** select the part under the playhead, so layout changes go to that part only */
    function selectPartHere() {
        if (segmentsOf(clip).length < 2 || selection?.type === 'segs') return;
        const v = videoRef.current;
        const t = v ? v.currentTime : clip.start;
        const segs = segmentsOf(clip);
        const sg = segs.find((x) => t >= x.start && t < x.end) ?? segs.find((x) => x.start >= t) ?? segs[segs.length - 1];
        setSelection({ type: 'segs', ids: [sg.id] });
    }
    /** seek in sequence time (the finished video) */
    function seekOut(outT: number) {
        const len = outputDuration(clip);
        seek(toSource(clip, Math.max(0, Math.min(len - 0.01, outT))));
        timelineRef.current?.setPlayhead(Math.max(0, Math.min(len, outT)));
    }
    fns.current = {
        seekOut,
        togglePlay,
        play: () => { const v = videoRef.current; if (v?.paused) togglePlay(); },
        pause: () => videoRef.current?.pause(),
        beginEdit: () => remember(clip),
        update: putClip,
        undo,
        redo,
        moveCaption: dragCaption,
        select: (sel: Selection) => {
            setSelection(sel);
            if (sel?.type === 'segs') setTab('layout');
            if (sel?.type === 'sticker') setTab('effects');
        },
        outTime: () => toOutputClamped(clip, videoRef.current?.currentTime ?? clip.start)
    };

    /** Replace the words of one caption block with new text, spread across the same time. */
    function editCaption(gi: number, text: string) {
        const g = groups[gi];
        if (!g || !project.transcript) return;
        const all = [...project.transcript.words];
        const shown = new Set(g.map((w) => w.index));
        const first = g[0].index;
        const last = g[g.length - 1].index;
        const start = all[first].start;
        const end = all[last].end;
        const parts = text.trim().split(/\s+/).filter(Boolean);
        const totalChars = parts.reduce((a, w) => a + w.length + 1, 0) || 1;
        // a caption can run across a cut: the new words go in the time that is left, and never inside the cut
        let kept = keptSegments(clip).map((s) => ({ start: Math.max(s.start, start), end: Math.min(s.end, end) })).filter((s) => s.end - s.start > 0.01);
        if (!kept.length) kept = [{ start, end }];
        const total = kept.reduce((a, s) => a + s.end - s.start, 0);
        let done = 0;
        const fresh: Word[] = parts.map((w) => {
            const d = (total * (w.length + 1)) / totalChars;
            // the piece its middle falls in
            let at = 0;
            let k = 0;
            while (k + 1 < kept.length && done + d / 2 > at + kept[k].end - kept[k].start) at += kept[k].end - kept[k++].start;
            const s = kept[k];
            const from = Math.max(s.start, Math.min(s.end - 0.01, s.start + done - at));
            const word = { text: w, start: from, end: Math.max(from + 0.01, Math.min(s.end, s.start + done + d - at)) };
            done += d;
            return word;
        });
        // words hidden in the cut stay, so they are back when the cut is restored
        const hidden = all.slice(first, last + 1).filter((_, i) => !shown.has(first + i));
        all.splice(first, last - first + 1, ...[...fresh, ...hidden].sort((a, b) => a.start - b.start));
        setWords(all);
    }

    function removeSilences() {
        const found = silenceCuts(clip, words, events);
        if (!found.length) {
            setBusy('No pauses long enough to remove (laughs and action always stay).');
            setTimeout(() => setBusy(''), 2000);
            return;
        }
        editClip({ ...withSegs(clip, removeRanges(segmentsOf(clip), found)), jumpCuts: true });
        setBusy(`Removed ${found.length} pause${found.length > 1 ? 's' : ''}.`);
        setTimeout(() => setBusy(''), 2500);
    }

    function setSpeakerHere(speaker: number) {
        const list = [...(project.speakers ?? []).filter((s) => Math.abs(s.t - time) > 0.05), { t: time, speaker }].sort((a, b) => a.t - b.t);
        commit({ ...latest.current, speakers: list });
    }

    /** Works out where the action is in these clips (for "Follow the action"). */
    async function trackAction(ids: string[]) {
        if (!video) return;
        setBusy('Finding the action…');
        let v: HTMLVideoElement | null = null;
        try {
            v = await openVideo(video.url);
            for (let k = 0; k < ids.length; k++) {
                const c = latest.current.clips.find((x) => x.id === ids[k]);
                if (!c) continue;
                if (ids.length > 1) setBusy(`Finding the action: clip ${k + 1} of ${ids.length}…`);
                const track = await analyseAction(v, c, latest.current.style);
                if (!background((p) => ({ ...p, clips: p.clips.map((x) => (x.id === c.id ? { ...x, actionTrack: track } : x)) }))) return;
            }
            setBusy('The gameplay now follows the action.');
        } catch {
            setBusy('Could not read the video to find the action.');
        } finally {
            if (v) closeVideo(v);
            setTimeout(() => setBusy(''), 2500);
        }
    }

    /** is a layout like this used by the clip, or by one of its parts? */
    const usesLayout = (test: (l: Layout) => boolean) => !!clip && (test(style.layout) || segmentsOf(clip).some((sg) => sg.layout && test(sg.layout)));

    async function findFacecam() {
        if (!video) return;
        setBusy('Looking for the facecam…');
        try {
            const r = await detectFacecam(video.url, project.duration);
            if (r) {
                const next = background((p) => {
                    // keep the layout when it already shows the facecam
                    const c = p.clips.find((x) => x.id === clip.id);
                    const shown = hasFacecam(p.style.layout) || (!!c && segmentsOf(c).some((sg) => sg.layout && hasFacecam(sg.layout)));
                    return { ...p, style: shown ? { ...p.style, facecam: r } : { ...p.style, facecam: r, layout: 'split' } };
                });
                if (next) saveStylePrefs(next.style);
            }
            setBusy(r ? 'Facecam found.' : 'No facecam found. Drag the box over it yourself.');
        } catch {
            setBusy('Couldn’t look for the facecam. Try again, or drag the box over it yourself.');
        }
        setTimeout(() => setBusy(''), 3000);
    }

    function exportClip() {
        if (!video) return;
        // a snapshot of the clip as it is now: later edits don't change a queued export
        const o = { file: video.file, clip, words, style, brand, quality, fps: exportPrefs.fps, videoWidth: project.width, videoHeight: project.height, speakers: project.speakers, music: project.music, chat: project.chat?.messages };
        enqueueExport({
            label: clip.title || 'Clip',
            projectId: project.id,
            clipId: clip.id,
            filename: `${safeName(clip.title)}.mp4`,
            again: { quality, fps: exportPrefs.fps },
            save: saveBlob,
            run: (onProgress) => renderClip({ ...o, onProgress })
        });
    }

    const tags = clip.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)).join(' ');
    const uploadText = `${clip.title}\n\n${clip.description}\n\n${tags}`;
    const outLen = outputDuration(clip);
    const outNow = toOutputClamped(clip, time);
    const selCaption = selection?.type === 'caption' ? groups[selection.i] : null;
    const selZoom = selection?.type === 'zoom' ? (clip.zooms ?? [])[selection.i] : null;
    const colors = style.speakerColors ?? DEFAULT_SPEAKER_COLORS;

    return (
        <div className="ed-root" onPointerDownCapture={() => { pressed.current = true; typing.current = { key: '', at: 0 }; }}>
            <header className="ed-header">
                <button className="ed-hbtn" onClick={onBack} title="Back to all clips" aria-label="Back to all clips"><ArrowLeft size={17} /></button>
                <div className="flex min-w-0 grow flex-col pl-1">
                    <input className="ed-title" value={clip.title} onChange={(e) => setClip({ title: e.target.value })} aria-label="Clip title" />
                    <span className="hidden truncate px-2 text-xs font-semibold text-muted sm:block">{project.name} · clip {idx + 1} of {ordered.length}</span>
                </div>
                {!project.options.captionsOnly && <span className="hidden shrink-0 items-center gap-1 rounded-lg bg-accent/12 px-2 py-1 text-[13px] font-extrabold text-accent sm:inline-flex" title={isMoment(clip) ? MOMENT_HELP : 'Viral score, rated by Claude'}><Flame size={13} />{clip.score}</span>}
                <div className="ml-auto flex items-center gap-1.5">
                    <button className="ed-hbtn" disabled={idx <= 0} onClick={() => onSelectClip(ordered[idx - 1].id)} title="Previous clip" aria-label="Previous clip"><ChevronLeft size={17} /></button>
                    <button className="ed-hbtn" disabled={idx >= ordered.length - 1} onClick={() => onSelectClip(ordered[idx + 1].id)} title="Next clip" aria-label="Next clip"><ChevronRight size={17} /></button>
                    <button className="ed-export" onClick={() => setTab('export')}><Download size={15} /> Export</button>
                </div>
            </header>

            {!video && <MissingVideo fileName={project.fileName} link={link} error={attachError} onAttach={onAttach} onReconnect={onReconnect} className="mx-3 mt-3 rounded-xl border bg-amber-300/[0.06] p-3" />}

            <div className="ed-main">
                <TranscriptPanel
                    groups={groups}
                    clip={clip}
                    time={time}
                    chat={project.chat?.messages}
                    onSeek={(t) => { seek(t); setTime(t); }}
                    onEdit={(i) => setSelection({ type: 'caption', i })}
                />
                {/* program monitor */}
                <section className="ed-monitor">
                    <div className="ed-monitor-bar">
                        <span className="font-bold text-white/75">Preview</span>
                        <span className="font-semibold text-white/40 tabular-nums">{style.aspect} · {outLen.toFixed(1)}s</span>
                    </div>
                    <div className="ed-stage">
                    <div className="ed-frame" style={{ aspectRatio: `${preview.W} / ${preview.H}` }}>
                        <canvas
                            ref={canvasRef}
                            width={preview.W}
                            height={preview.H}
                            className={`block h-full w-full touch-none ${pickAim ? 'cursor-crosshair' : ''}`}
                            onPointerDown={(e) => {
                                const c = canvasRef.current!;
                                const r = c.getBoundingClientRect();
                                const px = ((e.clientX - r.left) / r.width) * c.width;
                                const py = ((e.clientY - r.top) / r.height) * c.height;
                                if (pickAim) {
                                    const v = videoRef.current;
                                    if (v?.videoWidth) {
                                        const pt = sourcePointAt(clip, style, v.currentTime, v.videoWidth, v.videoHeight, c.width, c.height, px, py);
                                        if (pickAim === 'follow') editClip(pinned(clip, style, pt));
                                        else aimFaceZooms(pt);
                                    }
                                    setPickAim(false);
                                    return;
                                }
                                const ctx = c.getContext('2d')!;
                                const list = clip.stickers ?? [];
                                for (let i = list.length - 1; i >= 0; i--) {
                                    const st = list[i];
                                    if (time < st.start || time >= st.end) continue;
                                    const b = stickerBox(ctx, st);
                                    if (px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) {
                                        selectedStickerRef.current = i;
                                        setSelection({ type: 'sticker', i });
                                        stickerDrag.current = { i, dx: px / c.width - st.x, dy: py / c.height - st.y };
                                        c.setPointerCapture(e.pointerId);
                                        return;
                                    }
                                }
                                togglePlay();
                            }}
                            onPointerMove={(e) => {
                                const d = stickerDrag.current;
                                if (!d) return;
                                const c = canvasRef.current!;
                                const r = c.getBoundingClientRect();
                                const x = Math.min(0.97, Math.max(0.03, (e.clientX - r.left) / r.width - d.dx));
                                const y = Math.min(0.97, Math.max(0.03, (e.clientY - r.top) / r.height - d.dy));
                                setClip({ stickers: (clip.stickers ?? []).map((st, k) => (k === d.i ? { ...st, x, y } : st)) });
                            }}
                            onPointerUp={() => (stickerDrag.current = null)}
                        />
                        {!playing && video && freezeRef.current === null && !pickAim && (
                            <button className="ed-bigplay" onClick={togglePlay} aria-label="Play">
                                <span><Play size={26} fill="currentColor" /></span>
                            </button>
                        )}
                        {[playerA, playerB].map((el, i) => (
                            <video key={i} ref={el} src={video?.url} playsInline preload="auto" className="pointer-events-none fixed top-0 left-0 size-px opacity-0" onPlay={(e) => e.currentTarget === videoRef.current && setPlaying(true)} onPause={(e) => e.currentTarget === videoRef.current && setPlaying(false)} />
                        ))}
                        {musicUrl && <audio ref={musicRef} src={musicUrl} loop preload="auto" />}
                    </div>
                    </div>
                    <div className="ed-monitor-foot">
                        <span className="font-mono tabular-nums text-white/80">{timecode(outNow)}</span>
                        <span className="truncate text-white/45">{busy || (selection?.type === 'segs' ? `${selection.ids.length} part${selection.ids.length > 1 ? 's' : ''} selected` : 'Click the video to play or pause')}</span>
                    </div>
                </section>

                {/* inspector */}
                <section className="ed-inspector">
                    <div className="ed-tabs" role="tablist">
                        {TABS.map((t) => (
                            <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => { setTab(t.id); if (t.id === 'layout') selectPartHere(); }} className={`ed-tab ${tab === t.id ? 'ed-tab-on' : ''}`}>
                                <t.icon size={17} />
                                <span>{t.label}</span>
                            </button>
                        ))}
                    </div>
                    <div className="ed-panel fade-in" key={tab}>
                        {tab === 'captions' && (
                            <>
                                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                                    {TEMPLATES.map((t) => (
                                        <TemplateSwatch key={t.id} template={t} highlight={t.id === style.template ? style.highlight : t.defaultHighlight} selected={style.template === t.id} onClick={() => setStyle({ template: t.id, highlight: t.defaultHighlight })} />
                                    ))}
                                </div>
                                <div className="grid gap-5 sm:grid-cols-2">
                                    <Field label="Highlight colour">
                                        <div className="flex flex-wrap gap-2">
                                            {['#c8ff3d', '#ffd60a', '#ff4d6d', '#7c5cff', '#2ee6d6', '#ff9f1c', '#ffffff'].map((c) => (
                                                <button key={c} onClick={() => setStyle({ highlight: c })} className={`size-7 rounded-full border-2 ${style.highlight === c ? 'border-white' : 'border-transparent'}`} style={{ background: c }} aria-label={`Highlight ${c}`} />
                                            ))}
                                            <input type="color" value={style.highlight} onChange={(e) => setStyle({ highlight: e.target.value })} className="size-7 cursor-pointer rounded-full bg-transparent" aria-label="Custom colour" />
                                        </div>
                                    </Field>
                                    <Field label="Position">
                                        <Segmented value={style.position} onChange={(v) => setStyle({ position: v as CaptionPosition })} items={[{ id: 'top', label: 'Top' }, { id: 'middle', label: 'Middle' }, { id: 'bottom', label: 'Bottom' }]} />
                                    </Field>
                                    <Field label={`Caption size: ${Math.round((style.captionScale ?? 1) * 100)}%`}>
                                        <input type="range" min={0.6} max={1.4} step={0.05} value={style.captionScale ?? 1} onChange={(e) => setStyle({ captionScale: +e.target.value })} className="w-full accent-[var(--color-accent)]" aria-label="Caption size" />
                                    </Field>
                                    <Field label={`Fine position: ${(style.captionOffset ?? 0) === 0 ? 'centre' : (style.captionOffset ?? 0) < 0 ? `${Math.round(-(style.captionOffset ?? 0) * 100)}% higher` : `${Math.round((style.captionOffset ?? 0) * 100)}% lower`}`}>
                                        <input type="range" min={-0.2} max={0.2} step={0.01} value={style.captionOffset ?? 0} onChange={(e) => setStyle({ captionOffset: +e.target.value })} className="w-full accent-[var(--color-accent)]" aria-label="Move captions up or down" />
                                    </Field>
                                    <Field label={getTemplate(style.template).perLine ? `Words on screen: ${perLine(style)} (set by this style)` : `Words on screen: ${style.wordsPerLine}`}>
                                        <input type="range" min={1} max={6} value={style.wordsPerLine} onChange={(e) => setStyle({ wordsPerLine: +e.target.value })} className="w-full accent-[var(--color-accent)]" />
                                    </Field>
                                    <Field label="Swear words">
                                        <Segmented value={style.censor ?? 'off'} onChange={(v) => setStyle({ censor: v as StyleSettings['censor'] })} items={[{ id: 'off', label: 'Show' }, { id: 'captions', label: 'f***' }, { id: 'bleep', label: 'f*** + bleep' }]} />
                                        {style.censor === 'bleep' && (
                                            <p className="mt-1 text-xs text-muted">
                                                {bleeps.length
                                                    ? `${bleeps.length} bleep${bleeps.length > 1 ? 's' : ''} in this clip (marked red on the sound in the timeline). You hear them in the preview and the export.`
                                                    : 'No swear words in this clip’s captions. If one was misheard, click that caption on the timeline and type the real word: it gets bleeped automatically.'}
                                            </p>
                                        )}
                                    </Field>
                                </div>
                                <Toggle label="Highlight keywords" hint={clip.keywords.length ? clip.keywords.join(', ') : 'No keywords for this clip'} checked={style.keywordHighlight} onChange={(v) => setStyle({ keywordHighlight: v })} />
                                <Toggle label="Auto emoji" hint={clip.emojis.length ? clip.emojis.map((e) => `${e.emoji} ${e.word}`).join('  ') : 'No emoji for this clip'} checked={style.emojis} onChange={(v) => setStyle({ emojis: v })} />
                                <Toggle label="Animated emoji" hint="Emoji pop in and float" checked={!!style.emojiAnim} onChange={(v) => setStyle({ emojiAnim: v })} />
                                <CaptionSync project={project} onChange={commit} />
                                <FixWords project={project} onChange={onChange} />
                                <TranslatePanel clip={clip} groups={groups} style={style} setStyle={setStyle} setClip={setClip} />
                                <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3">
                                    <p className="text-sm font-semibold">Speaker colours</p>
                                    <p className="text-xs text-muted">Move the playhead to where someone starts talking, then pick who it is. Their captions take that colour until the next change.</p>
                                    <div className="flex flex-wrap items-center gap-2">
                                        {colors.map((c, i) => (
                                            <span key={i} className="flex items-center gap-1">
                                                <button className="tl-btn" onClick={() => setSpeakerHere(i)} style={{ color: c }}>
                                                    Speaker {i + 1}
                                                </button>
                                                <input type="color" value={c} onChange={(e) => setStyle({ speakerColors: colors.map((x, k) => (k === i ? e.target.value : x)) })} className="size-6 cursor-pointer bg-transparent" aria-label={`Speaker ${i + 1} colour`} />
                                            </span>
                                        ))}
                                        {(project.speakers?.length ?? 0) > 0 && (
                                            <button className="text-xs text-muted hover:text-red-300" onClick={() => commit({ ...latest.current, speakers: [] })}>
                                                Clear
                                            </button>
                                        )}
                                    </div>
                                </div>
                                <p className="text-xs text-muted">Caption settings apply to every clip in this project. To fix a caption, click it in the Captions row of the timeline. Drag it there to show it earlier or later.</p>
                            </>
                        )}

                        {tab === 'layout' && (
                            <>
                                <PartInspector clip={clip} style={style} selection={selection} editClip={editClip} setClip={setClip} />
                                <Field label="Aspect ratio">
                                    <Segmented value={style.aspect} onChange={(v) => setStyle({ aspect: v as Aspect })} items={[{ id: '9:16', label: '9:16' }, { id: '1:1', label: '1:1' }, { id: '16:9', label: '16:9' }]} />
                                </Field>
                                {segmentsOf(clip).length > 1 ? (
                                    // with several parts, the only way to change a layout is per part (or all parts on purpose)
                                    selection?.type !== 'segs' && (
                                        <div className="ed-card">
                                            <p className="text-sm font-semibold">Set every part at once</p>
                                            <p className="text-xs text-white/50">This clip is cut into {segmentsOf(clip).length} parts. To change only one, click it in the timeline instead.</p>
                                            <LayoutPicker
                                                value={(() => {
                                                    // show the layout every part has (none lit when they differ)
                                                    const ls = segmentsOf(clip).map((sg) => sg.layout ?? style.layout);
                                                    return ls.every((l) => l === ls[0]) ? ls[0] : '';
                                                })()}
                                                onChange={(v) => editClip(withSegs(clip, segmentsOf(clip).map((sg) => ({ ...sg, layout: v }))))}
                                            />
                                        </div>
                                    )
                                ) : (
                                    <Field label="Layout">
                                        <LayoutPicker value={style.layout} onChange={(v) => setStyle({ layout: v })} />
                                    </Field>
                                )}
                                {!style.facecam && usesLayout(hasFacecam) && <p className="text-xs text-amber-200">Show the app where your facecam is: press “Find the facecam automatically”, or drag the box below over your face.</p>}
                                {usesLayout((l) => l === 'side') && style.aspect === '9:16' && <p className="text-xs text-muted">Tip: side by side looks best in 16:9 or 1:1. In 9:16 both pictures get very narrow.</p>}
                                {usesLayout((l) => l === 'auto') && (
                                    <div className="flex flex-col gap-3 rounded-xl bg-white/[0.04] p-3" data-follow-face>
                                        <p className="text-sm font-semibold">👀 Follow the eyes and mouth</p>
                                        <p className="text-xs text-muted" data-follow-state>
                                            {follow.progress !== null
                                                ? `Looking for the eyes and mouth… ${Math.round(follow.progress * 100)}%`
                                                : follow.failed
                                                  ? 'The video could not be read. Try “Look again”.'
                                                  : clip.trackKind === 'hand'
                                                    ? 'The camera stays where you clicked.'
                                                    : clip.trackKind === 'action'
                                                      ? 'No eyes and mouth found here, so the camera follows the movement. You can click on the face yourself.'
                                                      : clip.trackKind === 'face'
                                                        ? 'Found ✓ The camera stays on the eyes and mouth.'
                                                        : 'Starts in a moment…'}
                                        </p>
                                        {follow.progress !== null && <span className="h-1 overflow-hidden rounded-full bg-white/10"><span className="block h-full bg-accent transition-[width]" style={{ width: `${Math.round(follow.progress * 100)}%` }} /></span>}
                                        <Segmented value={style.followSize ?? 'medium'} onChange={(v) => setStyle({ followSize: v as StyleSettings['followSize'] })} items={[{ id: 'wide', label: 'Wide' }, { id: 'medium', label: 'Medium' }, { id: 'close', label: 'Close' }]} />
                                        <div className="flex flex-wrap gap-2">
                                            <button className="tl-btn" disabled={!video || follow.progress !== null} onClick={follow.again}>Look again</button>
                                            <button className={`tl-btn ${pickAim === 'follow' ? '!bg-accent !text-ink' : ''}`} disabled={!video} onClick={() => setPickAim(pickAim ? false : 'follow')}>{pickAim === 'follow' ? 'Now click the face in the video…' : 'Click the face myself'}</button>
                                        </div>
                                    </div>
                                )}
                                {(style.layout === 'pip' || segmentsOf(clip).some((sg) => sg.layout === 'pip')) && <PipSettingsPanel style={style} setStyle={setStyle} />}
                                {usesLayout(hasFacecam) && (
                                    <>
                                        <p className="text-sm font-semibold">Facecam box</p>
                                        <FacecamPicker video={videoRef.current} facecam={style.facecam ?? { x: 0, y: 0, w: 0.3, h: 0.3 }} onChange={(r) => setStyle({ facecam: r })} />
                                        <button className="btn-ghost" disabled={!video} onClick={findFacecam}>Find the facecam automatically</button>
                                        {usesLayout(hasCamSize) && <Field label={`Facecam ${usesLayout((l) => l === 'side') ? 'size' : 'height'}: ${Math.round((style.splitRatio ?? 0.4) * 100)}%`}>
                                            <input type="range" min={0.25} max={0.55} step={0.01} value={style.splitRatio ?? 0.4} onChange={(e) => setStyle({ splitRatio: +e.target.value })} className="w-full accent-[var(--color-accent)]" />
                                        </Field>}
                                        {segmentsOf(clip).some((sg) => sg.splitRatio !== undefined) && (
                                            <div className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.04] px-3 py-2 text-xs text-muted">
                                                <span>{segmentsOf(clip).filter((sg) => sg.splitRatio !== undefined).length} part(s) have their own facecam height, so this slider doesn’t change them.</span>
                                                <button className="tl-btn shrink-0" onClick={() => editClip(withSegs(clip, segmentsOf(clip).map((sg) => ({ ...sg, splitRatio: undefined }))))}>Use this height for all</button>
                                            </div>
                                        )}
                                    </>
                                )}
                                {usesLayout((l) => hasPosition(l) && l !== 'manual') && (
                                    <Field label="Gameplay position">
                                        <input type="range" min={0} max={1} step={0.01} value={style.cropX} onChange={(e) => setStyle({ cropX: +e.target.value })} className="w-full accent-[var(--color-accent)]" />
                                    </Field>
                                )}
                                {usesLayout(hasPosition) && (
                                    <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3" data-follow-action>
                                        <Toggle
                                            label="🎯 Follow the action"
                                            hint="The gameplay slides to where things move (the car, the chase), instead of staying put. The facecam is ignored."
                                            checked={!!style.followAction}
                                            onChange={(on) => {
                                                setStyle({ followAction: on });
                                                if (on && !clip.actionTrack?.length) trackAction([clip.id]);
                                            }}
                                        />
                                        {style.followAction && (
                                            <div className="flex flex-wrap gap-2">
                                                <button className="tl-btn" disabled={!video} onClick={() => trackAction([clip.id])}>Find the action again</button>
                                                <button className="tl-btn" disabled={!video} onClick={() => trackAction(project.clips.filter((c) => !c.actionTrack?.length).map((c) => c.id))}>Do it for all clips</button>
                                            </div>
                                        )}
                                        {style.followAction && <p className="text-xs text-muted">While it is on, the position sliders set nothing: the gameplay follows the action.</p>}
                                    </div>
                                )}
                                {style.layout === 'manual' && (
                                    <Field label="Position">
                                        <input type="range" min={0} max={1} step={0.01} value={style.cropX} onChange={(e) => setStyle({ cropX: +e.target.value })} className="w-full accent-[var(--color-accent)]" />
                                    </Field>
                                )}
                                {style.layout === 'fit' && <p className="text-sm text-muted">Shows the whole frame with a blurred copy filling the space around it.</p>}
                            </>
                        )}

                        {tab === 'effects' && (
                            <>
                                <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3">
                                    <Toggle
                                        label="Hook title at the top"
                                        hint="A bold headline for the first seconds to stop the scroll"
                                        checked={!!clip.hookTitle && clip.hookTitle.seconds > 0}
                                        onChange={(on) => editClip({ hookTitle: on ? { text: clip.hookTitle?.text || clip.title, seconds: clip.hookTitle?.seconds || 3 } : clip.hookTitle ? { ...clip.hookTitle, seconds: 0 } : undefined })}
                                    />
                                    {clip.hookTitle && clip.hookTitle.seconds > 0 && (
                                        <>
                                            <input className="input text-sm" value={clip.hookTitle.text} onChange={(e) => setClip({ hookTitle: { ...clip.hookTitle!, text: e.target.value } })} aria-label="Hook title text" />
                                            <Field label={`Shows for ${clip.hookTitle.seconds.toFixed(1)}s`}>
                                                <input type="range" min={1} max={10} step={0.5} value={clip.hookTitle.seconds} onChange={(e) => setClip({ hookTitle: { ...clip.hookTitle!, seconds: +e.target.value } })} className="w-full accent-[var(--color-accent)]" />
                                            </Field>
                                        </>
                                    )}
                                </div>
                                <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3" data-chat-panel>
                                    <Toggle
                                        label="💬 Chat on screen"
                                        hint={project.chat?.messages?.length ? `The real stream chat pops up during the clip (${project.chat.name})` : 'Add the chat replay on the project page (Add chat) to use this'}
                                        checked={!!style.chatOverlay?.on && !!project.chat?.messages?.length}
                                        onChange={(on) => setStyle({ chatOverlay: { position: style.chatOverlay?.position ?? 'middle', side: style.chatOverlay?.side ?? 'left', on: on && !!project.chat?.messages?.length } })}
                                    />
                                    {style.chatOverlay?.on && !!project.chat?.messages?.length && (
                                        <>
                                            <Segmented value={style.chatOverlay.position} onChange={(v) => setStyle({ chatOverlay: { ...style.chatOverlay!, position: v as 'top' | 'middle' | 'bottom' } })} items={[{ id: 'top', label: 'Top' }, { id: 'middle', label: 'Middle' }, { id: 'bottom', label: 'Bottom' }]} />
                                            <Segmented value={style.chatOverlay.side} onChange={(v) => setStyle({ chatOverlay: { ...style.chatOverlay!, side: v as 'left' | 'right' } })} items={[{ id: 'left', label: 'Left' }, { id: 'right', label: 'Right' }]} />
                                            <p className="text-xs text-muted">{chat.length ? `${chat.length} chat updates in this clip.` : 'No chat messages during this clip.'} Applies to every clip of this project.</p>
                                        </>
                                    )}
                                </div>
                                <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3" data-teaser-panel>
                                    <Toggle
                                        label="⏮ Hook-first opening"
                                        hint="Starts with the clip's best 2 seconds, a quick rewind flash, then the whole clip"
                                        checked={!!teaserLength(clip)}
                                        onChange={(on) => editClip({ teaser: on ? autoTeaser(clip, events, words) : undefined })}
                                    />
                                    {clip.teaser && teaserLength(clip) > 0 && (
                                        <>
                                            <p className="text-xs text-muted" data-teaser-info>
                                                Opens with {timecode(Math.max(0, toOutputClamped(clip, clip.teaser.start)))}–{timecode(toOutputClamped(clip, clip.teaser.end))} of the clip ({teaserLength(clip).toFixed(1)}s). Press play from the start to see it.
                                            </p>
                                            <Field label={`Length: ${teaserLength(clip).toFixed(1)}s`}>
                                                <input type="range" min={1} max={4} step={0.1} value={teaserLength(clip)} onChange={(e) => setClip({ teaser: teaserAt(clip, clip.teaser!.start, +e.target.value) })} className="w-full accent-[var(--color-accent)]" />
                                            </Field>
                                            <div className="flex flex-wrap gap-2">
                                                <button className="tl-btn" onClick={() => editClip({ teaser: teaserAt(clip, time, teaserLength(clip)) })}>Start it at the playhead</button>
                                                <button className="tl-btn" onClick={() => editClip({ teaser: autoTeaser(clip, events, words) })}>Pick the best moment again</button>
                                            </div>
                                        </>
                                    )}
                                    <button
                                        className="tl-btn self-start"
                                        onClick={() => {
                                            const p = latest.current;
                                            commit({ ...p, clips: p.clips.map((c) => (teaserLength(c) ? c : { ...c, teaser: autoTeaser(c, events, words) })) });
                                            setBusy('Hook-first opening added to every clip.');
                                            setTimeout(() => setBusy(''), 2500);
                                        }}
                                    >
                                        Add to all clips
                                    </button>
                                </div>
                                <SeriesSplit clip={clip} words={words} onSplit={(parts) => {
                                    const p = latest.current;
                                    const i = p.clips.findIndex((c) => c.id === clip.id);
                                    commit({ ...p, clips: [...p.clips.slice(0, i), ...parts, ...p.clips.slice(i + 1)] });
                                    onSelectClip(parts[0].id);
                                }} />
                                <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3" data-face-zoom-panel>
                                    <Toggle
                                        label="😶 Face zoom on awkward silences"
                                        hint="When nobody talks for a moment, slowly zoom in on the eyes and mouth"
                                        checked={(clip.zooms ?? []).some((z) => z.face)}
                                        onChange={(on) => (on ? addFaceZooms([clip.id]) : removeFaceZooms([clip.id]))}
                                    />
                                    <div className="flex flex-wrap gap-2">
                                        <button className="tl-btn" disabled={faceBusy || !video} onClick={() => addFaceZooms(project.clips.map((c) => c.id))}>Do it for all clips</button>
                                        {project.clips.some((c) => c.zooms?.some((z) => z.face)) && <button className="tl-btn" disabled={faceBusy} onClick={() => removeFaceZooms(project.clips.map((c) => c.id))}>Remove from all clips</button>}
                                        <button className={`tl-btn ${pickAim ? '!bg-accent !text-ink' : ''}`} disabled={!video} onClick={() => setPickAim(pickAim ? false : 'zoom')}>{pickAim ? 'Now click the eyes in the video…' : '🎯 Pick the eyes'}</button>
                                        {style.faceAim && <button className="tl-btn" disabled={faceBusy} onClick={() => { setStyle({ faceAim: undefined }); addFaceZooms(project.clips.filter((c) => c.zooms?.some((z) => z.face)).map((c) => c.id), undefined); }}>Find the eyes automatically</button>}
                                    </div>
                                    {faceBusy && <p className="text-xs text-muted">Looking for awkward silences and the eyes…</p>}
                                    {!faceBusy && faceMsg && <p className="text-xs text-muted" data-face-msg>{faceMsg}</p>}
                                    <p className="text-xs text-muted">{style.faceAim ? 'Aim: the point you clicked.' : 'Aim: finds the eyes by itself. If it misses (or for a character with only eyes and a mouth), click “Pick the eyes”, then click between the eyes in the video.'} The zoom strength can be changed by clicking a zoom in the Effects row.</p>
                                </div>
                                <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3">
                                    <p className="text-sm font-semibold">Zooms</p>
                                    <p className="text-xs text-muted">Punch-in zooms on the big moments. Add one at the playhead with Z, then drag it in the Effects row.</p>
                                    <div className="flex flex-wrap gap-2">
                                        <button className="tl-btn" onClick={() => editClip({ zooms: [...(clip.zooms ?? []), { start: Math.max(clip.start, Math.min(time, clip.end - 0.5)), end: Math.min(clip.end, Math.max(clip.start, time) + 1.5), scale: 1.25 }].sort((a, b) => a.start - b.start) })}>
                                            + Zoom at playhead
                                        </button>
                                        <button
                                            className="tl-btn"
                                            onClick={() => {
                                                const laughs = events.filter((e) => e.type === 'reaction' && e.start > clip.start + 1 && e.start < clip.end);
                                                const auto = laughs.map((e) => ({ start: Math.max(clip.start, e.start - 1.2), end: Math.min(clip.end, e.start + 0.8), scale: 1.3 }));
                                                if (auto.length) editClip({ zooms: [...(clip.zooms ?? []).filter((z) => z.face), ...auto].sort((a, b) => a.start - b.start) });
                                                else {
                                                    setBusy('No laughs found in this clip to zoom on.');
                                                    setTimeout(() => setBusy(''), 2500);
                                                }
                                            }}
                                        >
                                            ✨ Auto-zoom on laughs
                                        </button>
                                        {(clip.zooms?.length ?? 0) > 0 && <button className="tl-btn" onClick={() => editClip({ zooms: [] })}>Remove all</button>}
                                    </div>
                                    {selZoom && (
                                        <Field label={`Selected zoom strength: ${selZoom.scale.toFixed(2)}×`}>
                                            <input
                                                type="range"
                                                min={1.05}
                                                max={1.8}
                                                step={0.05}
                                                value={selZoom.scale}
                                                onChange={(e) => setClip({ zooms: (clip.zooms ?? []).map((z, i) => (selection?.type === 'zoom' && i === selection.i ? { ...z, scale: +e.target.value } : z)) })}
                                                className="w-full accent-[var(--color-accent)]"
                                            />
                                        </Field>
                                    )}
                                </div>
                                <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3">
                                    <p className="text-sm font-semibold">Jump cuts</p>
                                    <p className="text-xs text-muted">Removes pauses between words so the clip moves faster. Laughs, screams and action stay. Each kept piece becomes its own part in the timeline. Undo with Ctrl+Z.</p>
                                    <div className="flex gap-2">
                                        <button className="tl-btn" onClick={removeSilences}>⏩ Remove silences</button>
                                        {segmentsOf(clip).length > 1 && <button className="tl-btn" onClick={() => editClip({ ...withSegs(clip, [{ ...segmentsOf(clip)[0], start: clip.start, end: clip.end }]), jumpCuts: false })}>Restore everything</button>}
                                    </div>
                                </div>
                                <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3">
                                    <p className="text-sm font-semibold">Transitions at cuts</p>
                                    <p className="text-xs text-muted">
                                        {cutTimes(clip).length
                                            ? `Adds an effect at each of the ${cutTimes(clip).length} cut${cutTimes(clip).length > 1 ? 's' : ''} between parts, so jumps feel deliberate.`
                                            : 'Cut the clip into parts first (the Split button in the timeline, or Remove silences). Every cut then gets this effect.'}
                                    </p>
                                    <Segmented
                                        value={clip.transition?.kind ?? 'none'}
                                        onChange={(v) => editClip({ transition: { kind: v as NonNullable<Clip['transition']>['kind'], sound: clip.transition?.sound ?? null } })}
                                        items={[{ id: 'none', label: 'None' }, { id: 'flash', label: '✦ Flash' }, { id: 'shake', label: '⚡ Shake' }, { id: 'zoom', label: '🔍 Punch zoom' }]}
                                    />
                                    <Field label="Sound at each cut">
                                        <Segmented
                                            value={clip.transition?.sound ?? 'none'}
                                            onChange={(v) => {
                                                const sound = v === 'none' ? null : (v as SfxKind);
                                                if (sound) playSfx(sound, style.sfxVolume ?? 0.8).catch(() => {});
                                                editClip({ transition: { kind: clip.transition?.kind ?? 'none', sound } });
                                            }}
                                            items={[{ id: 'none', label: 'None' }, ...SFX_KINDS.map((k) => ({ id: k.id, label: `${k.icon} ${k.label}` }))]}
                                        />
                                    </Field>
                                </div>
                                <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3">
                                    <Toggle
                                        label="Freeze-frame ending"
                                        hint="Hold the last frame with a line of text"
                                        checked={!!clip.freeze && clip.freeze.seconds > 0}
                                        onChange={(on) => editClip({ freeze: on ? { seconds: clip.freeze?.seconds || 1.5, text: clip.freeze?.text ?? 'He never recovered 💀' } : undefined })}
                                    />
                                    {clip.freeze && clip.freeze.seconds > 0 && (
                                        <>
                                            <input className="input text-sm" value={clip.freeze.text} onChange={(e) => setClip({ freeze: { ...clip.freeze!, text: e.target.value } })} aria-label="Freeze text" />
                                            <Field label={`Length: ${clip.freeze.seconds.toFixed(1)}s`}>
                                                <input type="range" min={0.5} max={5} step={0.5} value={clip.freeze.seconds} onChange={(e) => setClip({ freeze: { ...clip.freeze!, seconds: +e.target.value } })} className="w-full accent-[var(--color-accent)]" />
                                            </Field>
                                        </>
                                    )}
                                </div>
                                <Toggle label="Progress bar" hint="A thin bar at the bottom that fills as the clip plays (all clips)" checked={!!style.progressBar} onChange={(v) => setStyle({ progressBar: v })} />

                                <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3">
                                    <Toggle
                                        label="Sound effects"
                                        hint="Booms on laughs, whooshes on zooms. Drag them in the Audio row."
                                        checked={(clip.sfx?.length ?? 0) > 0}
                                        onChange={(on) => {
                                            if (!on) return editClip({ sfx: [] });
                                            const auto = autoSfx(clip, events);
                                            editClip({ sfx: auto.length ? auto : [{ t: Math.min(clip.end - 0.5, clip.start + 1), kind: 'whoosh' }] });
                                        }}
                                    />
                                    {(clip.sfx?.length ?? 0) > 0 && (
                                        <>
                                            <div className="flex flex-wrap gap-1.5">
                                                {SFX_KINDS.map((k) => (
                                                    <button key={k.id} className="tl-btn" title={`Add a ${k.label} at the playhead`} onClick={() => { playSfx(k.id, style.sfxVolume ?? 0.8); editClip({ sfx: [...(clip.sfx ?? []), { t: Math.max(clip.start, Math.min(clip.end, time)), kind: k.id as SfxKind }].sort((a, b) => a.t - b.t) }); }}>
                                                        {k.icon} + {k.label}
                                                    </button>
                                                ))}
                                            </div>
                                            <Field label={`Effects volume: ${Math.round((style.sfxVolume ?? 0.8) * 100)}%`}>
                                                <input type="range" min={0.1} max={1.5} step={0.05} value={style.sfxVolume ?? 0.8} onChange={(e) => setStyle({ sfxVolume: +e.target.value })} className="w-full accent-[var(--color-accent)]" />
                                            </Field>
                                        </>
                                    )}
                                </div>

                                <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3">
                                    <Toggle
                                        label="Instant replay"
                                        hint="Replays the funniest moment slowed down and zoomed in, after the clip or right after the moment"
                                        checked={!!clip.replay}
                                        onChange={(on) => editClip({ replay: on ? autoReplay(clip, events) : undefined })}
                                    />
                                    {clip.replay && (
                                        <>
                                            <p className="text-xs text-muted">
                                                Replays {(clip.replay.end - clip.replay.start).toFixed(1)}s ({replayLength(clip).toFixed(1)}s slowed down).
                                            </p>
                                            <div className="flex flex-wrap gap-2">
                                                <button className="tl-btn" onClick={() => editClip({ replay: { ...clip.replay!, start: Math.max(clip.start, time - 2.4), end: Math.min(clip.end, time + 0.4) } })}>
                                                    Replay the moment at the playhead
                                                </button>
                                            </div>
                                            <Field label="When">
                                                <Segmented
                                                    value={clip.replay.at ?? 'end'}
                                                    onChange={(v) => editClip({ replay: { ...clip.replay!, at: v as 'end' | 'moment' } })}
                                                    items={[{ id: 'moment', label: '⚡ Right after the moment' }, { id: 'end', label: 'At the end' }]}
                                                />
                                                {clip.replay.at === 'moment' && replayMidpoint(clip) === null && <p className="mt-1 text-xs text-amber-200">The moment is too close to the start or end of the clip, so the replay plays at the end.</p>}
                                            </Field>
                                            <Field label={`Speed: ${Math.round(clip.replay.speed * 100)}%`}>
                                                <input type="range" min={0.5} max={1} step={0.05} value={clip.replay.speed} onChange={(e) => setClip({ replay: { ...clip.replay!, speed: +e.target.value } })} className="w-full accent-[var(--color-accent)]" />
                                            </Field>
                                        </>
                                    )}
                                </div>

                                <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3">
                                    <Toggle
                                        label="Screen shake & flash"
                                        hint="Shakes the frame on the loudest moments (⚡ in the Effects row)"
                                        checked={(clip.shakes?.length ?? 0) > 0}
                                        onChange={(on) => {
                                            if (!on) return editClip({ shakes: [] });
                                            const auto = autoShakes(clip, events);
                                            editClip({ shakes: auto.length ? auto : [{ t: Math.max(clip.start, Math.min(clip.end, time)), kind: 'both' }] });
                                        }}
                                    />
                                    {(clip.shakes?.length ?? 0) > 0 && (
                                        <div className="flex flex-wrap gap-1.5">
                                            <button className="tl-btn" onClick={() => editClip({ shakes: [...(clip.shakes ?? []), { t: time, kind: 'shake' as const }].sort((a, b) => a.t - b.t) })}>⚡ + Shake at playhead</button>
                                            <button className="tl-btn" onClick={() => editClip({ shakes: [...(clip.shakes ?? []), { t: time, kind: 'flash' as const }].sort((a, b) => a.t - b.t) })}>✦ + Flash at playhead</button>
                                        </div>
                                    )}
                                </div>

                                <StickersPanel clip={clip} time={time} selection={selection} setSelection={setSelection} editClip={editClip} setClip={setClip} />
                                <MusicPanel project={project} onChange={onChange} />
                                <PresetsPanel project={project} clip={clip} events={events} words={words} onChange={onChange} />
                            </>
                        )}

                        {tab === 'post' && (
                            <>
                                {clip.subscores && !isMoment(clip) ? (
                                    <div className="flex flex-col gap-1.5">
                                        <Bar label="Hook" value={clip.subscores.hook} />
                                        <Bar label="Flow" value={clip.subscores.flow} />
                                        <Bar label={clip.category === 'Funny' ? 'Funny' : 'Value'} value={clip.subscores.value} />
                                        <Bar label="Shareable" value={clip.subscores.shareability} />
                                    </div>
                                ) : (
                                    isMoment(clip) && <Bar label="Moment strength" value={clip.score} />
                                )}
                                <p className="text-sm text-muted">{clip.reason}</p>
                                <ImprovePanel clip={clip} words={words} duration={project.duration} setClip={editClip} />
                                <Field label="Title ideas (click one to use it)">
                                    <div className="flex flex-col gap-1.5">
                                        {titleIdeas(clip).map((t) => (
                                            <button key={t} onClick={() => setClip({ title: t })} className="rounded-lg bg-white/[0.05] px-3 py-2 text-left text-sm hover:bg-white/10">
                                                {t}
                                            </button>
                                        ))}
                                    </div>
                                </Field>
                                <Field label="Description">
                                    <textarea className="input min-h-20 text-sm" value={clip.description} onChange={(e) => setClip({ description: e.target.value })} />
                                </Field>
                                <Field label="Hashtags">
                                    <HashtagsInput key={clip.id} tags={clip.hashtags} onChange={(hashtags) => setClip({ hashtags })} />
                                </Field>
                                <button
                                    className="btn-ghost"
                                    onClick={() => {
                                        navigator.clipboard
                                            .writeText(uploadText)
                                            .then(() => {
                                                setCopied(true);
                                                setTimeout(() => setCopied(false), 1500);
                                            })
                                            .catch(() => {});
                                    }}
                                >
                                    {copied ? 'Copied' : 'Copy title, description and hashtags'}
                                </button>
                            </>
                        )}

                        {tab === 'thumbnail' && <ThumbnailMaker key={clip.id} video={videoRef.current} clip={clip} style={style} events={events} onSeek={seek} />}

                        {tab === 'export' && (
                            <>
                                <p className="text-sm text-muted">
                                    Final length: <b className="text-white">{outLen.toFixed(1)}s</b>
                                    {clip.freeze?.seconds ? ` + ${clip.freeze.seconds}s freeze` : ''}
                                    {clip.end - clip.start - outLen > 0.05 ? ` (${(clip.end - clip.start - outLen).toFixed(1)}s cut out)` : ''}
                                </p>
                                <Field label="Quality">
                                    <Segmented
                                        value={String(quality)}
                                        onChange={(v) => setExportPrefs({ ...exportPrefs, quality: +v as ExportPrefs['quality'] })}
                                        items={[{ id: '720', label: '720p · fastest' }, { id: '1080', label: '1080p · TikTok' }, { id: '1440', label: '1440p · best for YouTube' }]}
                                    />
                                    <label className="mt-2 flex items-start gap-2 text-xs text-muted">
                                        <input type="checkbox" className="mt-0.5 accent-[var(--color-accent)]" checked={exportPrefs.fps === 60} onChange={(e) => setExportPrefs({ ...exportPrefs, fps: e.target.checked ? 60 : 30 })} />
                                        <span>
                                            <b className="text-white">Smooth 60 fps</b> for 60 fps recordings (gameplay looks smoother; takes about twice as long)
                                        </span>
                                    </label>
                                </Field>
                                {renderError && <p className="rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-200">{renderError}</p>}
                                <ExportChecks clip={clip} style={style} words={words} brand={brand} />
                                <button className="btn-accent" disabled={!video || !!myActive} onClick={exportClip}>
                                    {rendering !== null ? `Rendering… ${Math.round(rendering * 100)}%` : myActive ? `Waiting in queue (${ahead} ahead)…` : 'Export MP4'}
                                </button>
                                {myActive && <p className="text-xs text-muted">You can keep editing or open other clips while it renders. The file downloads when it’s done.</p>}
                                <button className="btn-ghost" onClick={() => saveBlob(new Blob([buildSrt(words, clip, style, project.speakers, teaserLength(clip))], { type: 'text/plain' }), `${safeName(clip.title)}.srt`)}>
                                    Download captions (.srt)
                                </button>
                                <button className="btn-ghost" onClick={() => saveBlob(new Blob([transcriptText(words, clip)], { type: 'text/plain' }), `${safeName(clip.title)} transcript.txt`)}>
                                    Download transcript (.txt)
                                </button>
                                {project.options.captionsOnly && <p className="text-xs text-muted">The .srt file can be uploaded to YouTube as subtitles, so viewers can switch them on and off. The MP4 has the captions burned in.</p>}
                                <details className="rounded-xl bg-white/[0.04] p-3 text-xs text-muted">
                                    <summary className="cursor-pointer font-semibold text-white">Upload tips for the best quality</summary>
                                    <ul className="mt-2 list-disc space-y-1 pl-4">
                                        <li>The video is made in high quality on purpose (big file): TikTok and YouTube always compress uploads again, and more detail survives that.</li>
                                        <li><b className="text-white">YouTube Shorts:</b> export at <b className="text-white">1440p</b>. YouTube gives higher-resolution uploads better compression, so they look sharper even on phones.</li>
                                        <li><b className="text-white">TikTok:</b> export at <b className="text-white">1080p</b>. In the TikTok app, turn on high-quality uploads (Settings → Data saver / Upload quality, depending on version), or upload from a computer.</li>
                                        <li>Upload the exported file directly. Sending it through WhatsApp, Instagram DMs or Telegram first shrinks it.</li>
                                        <li>Choose 60 fps only if your recording is 60 fps.</li>
                                    </ul>
                                </details>
                                <p className="text-xs text-muted">Rendering runs on your device and uses several processor cores. Long or very high-resolution recordings take longer; the bar shows real progress.</p>
                            </>
                        )}
                    </div>
                </section>
            </div>

            <div className="ed-timeline">
            {selCaption && selection?.type === 'caption' && (
                <div className="tl-capedit">
                <CaptionEditor
                    key={`${selection.i}-${selCaption[0].index}`}
                    text={selCaption.map((w) => project.transcript?.words[w.index]?.text ?? w.text).join(' ')}
                    onSave={(t) => editCaption(selection.i, t)}
                    onClose={() => setSelection(null)}
                />
                </div>
            )}
            {selection?.type === 'look' && clip.looks?.[selection.i] && (
                <LookBar
                    look={clip.looks[selection.i]}
                    onChange={(patch, step) => (step ? editClip : setClip)({ looks: clip.looks!.map((l, i) => (i === selection.i ? { ...l, ...patch } : l)) })}
                    onWhole={() => {
                        const kept = keptSegments(clip);
                        editClip({ looks: clip.looks!.map((l, i) => (i === selection.i ? { ...l, start: kept[0].start, end: kept[kept.length - 1].end } : l)) });
                    }}
                    onRemove={() => {
                        editClip({ looks: clip.looks!.filter((_, i) => i !== selection.i) });
                        setSelection(null);
                    }}
                    onClose={() => setSelection(null)}
                />
            )}
            <Timeline
                ref={timelineRef}
                clip={clip}
                style={style}
                duration={project.duration}
                playing={playing}
                groups={groups}
                energy={project.transcript?.energy}
                events={events}
                bleeps={bleeps}
                thumbs={thumbs}
                hasMusic={!!project.music}
                selection={selection}
                setSelection={tl.select}
                onMoveCaption={tl.moveCaption}
                aspect={project.width && project.height ? project.width / project.height : 16 / 9}
                onSeekOut={tl.seekOut}
                onTogglePlay={tl.togglePlay}
                onPlay={tl.play}
                onPause={tl.pause}
                onBeginEdit={tl.beginEdit}
                onUpdate={tl.update}
                onUndo={tl.undo}
                onRedo={tl.redo}
                canUndo={historyLen > 0}
                canRedo={futureLen > 0}
            />
            </div>

        </div>
    );
}

/** Fix misheard words across the whole video: find & replace, or a list of fixes from a Claude chat. */
function FixWords({ project, onChange }: { project: Project; onChange: (p: Project) => void }) {
    const [find, setFind] = useState('');
    const [replace, setReplace] = useState('');
    const [msg, setMsg] = useState('');
    const [open, setOpen] = useState(false);
    const [hint, setHint] = useState('');
    const [answer, setAnswer] = useState('');
    const words = project.transcript?.words ?? [];
    const prompts = useMemo(() => (open ? fixPrompts(words, hint) : []), [open, words, hint]);
    const [vocab, setVocab] = useState(project.options.vocab ?? '');

    function fixNames() {
        if (!project.transcript) return;
        const r = applyVocab(project.transcript.words, parseVocab(vocab));
        try {
            localStorage.setItem('clipsmith.vocab', vocab);
        } catch {
            /* not important */
        }
        // kept with the project, so redoing the captions fixes them again
        onChange({ ...project, options: { ...project.options, vocab }, transcript: { ...project.transcript, words: r.words } });
        setMsg(r.fixed ? `Fixed ${r.fixed} place${r.fixed > 1 ? 's' : ''}.` : 'Nothing to fix: no caption sounds like these words, or they are already right.');
    }

    function apply(pairs: { wrong: string; right: string }[]) {
        if (!project.transcript) return;
        let ws = project.transcript.words;
        let total = 0;
        for (const p of pairs) {
            const r = replacePhrase(ws, p.wrong, p.right);
            ws = r.words;
            total += r.count;
        }
        onChange({ ...project, transcript: { ...project.transcript, words: ws } });
        setMsg(total ? `Fixed ${total} place${total > 1 ? 's' : ''}.` : 'Not found in the captions.');
    }

    return (
        <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3">
            <p className="text-sm font-semibold">Fix caption words</p>
            <p className="text-xs text-muted">Fix a misheard word or phrase everywhere in this video at once.</p>
            <div className="flex flex-col gap-1.5 rounded-lg bg-white/[0.03] p-2" data-vocab-panel>
                <span className="text-xs font-semibold">Names and words in this video</span>
                <textarea className="input h-14 text-sm" value={vocab} onChange={(e) => setVocab(e.target.value)} placeholder="e.g. Burnt Peanut, Lambo, Los Santos" aria-label="Names and words" />
                <div className="flex items-center gap-2">
                    <button className="tl-btn" disabled={!parseVocab(vocab).length} onClick={fixNames}>Fix these names in the captions</button>
                    <span className="text-xs text-muted">Words that sound like them get the right spelling, in every clip.</span>
                </div>
            </div>
            <div className="flex flex-wrap gap-2">
                <input className="input min-w-0 flex-1 !py-1.5 text-sm" placeholder="Wrong, e.g. label key" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Find" />
                <input className="input min-w-0 flex-1 !py-1.5 text-sm" placeholder="Right, e.g. Lambo key" value={replace} onChange={(e) => setReplace(e.target.value)} aria-label="Replace with" />
                <button className="tl-btn" disabled={!find.trim()} onClick={() => apply([{ wrong: find, right: replace }])}>Replace everywhere</button>
            </div>
            <button className="self-start text-xs font-semibold text-accent" onClick={() => setOpen(!open)}>
                {open ? '▾' : '▸'} Let Claude find misheard names and slang (free)
            </button>
            {open && (
                <div className="flex flex-col gap-2 text-xs">
                    <input className="input !py-1.5 text-sm" placeholder="Optional: who's in it, what game, special names…" value={hint} onChange={(e) => setHint(e.target.value)} />
                    <div className="flex flex-wrap items-center gap-2">
                        <span>1.</span>
                        {prompts.map((prompt, i) => (
                            <button key={i} className="tl-btn" onClick={() => navigator.clipboard.writeText(prompt).then(() => setMsg('Prompt copied. Paste it into a new Claude chat.')).catch(() => setMsg('Copying failed.'))}>
                                {prompts.length > 1 ? `Copy prompt ${i + 1} of ${prompts.length}` : 'Copy prompt'}
                            </button>
                        ))}
                        <span className="text-muted">2. Paste it into a new chat at claude.ai and send. 3. Paste the answer below.{prompts.length > 1 ? ' This video is long, so do each prompt in its own chat, one after another.' : ''}</span>
                    </div>
                    <textarea className="input h-20 font-mono text-xs" value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder='[{"wrong":"label key","right":"Lambo key"}]' aria-label="Claude's fixes" />
                    <button
                        className="tl-btn self-start"
                        disabled={!answer.trim()}
                        onClick={() => {
                            try {
                                apply(parseFixes(answer));
                                setAnswer('');
                            } catch (e) {
                                setMsg((e as Error).message);
                            }
                        }}
                    >
                        Apply all fixes
                    </button>
                </div>
            )}
            {msg && <p className="text-xs text-accent">{msg}</p>}
        </div>
    );
}

function CaptionEditor({ text, onSave, onClose }: { text: string; onSave: (t: string) => void; onClose: () => void }) {
    const [value, setValue] = useState(text);
    return (
        <div className="panel flex items-center gap-2 p-2">
            <span className="hidden pl-2 text-sm font-semibold whitespace-nowrap sm:block">Edit caption</span>
            <input
                autoFocus
                className="input !w-0 min-w-0 grow !py-2 text-sm"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                        onSave(value);
                        onClose();
                    }
                    if (e.key === 'Escape') onClose();
                }}
            />
            <button className="btn-accent !py-2 text-sm" onClick={() => { onSave(value); onClose(); }}>Save</button>
            <button className="btn-ghost !py-2" onClick={onClose}>Cancel</button>
        </div>
    );
}

/** Drag a box over the facecam on a still frame of the video. */
function FacecamPicker({ video, facecam, onChange }: { video: HTMLVideoElement | null; facecam: { x: number; y: number; w: number; h: number }; onChange: (r: { x: number; y: number; w: number; h: number }) => void }) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const boxRef = useRef<HTMLDivElement>(null);
    const drag = useRef<null | { mode: 'move' | 'size'; sx: number; sy: number; orig: typeof facecam }>(null);

    useEffect(() => {
        const draw = () => {
            const c = canvasRef.current;
            if (c && video && video.videoWidth) c.getContext('2d')!.drawImage(video, 0, 0, c.width, c.height);
        };
        draw();
        const id = setInterval(draw, 500);
        return () => clearInterval(id);
    }, [video]);

    const ar = video?.videoWidth ? video.videoWidth / video.videoHeight : 16 / 9;
    const onMove = (e: React.PointerEvent) => {
        const d = drag.current;
        const host = boxRef.current?.parentElement;
        if (!d || !host) return;
        const r = host.getBoundingClientRect();
        const dx = (e.clientX - d.sx) / r.width;
        const dy = (e.clientY - d.sy) / r.height;
        const o = d.orig;
        if (d.mode === 'move') onChange({ ...o, x: Math.min(1 - o.w, Math.max(0, o.x + dx)), y: Math.min(1 - o.h, Math.max(0, o.y + dy)) });
        else onChange({ ...o, w: Math.min(1 - o.x, Math.max(0.05, o.w + dx)), h: Math.min(1 - o.y, Math.max(0.05, o.h + dy)) });
    };
    const start = (mode: 'move' | 'size') => (e: React.PointerEvent) => {
        e.stopPropagation();
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        drag.current = { mode, sx: e.clientX, sy: e.clientY, orig: facecam };
    };
    return (
        <div className="flex flex-col gap-1">
            <span className="text-sm font-semibold text-muted">Drag the box over the facecam</span>
            <div className="relative w-full overflow-hidden rounded-lg bg-black" style={{ aspectRatio: String(ar) }} onPointerMove={onMove} onPointerUp={() => (drag.current = null)}>
                <canvas ref={canvasRef} width={480} height={Math.round(480 / ar)} className="absolute inset-0 h-full w-full" />
                <div
                    ref={boxRef}
                    onPointerDown={start('move')}
                    className="absolute cursor-move border-2 border-accent bg-accent/15"
                    style={{ left: `${facecam.x * 100}%`, top: `${facecam.y * 100}%`, width: `${facecam.w * 100}%`, height: `${facecam.h * 100}%` }}
                >
                    <span className="absolute top-0 left-0 bg-accent px-1 text-[10px] font-bold text-ink">FACECAM</span>
                    <span onPointerDown={start('size')} className="absolute -right-1.5 -bottom-1.5 size-4 cursor-nwse-resize rounded-sm bg-accent" />
                </div>
            </div>
        </div>
    );
}

/** Makes a cover image from a frame of the clip with big text. */
function ThumbnailMaker({ video, clip, style, events, onSeek }: { video: HTMLVideoElement | null; clip: Clip; style: StyleSettings; events: { start: number; type: string }[]; onSeek: (t: number) => void }) {
    const [format, setFormat] = useState<'16:9' | '9:16'>('16:9');
    const [text, setText] = useState(clip.title.toUpperCase());
    const [color, setColor] = useState(style.highlight);
    const [pos, setPos] = useState<'top' | 'bottom'>('bottom');
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const W = format === '16:9' ? 1280 : 1080;
    const H = format === '16:9' ? 720 : 1920;

    useEffect(() => {
        const draw = () => {
            const c = canvasRef.current;
            if (!c || !video || video.readyState < 2) return; // still jumping: keep the picture that is there
            const ctx = c.getContext('2d')!;
            if (format === '9:16') drawVideoLayer(ctx, video, video.currentTime, clip, { ...style, aspect: '9:16' as Aspect });
            else {
                ctx.fillStyle = '#000';
                ctx.fillRect(0, 0, W, H);
                if (video.videoWidth) {
                    const s = Math.max(W / video.videoWidth, H / video.videoHeight);
                    ctx.drawImage(video, (W - video.videoWidth * s) / 2, (H - video.videoHeight * s) / 2, video.videoWidth * s, video.videoHeight * s);
                }
            }
            const g = ctx.createLinearGradient(0, pos === 'bottom' ? H * 0.45 : H * 0.55, 0, pos === 'bottom' ? H : 0);
            g.addColorStop(0, 'rgba(0,0,0,0)');
            g.addColorStop(1, 'rgba(0,0,0,0.75)');
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, W, H);
            const size = format === '16:9' ? 96 : 120;
            ctx.font = `${size}px ${TITLE_FONT.css}, 'Arial Black', sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.lineJoin = 'round';
            const lines = wrap(ctx, text, W * 0.88).slice(0, 3);
            const lh = size * 1.08;
            const blockH = lines.length * lh;
            let y = pos === 'bottom' ? H - blockH - H * 0.06 + lh / 2 : H * 0.07 + lh / 2;
            lines.forEach((l, i) => {
                ctx.strokeStyle = '#000';
                ctx.lineWidth = size * 0.22;
                ctx.strokeText(l, W / 2, y);
                ctx.fillStyle = i === lines.length - 1 ? color : '#fff';
                ctx.fillText(l, W / 2, y);
                y += lh;
            });
            void roundRect;
        };
        draw();
        const id = setInterval(draw, 300);
        return () => clearInterval(id);
    }, [video, format, text, color, pos, clip, style]);

    const funniest = events.filter((e) => e.type === 'reaction' && e.start > clip.start && e.start < clip.end)[0];
    return (
        <>
            <div className="flex flex-wrap gap-2">
                <Segmented value={format} onChange={(v) => setFormat(v as '16:9' | '9:16')} items={[{ id: '16:9', label: 'Video thumbnail 16:9' }, { id: '9:16', label: 'Short cover 9:16' }]} />
            </div>
            <canvas ref={canvasRef} width={W} height={H} className="mx-auto w-full max-w-md rounded-lg border border-white/10" style={{ maxHeight: 420, width: 'auto', maxWidth: '100%' }} />
            <p className="text-xs text-muted">The picture uses the frame at the playhead. Move it in the timeline, or:</p>
            <div className="flex flex-wrap gap-2">
                {funniest && <button className="tl-btn" onClick={() => onSeek(Math.max(clip.start, funniest.start - 0.3))}>😂 Jump to the funniest frame</button>}
                <button className="tl-btn" onClick={() => onSeek(clip.start + (clip.end - clip.start) / 2)}>Middle of the clip</button>
            </div>
            <Field label="Text">
                <input className="input text-sm" value={text} onChange={(e) => setText(e.target.value)} />
            </Field>
            <div className="flex flex-wrap items-center gap-3">
                <Segmented value={pos} onChange={(v) => setPos(v as 'top' | 'bottom')} items={[{ id: 'top', label: 'Text top' }, { id: 'bottom', label: 'Text bottom' }]} />
                <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="size-8 cursor-pointer bg-transparent" aria-label="Last line colour" />
            </div>
            <button
                className="btn-accent"
                onClick={() => canvasRef.current?.toBlob((b) => b && saveBlob(b, `${safeName(clip.title)} thumbnail.png`), 'image/png')}
            >
                Download thumbnail (PNG)
            </button>
        </>
    );
}

/** What you type stays exactly as typed (spaces too); the clip gets the separate tags. */
function HashtagsInput({ tags, onChange }: { tags: string[]; onChange: (tags: string[]) => void }) {
    const [text, setText] = useState(tags.join(' '));
    const split = (s: string) => s.split(/[\s,]+/).filter(Boolean);
    // changed somewhere else (Undo, Claude's suggestion): show that
    const shown = split(text).join(' ') === tags.join(' ') ? text : tags.join(' ');
    return <input className="input text-sm" aria-label="Hashtags" value={shown} onChange={(e) => { setText(e.target.value); onChange(split(e.target.value)); }} />;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="flex flex-col gap-2">
            <span className="text-sm font-semibold text-muted">{label}</span>
            {children}
        </div>
    );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
    return (
        <label className="flex cursor-pointer items-start justify-between gap-3">
            <span className="min-w-0">
                <span className="block text-sm font-semibold">{label}</span>
                <span className="block truncate text-xs text-muted">{hint}</span>
            </span>
            <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-1 size-5 shrink-0 accent-[var(--color-accent)]" />
        </label>
    );
}

// ---------- optional effect panels ----------

function StickersPanel({
    clip,
    time,
    selection,
    setSelection,
    editClip,
    setClip
}: {
    clip: Clip;
    time: number;
    selection: Selection;
    setSelection: (s: Selection) => void;
    editClip: (p: Partial<Clip>) => void;
    setClip: (p: Partial<Clip>) => void;
}) {
    const list = clip.stickers ?? [];
    const update = (i: number, patch: Partial<NonNullable<Clip['stickers']>[number]>) => setClip({ stickers: list.map((s, k) => (k === i ? { ...s, ...patch } : s)) });
    return (
        <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3">
            <div className="flex items-center justify-between gap-2">
                <span>
                    <span className="block text-sm font-semibold">Text stickers</span>
                    <span className="block text-xs text-muted">Text anywhere on the video. Drag it on the preview to move it.</span>
                </span>
                <button
                    className="tl-btn"
                    onClick={() => {
                        const st = { id: `st${Date.now().toString(36)}`, text: '😂 NO WAY', start: Math.max(clip.start, Math.min(time, clip.end - 1)), end: Math.min(clip.end, Math.max(clip.start, time) + 2.5), x: 0.5, y: 0.3, size: 0.07, color: '#ffffff', box: false };
                        editClip({ stickers: [...list, st] });
                        setSelection({ type: 'sticker', i: list.length });
                    }}
                >
                    + Add text
                </button>
            </div>
            {list.map((st, i) => (
                <div key={st.id} className={`flex flex-col gap-2 rounded-lg p-2 ${selection?.type === 'sticker' && selection.i === i ? 'bg-accent/10 ring-1 ring-accent' : 'bg-white/[0.03]'}`} onClick={() => setSelection({ type: 'sticker', i })}>
                    <div className="flex gap-2">
                        <input className="input min-w-0 flex-1 !py-1.5 text-sm" value={st.text} onChange={(e) => update(i, { text: e.target.value })} aria-label="Sticker text" />
                        <input type="color" value={st.color} onChange={(e) => update(i, { color: e.target.value })} className="size-8 cursor-pointer bg-transparent" aria-label="Sticker colour" />
                        <button className="tl-btn" onClick={(e) => { e.stopPropagation(); editClip({ stickers: list.filter((_, k) => k !== i) }); setSelection(null); }} aria-label="Delete sticker">🗑</button>
                    </div>
                    <div className="flex items-center gap-3 text-xs text-muted">
                        <span>Size</span>
                        <input type="range" min={0.03} max={0.16} step={0.005} value={st.size} onChange={(e) => update(i, { size: +e.target.value })} className="flex-1 accent-[var(--color-accent)]" />
                        <label className="flex items-center gap-1"><input type="checkbox" checked={st.box} onChange={(e) => update(i, { box: e.target.checked })} className="accent-[var(--color-accent)]" /> White box</label>
                    </div>
                </div>
            ))}
        </div>
    );
}

function MusicPanel({ project, onChange }: { project: Project; onChange: (p: Project) => void }) {
    const m = project.music;
    return (
        <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3">
            <div className="flex items-center justify-between gap-2">
                <span>
                    <span className="block text-sm font-semibold">Background music</span>
                    <span className="block text-xs text-muted">Use your own music file (all clips in this project). Only use music you have the rights to.</span>
                </span>
                <label className="tl-btn cursor-pointer">
                    {m ? 'Change' : '+ Add music'}
                    <input
                        type="file"
                        accept="audio/*"
                        className="sr-only"
                        onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) onChange({ ...project, music: { name: f.name, blob: f, volume: m?.volume ?? 0.25, duck: m?.duck ?? true } });
                        }}
                    />
                </label>
            </div>
            {m && (
                <>
                    <p className="truncate text-xs">🎵 {m.name}</p>
                    <div className="flex items-center gap-3 text-xs text-muted">
                        <span>Volume</span>
                        <input type="range" min={0.05} max={1} step={0.05} value={m.volume} onChange={(e) => onChange({ ...project, music: { ...m, volume: +e.target.value } })} className="flex-1 accent-[var(--color-accent)]" />
                        <span className="w-8 tabular-nums">{Math.round(m.volume * 100)}%</span>
                    </div>
                    <div className="flex items-center justify-between text-xs">
                        <label className="flex items-center gap-2"><input type="checkbox" checked={m.duck} onChange={(e) => onChange({ ...project, music: { ...m, duck: e.target.checked } })} className="accent-[var(--color-accent)]" /> Quieter while people talk</label>
                        <button className="text-muted hover:text-red-300" onClick={() => onChange({ ...project, music: undefined })}>Remove</button>
                    </div>
                </>
            )}
        </div>
    );
}

function PresetsPanel({ project, clip, events, words, onChange }: { project: Project; clip: Clip; events: Parameters<typeof autoSfx>[1]; words: Word[]; onChange: (p: Project) => void }) {
    const [presets, setPresets] = useState<Preset[]>(() => loadPresets());
    const [name, setName] = useState('');
    const [msg, setMsg] = useState('');
    const flash = (m: string) => {
        setMsg(m);
        setTimeout(() => setMsg(''), 2500);
    };
    return (
        <div className="flex flex-col gap-2 rounded-xl border border-accent/30 bg-accent/5 p-3">
            <p className="text-sm font-semibold">Apply to every clip</p>
            <button
                className="tl-btn self-start"
                onClick={() => {
                    const fx = currentFx(clip);
                    onChange({ ...project, clips: project.clips.map((c) => (c.id === clip.id ? c : applyFx(c, fx, events, words))) });
                    flash(`Applied this clip's effects to ${project.clips.length - 1} other clip${project.clips.length === 2 ? '' : 's'}.`);
                }}
            >
                ✨ Use this clip’s effects on all clips
            </button>
            <p className="text-xs text-muted">Copies which effects are switched on (title, freeze, sound effects, shakes, replay, zooms on laughs, jump cuts). Each clip gets its own auto-placed version.</p>
            <p className="mt-1 text-sm font-semibold">Presets</p>
            <div className="flex gap-2">
                <input className="input min-w-0 flex-1 !py-1.5 text-sm" placeholder="Name, e.g. My gaming style" value={name} onChange={(e) => setName(e.target.value)} />
                <button
                    className="tl-btn"
                    disabled={!name.trim()}
                    onClick={() => {
                        const next = [...presets.filter((p) => p.name !== name.trim()), { name: name.trim(), style: lookOf(project.style), fx: currentFx(clip) }];
                        setPresets(next);
                        savePresets(next);
                        setName('');
                        flash('Preset saved.');
                    }}
                >
                    Save look
                </button>
            </div>
            {presets.map((p) => (
                <div key={p.name} className="flex items-center gap-2 text-sm">
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    <button
                        className="tl-btn"
                        onClick={() => {
                            onChange({ ...project, style: { ...project.style, ...p.style, facecam: project.style.facecam ?? p.style.facecam }, clips: project.clips.map((c) => applyFx(c, p.fx, events, words)) });
                            flash(`Applied “${p.name}” to all clips.`);
                        }}
                    >
                        Apply to all clips
                    </button>
                    <button
                        className="text-xs text-muted hover:text-red-300"
                        onClick={() => {
                            const next = presets.filter((x) => x.name !== p.name);
                            setPresets(next);
                            savePresets(next);
                        }}
                    >
                        Delete
                    </button>
                </div>
            ))}
            {msg && <p className="text-xs text-accent">{msg}</p>}
        </div>
    );
}

/** Translated captions via a free Claude chat. */
function TranslatePanel({ clip, groups, style, setStyle, setClip }: { clip: Clip; groups: { text: string; start: number; end: number }[][]; style: StyleSettings; setStyle: (p: Partial<StyleSettings>) => void; setClip: (p: Partial<Clip>) => void }) {
    const [lang, setLang] = useState(clip.translation?.language ?? 'Spanish');
    const [answer, setAnswer] = useState('');
    const [msg, setMsg] = useState('');
    const [open, setOpen] = useState(!!clip.translation);
    const times = groups.map((g, i) => ({ start: g[0].start, end: groups[i + 1] ? Math.min(groups[i + 1][0].start, g[g.length - 1].end + 0.6) : g[g.length - 1].end + 0.4 }));
    const lines = groups.map((g) => g.map((w) => w.text).join(' '));
    const prompt = `Translate these video captions into ${lang}. Keep the meaning, slang and jokes natural for viewers who speak ${lang}, and keep each line short like the original. There are ${lines.length} lines; reply with ONLY a JSON array of exactly ${lines.length} strings, in the same order.\n\n${lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}`;
    return (
        <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3">
            <button className="flex items-center justify-between text-left" onClick={() => setOpen(!open)}>
                <span>
                    <span className="block text-sm font-semibold">Translated captions</span>
                    <span className="block text-xs text-muted">{clip.translation ? `${clip.translation.language} captions added` : 'Reach viewers in other languages (free, via Claude chat)'}</span>
                </span>
                <span className="text-muted">{open ? '▾' : '▸'}</span>
            </button>
            {open && (
                <>
                    {clip.translation && (
                        <Segmented value={style.captionLang ?? 'original'} onChange={(v) => setStyle({ captionLang: v as StyleSettings['captionLang'] })} items={[{ id: 'original', label: 'Original' }, { id: 'translated', label: clip.translation.language }, { id: 'both', label: 'Both' }]} />
                    )}
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                        <input className="input !w-36 !py-1.5 text-sm" value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Language" />
                        <button className="tl-btn" onClick={() => navigator.clipboard.writeText(prompt).then(() => setMsg('Prompt copied. Paste it into a new Claude chat.')).catch(() => setMsg('Copying failed.'))}>
                            1. Copy prompt
                        </button>
                        <span className="text-muted">2. Paste into claude.ai · 3. Paste the answer:</span>
                    </div>
                    <textarea className="input h-16 font-mono text-xs" value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder='["...", "..."]' aria-label="Translated lines" />
                    <div className="flex gap-2">
                        <button
                            className="tl-btn"
                            disabled={!answer.trim()}
                            onClick={() => {
                                try {
                                    const arr = readTexts(answer);
                                    if (!arr) throw new Error();
                                    setClip({ translation: { language: lang, lines: times.map((t, i) => ({ ...t, text: String(arr[i] ?? '') })).filter((l) => l.text.trim()) } });
                                    setStyle({ captionLang: style.captionLang && style.captionLang !== 'original' ? style.captionLang : 'both' });
                                    setAnswer('');
                                    setMsg(arr.length === lines.length ? 'Translation added.' : `Added, but Claude returned ${arr.length} lines for ${lines.length}; check the timing.`);
                                } catch {
                                    setMsg('That answer could not be read. Copy Claude’s whole answer including [ and ].');
                                }
                            }}
                        >
                            Add translation
                        </button>
                        {clip.translation && <button className="text-xs text-muted hover:text-red-300" onClick={() => setClip({ translation: undefined })}>Remove</button>}
                    </div>
                    {msg && <p className="text-xs text-accent">{msg}</p>}
                </>
            )}
        </div>
    );
}

/** Ask a free Claude chat to improve this one clip (trim points, title, hook, hashtags). */
function ImprovePanel({ clip, words, duration, setClip }: { clip: Clip; words: Word[]; duration: number; setClip: (p: Partial<Clip>) => void }) {
    const [answer, setAnswer] = useState('');
    const [msg, setMsg] = useState('');
    const ctx = words.filter((w) => w.end > clip.start - 30 && w.start < clip.end + 15);
    const lines: string[] = [];
    for (let i = 0; i < ctx.length; i += 10) {
        const part = ctx.slice(i, i + 10);
        lines.push(`[${part[0].start.toFixed(1)}] ${part.map((w) => w.text).join(' ')}`);
    }
    const prompt = `You are a top short-form video editor. Improve this clip for YouTube Shorts / TikTok so a stranger watches it to the end and laughs or shares it.

Current clip: ${clip.start.toFixed(1)}s to ${clip.end.toFixed(1)}s, title "${clip.title}".

Transcript around it (times in seconds):
${lines.join('\n')}

Pick the best start and end (start right at the hook or setup, end right after the payoff or laugh), and write a better title, the hook line, a short description, hashtags, 3-6 keywords (single spoken words), 2-4 emoji tied to spoken words, and 3 alternative titles.
Reply with ONLY a JSON object like:
{"start":12.3,"end":41.0,"title":"...","hook":"...","description":"...","hashtags":["..."],"keywords":["..."],"emojis":[{"word":"...","emoji":"😂"}],"altTitles":["...","...","..."]}`;
    return (
        <div className="flex flex-col gap-2 rounded-xl border border-accent/30 bg-accent/5 p-3">
            <p className="text-sm font-semibold">Improve this clip with Claude (free)</p>
            <p className="text-xs text-muted">Better trim points, title, hook and hashtags for just this clip.</p>
            <div className="flex flex-wrap items-center gap-2 text-xs">
                <button className="tl-btn" onClick={() => navigator.clipboard.writeText(prompt).then(() => setMsg('Prompt copied. Paste it into a new Claude chat.')).catch(() => setMsg('Copying failed.'))}>1. Copy prompt</button>
                <span className="text-muted">2. Paste into claude.ai · 3. Paste the answer:</span>
            </div>
            <textarea className="input h-16 font-mono text-xs" value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder='{"start": 12.3, "end": 41.0, "title": "..."}' aria-label="Claude's suggestion" />
            <button
                className="tl-btn self-start"
                disabled={!answer.trim()}
                onClick={() => {
                    try {
                        const o = readObjects(answer, (x) => ['start', 'title', 'hook', 'description'].some((k) => k in x))[0];
                        if (!o) throw new Error();
                        const patch: Partial<Clip> = {};
                        const from = readTime(o.start);
                        const to = readTime(o.end);
                        if (from !== null && to !== null && Math.min(duration, to) - Math.max(0, from) >= 3) Object.assign(patch, trimTo(clip, Math.max(0, from), Math.min(duration, to)));
                        for (const k of ['title', 'hook', 'description'] as const) if (typeof o[k] === 'string') patch[k] = o[k];
                        for (const k of ['hashtags', 'keywords', 'altTitles'] as const) if (Array.isArray(o[k])) patch[k] = o[k].map(String);
                        if (Array.isArray(o.emojis)) patch.emojis = o.emojis.filter((e: any) => e?.word && e?.emoji).map((e: any) => ({ word: String(e.word), emoji: String(e.emoji) }));
                        setClip(patch);
                        setAnswer('');
                        setMsg('Clip improved.');
                    } catch {
                        setMsg('That answer could not be read. Copy Claude’s whole answer including { and }.');
                    }
                }}
            >
                Apply
            </button>
            {msg && <p className="text-xs text-accent">{msg}</p>}
        </div>
    );
}

/** Layout settings for the parts selected in the timeline. */
function PartInspector({ clip, style, selection, editClip, setClip }: { clip: Clip; style: StyleSettings; selection: Selection; editClip: (p: Partial<Clip>) => void; setClip: (p: Partial<Clip>) => void }) {
    const segs = segmentsOf(clip);
    const ids = selection?.type === 'segs' ? selection.ids : [];
    const sel = segs.filter((s) => ids.includes(s.id));
    if (!sel.length)
        return (
            <div className="ed-card ed-hint">
                <Layers size={16} className="shrink-0 text-accent" />
                <p>
                    <b>Different layout for each moment:</b> cut the video with the <b>Split</b> button in the timeline (or <kbd>Ctrl+K</kbd>), then click a part to give it its own layout, like facecam + gameplay for one moment and full screen for the next.
                </p>
            </div>
        );
    const first = sel[0];
    const same = sel.every((s) => s.layout === first.layout);
    const current = same ? first.layout ?? 'default' : '';
    const effective = same ? first.layout ?? style.layout : null;
    const crop = first.cropX ?? style.cropX;
    const update = (patch: (s: (typeof segs)[number]) => (typeof segs)[number], undoable = true) => {
        const next = withSegs(clip, segs.map((s) => (ids.includes(s.id) ? patch(s) : s)));
        undoable ? editClip(next) : setClip(next);
    };
    const len = sel.reduce((a, s) => a + s.end - s.start, 0);
    return (
        <div className="ed-card ed-card-accent">
            <div className="flex items-center justify-between">
                <p className="flex items-center gap-2 text-sm font-semibold">
                    <Layers size={15} className="text-accent" />
                    {sel.length > 1 ? `Layout for ${sel.length} selected parts` : `Layout for part ${segs.indexOf(first) + 1} only`}
                </p>
                <span className="font-mono text-xs text-white/45">{len.toFixed(1)}s</span>
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {LAYOUTS.map((l) => (
                    <button key={l.id} className={`ed-choice ${current === l.id ? 'ed-choice-on' : ''}`} onClick={() => update((s) => ({ ...s, layout: l.id === 'default' ? undefined : l.id }))}>
                        <LayoutGlyph id={l.id === 'default' ? style.layout : l.id} />
                        <span>
                            {l.label}
                            {l.id === 'default' && <small className="block text-white/40">now: {LAYOUTS.find((x) => x.id === style.layout)?.label}</small>}
                        </span>
                    </button>
                ))}
            </div>
            {effective && hasPosition(effective) && (
                <Field label={effective === 'manual' ? 'Position for this part' : 'Gameplay position for this part'}>
                    <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={crop}
                        onChange={(e) => update((s) => ({ ...s, cropX: +e.target.value }), false)}
                        className="w-full accent-[var(--color-accent)]"
                    />
                </Field>
            )}
            {effective && hasCamSize(effective) && (
                <Field label={`Facecam ${effective === 'side' ? 'width' : 'height'} for this part: ${Math.round((first.splitRatio ?? style.splitRatio ?? 0.4) * 100)}%${first.splitRatio === undefined ? ' (same as the clip)' : ''}`}>
                    <input
                        type="range"
                        min={0.25}
                        max={0.55}
                        step={0.01}
                        value={first.splitRatio ?? style.splitRatio ?? 0.4}
                        onChange={(e) => update((s) => ({ ...s, splitRatio: +e.target.value }), false)}
                        className="w-full accent-[var(--color-accent)]"
                    />
                    {sel.some((s) => s.splitRatio !== undefined) && (
                        <button className="mt-1 text-xs text-muted hover:text-white" onClick={() => update((s) => ({ ...s, splitRatio: undefined }))}>
                            Use the clip’s facecam height
                        </button>
                    )}
                </Field>
            )}
            {effective && hasFacecam(effective) && !style.facecam && <p className="text-xs text-amber-200">Set the facecam box below so this part knows where your face is.</p>}
            <p className="text-xs text-white/45">Tip: shift-click parts to select several. Right-click a part for the same options.</p>
        </div>
    );
}

/** All layouts as small pictures. */
const LAYOUT_CHOICES: { id: Layout; label: string }[] = [
    { id: 'auto', label: 'Follow face' },
    { id: 'split', label: 'Facecam' },
    { id: 'pip', label: 'PiP' },
    { id: 'manual', label: 'Fixed' },
    { id: 'fit', label: 'Fit' },
    { id: 'below', label: 'Cam below' },
    { id: 'card', label: 'Whole game' },
    { id: 'react', label: 'Reaction' },
    { id: 'side', label: 'Side by side' },
    { id: 'square', label: 'Square' },
    { id: 'closeup', label: 'Close-up' }
];
function LayoutPicker({ value, onChange }: { value: string; onChange: (l: Layout) => void }) {
    return (
        <div className="ed-layouts" role="group" aria-label="Layout">
            {LAYOUT_CHOICES.map((l) => (
                <button key={l.id} type="button" data-layout={l.id} aria-pressed={value === l.id} title={LAYOUTS.find((x) => x.id === l.id)?.label} className={`ed-layout ${value === l.id ? 'ed-choice-on' : ''}`} onClick={() => onChange(l.id)}>
                    <LayoutGlyph id={l.id} />
                    {l.label}
                </button>
            ))}
        </div>
    );
}

function LayoutGlyph({ id }: { id: Layout | 'default' }) {
    // layouts made of several pictures: the icon is drawn from the same boxes as the video
    const comp = id === 'default' ? null : composition({ layout: id }, 1080, 1920, 1920, 1080);
    if (comp)
        return (
            <span className="ed-glyph ed-glyph-stack" aria-hidden>
                {comp.panels.map((p, i) => (
                    <i key={i} className={p.kind === 'cam' ? 'bg-[#4b94c4]' : p.kind === 'whole' ? 'bg-[#a9afba]' : 'bg-[#6b717c]'} style={{ left: `${p.box.x / 10.8}%`, top: `${p.box.y / 19.2}%`, width: `${p.box.w / 10.8}%`, height: `${p.box.h / 19.2}%`, outline: p.border ? '1px solid #fff' : undefined }} />
                ))}
            </span>
        );
    return (
        <span className="ed-glyph" aria-hidden>
            {id === 'pip' ? (
                <span className="relative block h-full w-full bg-white/35">
                    <i className="absolute top-0.5 left-0.5 size-2 rounded-full bg-accent" />
                </span>
            ) : id === 'split' ? (
                <>
                    <i style={{ height: '40%' }} className="bg-accent/70" />
                    <i style={{ height: '60%' }} className="bg-white/35" />
                </>
            ) : id === 'fit' ? (
                <>
                    <i style={{ height: '30%' }} className="bg-white/10" />
                    <i style={{ height: '40%' }} className="bg-white/45" />
                    <i style={{ height: '30%' }} className="bg-white/10" />
                </>
            ) : (
                <i style={{ height: '100%' }} className={id === 'auto' ? 'bg-sky-300/50' : 'bg-white/45'} />
            )}
        </span>
    );
}

/** Plain transcript of the clip's kept parts, a new paragraph after each long pause. */
function transcriptText(words: Word[], clip: Clip): string {
    const segs = segmentsOf(clip);
    const kept = words.filter((w) => segs.some((s) => w.start >= s.start - 0.05 && w.start < s.end));
    let out = '';
    kept.forEach((w, i) => {
        const gap = i > 0 ? w.start - kept[i - 1].end : 0;
        out += i === 0 ? w.text.trim() : (gap > 1.5 ? '\n\n' : ' ') + w.text.trim();
    });
    return out + '\n';
}

function PipSettingsPanel({ style, setStyle }: { style: StyleSettings; setStyle: (p: Partial<StyleSettings>) => void }) {
    const pp = style.pip ?? PIP_DEFAULT;
    const set = (patch: Partial<typeof pp>) => setStyle({ pip: { ...pp, ...patch } });
    return (
        <div className="ed-card">
            <p className="text-sm font-semibold">Facecam bubble (PiP)</p>
            <Field label="Corner">
                <Segmented value={pp.corner} onChange={(v) => set({ corner: v as typeof pp.corner })} items={[{ id: 'tl', label: '↖ Top left' }, { id: 'tr', label: '↗ Top right' }, { id: 'bl', label: '↙ Bottom left' }, { id: 'br', label: '↘ Bottom right' }]} />
            </Field>
            <Field label="Shape">
                <Segmented value={pp.shape} onChange={(v) => set({ shape: v as typeof pp.shape })} items={[{ id: 'circle', label: '● Circle' }, { id: 'rounded', label: '▢ Rounded' }]} />
            </Field>
            <Field label={`Size: ${Math.round(pp.size * 100)}% of the width`}>
                <input type="range" min={0.2} max={0.55} step={0.01} value={pp.size} onChange={(e) => set({ size: +e.target.value })} className="w-full accent-[var(--color-accent)]" />
            </Field>
        </div>
    );
}

/** Moves every caption earlier or later (the whole project), for videos where they don't line up. */
function CaptionSync({ project, onChange }: { project: Project; onChange: (p: Project) => void }) {
    const shift = project.captionShift ?? 0;
    const move = (d: number) => {
        const t = project.transcript;
        if (!t) return;
        const mv = <T extends { start: number; end: number }>(x: T): T => ({ ...x, start: Math.max(0, x.start + d), end: Math.max(0.05, x.end + d) });
        onChange({
            ...project,
            captionShift: Math.round((shift + d) * 100) / 100,
            transcript: { ...t, words: t.words.map(mv), segments: t.segments.map(mv) },
            clips: project.clips.map((c) => (c.translation ? { ...c, translation: { ...c.translation, lines: c.translation.lines.map(mv) } } : c))
        });
    };
    return (
        <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3">
            <div className="flex items-center justify-between gap-2">
                <span>
                    <span className="block text-sm font-semibold">Caption timing</span>
                    <span className="block text-xs text-muted">Captions too early or too late? Nudge them all, then press play to check.</span>
                </span>
                <span className="font-mono text-xs text-white/60">{shift === 0 ? 'in sync' : `${shift > 0 ? '+' : ''}${shift.toFixed(1)}s`}</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
                <button className="tl-btn" onClick={() => move(-0.5)} title="All captions half a second earlier">⏪ 0.5s earlier</button>
                <button className="tl-btn" onClick={() => move(-0.1)} title="All captions a tenth of a second earlier">◀ 0.1s</button>
                <button className="tl-btn" onClick={() => move(0.1)} title="All captions a tenth of a second later">0.1s ▶</button>
                <button className="tl-btn" onClick={() => move(0.5)} title="All captions half a second later">0.5s later ⏩</button>
                {shift !== 0 && <button className="text-xs text-muted hover:text-white" onClick={() => move(-shift)}>Reset</button>}
            </div>
        </div>
    );
}

/** Things worth fixing before posting (only shown when something is found). */
function ExportChecks({ clip, style, words, brand }: { clip: Clip; style: StyleSettings; words: Word[]; brand: Brand }) {
    const checks = useMemo(() => exportChecks(clip, style, words, brand), [clip, style, words, brand]);
    if (!checks.length) return <p className="rounded-lg bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200" data-export-checks>✓ Ready to post: no problems found.</p>;
    return (
        <ul className="flex flex-col gap-1.5" data-export-checks>
            {checks.map((c) => (
                <li key={c.text} className={`rounded-lg px-3 py-2 text-xs ${c.level === 'warn' ? 'bg-amber-500/10 text-amber-100' : 'bg-white/[0.04] text-muted'}`}>
                    {c.level === 'warn' ? '⚠ ' : '💡 '}
                    {c.text}
                </li>
            ))}
        </ul>
    );
}

/** Turns a long clip into Part 1, Part 2... (each part but the last ends on "Part N in the next video 👇"). */
function SeriesSplit({ clip, words, onSplit }: { clip: Clip; words: Word[]; onSplit: (parts: Clip[]) => void }) {
    const [ask, setAsk] = useState<number | null>(null);
    const len = outputDuration(clip);
    const options = [2, 3].filter((n) => len / n >= 15);
    return (
        <div className="flex flex-col gap-2 rounded-xl bg-white/[0.04] p-3" data-series-panel>
            <p className="text-sm font-semibold">📺 Make it a series</p>
            <p className="text-xs text-muted">
                {options.length
                    ? 'Splits this clip into parts at pauses in the talking. Each part but the last ends on “Part 2 in the next video 👇”, and later parts open with “Part 2”, “Part 3”. More posts, and viewers come back for the next part.'
                    : 'This clip is too short to split (each part needs at least 15 seconds).'}
            </p>
            {ask === null ? (
                <div className="flex gap-2">
                    {options.map((n) => (
                        <button key={n} className="tl-btn" onClick={() => setAsk(n)}>Split into {n} parts</button>
                    ))}
                </div>
            ) : (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span>Split into {ask} parts of about {Math.round(len / ask)}s each? The clip is replaced by its parts.</span>
                    <button className="tl-btn !bg-accent !text-ink" onClick={() => { onSplit(splitIntoParts(clip, words, ask)); setAsk(null); }}>Split</button>
                    <button className="tl-btn" onClick={() => setAsk(null)}>Cancel</button>
                </div>
            )}
        </div>
    );
}

/** The clip's words, like a script: click a word to jump there, double-click to fix it. Chat replay in a second tab. */
function TranscriptPanel({ groups, clip, time, chat, onSeek, onEdit }: { groups: DWord[][]; clip: Clip; time: number; chat?: { t: number; text: string; user?: string }[]; onSeek: (t: number) => void; onEdit: (i: number) => void }) {
    const [tab, setTab] = useState<'words' | 'chat'>('words');
    const box = useRef<HTMLDivElement>(null);
    // caption groups joined into readable lines (a new line after a sentence or ~10 words)
    const lines = useMemo(() => {
        const out: { start: number; items: { w: DWord; g: number }[] }[] = [];
        let cur: { start: number; items: { w: DWord; g: number }[] } | null = null;
        groups.forEach((g, gi) =>
            g.forEach((w) => {
                if (!cur) cur = { start: w.start, items: [] };
                cur.items.push({ w, g: gi });
                if (cur.items.length >= 10 || /[.!?]$/.test(w.text)) {
                    out.push(cur);
                    cur = null;
                }
            })
        );
        if (cur) out.push(cur);
        return out;
    }, [groups]);
    const msgs = useMemo(() => (chat ?? []).filter((m) => m.t >= clip.start - 5 && m.t <= clip.end).slice(0, 400), [chat, clip.start, clip.end]);
    const nowLine = lines.findIndex((l, i) => time >= l.start && (i === lines.length - 1 || time < lines[i + 1].start));
    // keep the spoken line in view while playing
    useEffect(() => {
        const el = box.current?.querySelector<HTMLElement>(`[data-line="${nowLine}"]`);
        if (el && box.current) {
            const b = box.current.getBoundingClientRect();
            const r = el.getBoundingClientRect();
            if (r.top < b.top + 8 || r.bottom > b.bottom - 8) box.current.scrollTo({ top: box.current.scrollTop + r.top - b.top - b.height / 3, behavior: 'smooth' });
        }
    }, [nowLine]);
    const out = (t: number) => {
        const o = Math.max(0, toOutputClamped(clip, t));
        return `${Math.floor(o / 60)}:${String(Math.floor(o % 60)).padStart(2, '0')}`;
    };
    return (
        <aside className="ed-transcript" data-transcript>
            <div className="flex gap-1 px-3 pt-3">
                <button className={`rounded-lg px-3 py-1.5 text-[13px] font-bold transition ${tab === 'words' ? 'bg-raised text-white' : 'text-muted hover:text-white'}`} onClick={() => setTab('words')}>Transcript</button>
                {chat && chat.length > 0 && <button className={`rounded-lg px-3 py-1.5 text-[13px] font-bold transition ${tab === 'chat' ? 'bg-raised text-white' : 'text-muted hover:text-white'}`} onClick={() => setTab('chat')}>Chat</button>}
            </div>
            <div ref={box} className="min-h-0 grow overflow-y-auto px-4 py-3">
                {tab === 'words' ? (
                    lines.length ? (
                        <div className="flex flex-col gap-3.5">
                            {lines.map((l, li) => (
                                <div key={li} data-line={li} className="flex gap-3 text-[14px] leading-[1.65]">
                                    <button className="w-9 shrink-0 pt-[3px] text-left text-xs font-bold text-white/30 tabular-nums transition hover:text-white" onClick={() => onSeek(l.start)}>{out(l.start)}</button>
                                    <p className={li < nowLine ? 'text-white/90' : li === nowLine ? 'text-white' : 'text-white/55'}>
                                        {l.items.map(({ w, g }, k) => {
                                            const on = time >= w.start && time < w.end;
                                            return (
                                                <span key={k}>
                                                    <span
                                                        role="button"
                                                        tabIndex={-1}
                                                        title="Click to jump here, double-click to fix the words"
                                                        onClick={() => onSeek(w.start + 0.01)}
                                                        onDoubleClick={() => onEdit(g)}
                                                        className={`cursor-pointer rounded-[4px] transition-colors duration-100 ${on ? 'bg-accent font-bold text-ink' : 'hover:bg-white/10'}`}
                                                    >
                                                        {w.text}
                                                    </span>{' '}
                                                </span>
                                            );
                                        })}
                                    </p>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <p className="text-sm text-muted">No words in this clip yet.</p>
                    )
                ) : (
                    <div className="flex flex-col gap-1.5 text-[13px]">
                        {msgs.map((m, i) => (
                            <button key={i} className={`flex gap-2 rounded-md px-1 text-left transition hover:bg-white/5 ${m.t <= time ? '' : 'opacity-45'}`} onClick={() => onSeek(Math.max(clip.start, m.t))}>
                                <span className="w-9 shrink-0 text-xs font-bold text-white/30 tabular-nums">{m.t < clip.start ? '–' : out(m.t)}</span>
                                <span className="min-w-0"><b className="font-bold text-accent/90">{m.user ?? 'chat'}</b> <span className="text-white/80">{m.text}</span></span>
                            </button>
                        ))}
                        {!msgs.length && <p className="text-sm text-muted">No chat messages during this clip.</p>}
                    </div>
                )}
            </div>
            {tab === 'words' && <p className="mx-3 mb-3 rounded-xl border border-line bg-surface px-3 py-2.5 text-xs leading-relaxed text-muted"><b className="text-white">Click a word</b> to jump there. <b className="text-white">Double-click</b> to fix the words.</p>}
        </aside>
    );
}

/** The settings of the effect that is selected in the timeline. */
function LookBar({ look, onChange, onWhole, onRemove, onClose }: { look: Look; onChange: (patch: Partial<Look>, step: boolean) => void; onWhole: () => void; onRemove: () => void; onClose: () => void }) {
    return (
        <div className="tl-capedit" data-look-bar>
            <div className="panel flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
                <select className="input w-auto! py-1.5!" aria-label="Effect" value={look.kind} onChange={(e) => onChange({ kind: e.target.value as LookKind }, true)}>
                    {LOOKS.map((l) => <option key={l.id} value={l.id}>{l.icon} {l.label}</option>)}
                </select>
                <label className="flex min-w-48 flex-1 items-center gap-2 text-xs font-semibold text-white/70">
                    Strength
                    <input type="range" min={0.2} max={1} step={0.05} value={look.amount} aria-label={`${lookRecipe(look.kind)?.label} strength`} onChange={(e) => onChange({ amount: +e.target.value }, false)} className="w-full accent-[var(--color-accent)]" />
                    <span className="w-9 text-right tabular-nums">{Math.round(look.amount * 100)}%</span>
                </label>
                <button className="tl-btn" onClick={onWhole}>Whole clip</button>
                <button className="tl-btn" onClick={onRemove}>Remove</button>
                <button className="tl-btn" onClick={onClose}>Done</button>
            </div>
        </div>
    );
}
