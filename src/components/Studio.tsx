import { useCallback, useEffect, useRef, useState } from 'react';
import { clipRanges, findClips, recaptionRanges, transcribeVideo } from '../lib/api';
import { CONNECTION_HELP, isConnectionError, onAppWaiting } from '../lib/appServer';
import { projectEvents } from '../lib/audio';
import { parseChatAnswer, pickByLaughs } from '../lib/freepick';
import { chatSpikes, keepMessages, parseChat } from '../lib/chat';
import { clipThumb, closeVideo, detectFacecam, getLooseDetector, openVideo } from '../lib/faces';
import { applyFx } from '../lib/presets';
import { makeFaceZooms, withFaceZooms } from '../lib/facezoom';
import { loadStylePrefs } from '../lib/stylePrefs';
import { fixTranscript } from '../lib/vocab';
import { mergeRecaption, shiftTranscript } from '../lib/recaption';
import { scanPicture } from '../lib/eyecatch';
import { analyseAction } from '../lib/action';
import { hasFacecam, hasPosition } from '../lib/layouts';
import { cleanWords, prepareSpeech, segmentsFromWords, stopUnwanted } from '../lib/localAsr';
import { backupText, DEFAULT_BRAND, deleteProject, getProject, listProjects, loadBrand, markBackup, onOtherWindow, restoreSettings, saveBrand, saveProject, settingsDiffer, WINDOW_ID } from '../lib/store';
import { forgetVideo, rememberVideo, reopenVideo, type Reopened } from '../lib/videoLinks';
import { clearLeftovers, enqueueExport, leftoverExports, type SavedExport } from '../lib/exportQueue';
import type { Aspect, Brand, Clip, Project, StyleSettings } from '../lib/types';
import BrandKit from './BrandKit';
import Editor from './Editor';
import { CalendarDays, Home as HomeIcon, Palette } from 'lucide-react';
import Planner, { PostReminders } from './Planner';
import Home, { type NewProjectInput } from './Home';
import ProjectView, { saveBlob } from './ProjectView';
import { ExportQueuePanel } from './ui';
import { prepareEngine, renderClip } from '../lib/video';

export type View = { name: 'home' } | { name: 'brand' } | { name: 'planner' } | { name: 'project'; id: string } | { name: 'editor'; id: string; clipId: string };

export type LoadedVideo = { file: File; url: string };

const ACCESS_KEY = 'clipsmith.accessCode';

export const DEFAULT_STYLE: StyleSettings = {
    template: 'punch',
    highlight: '#c8ff3d',
    position: 'bottom',
    wordsPerLine: 3,
    emojis: true,
    keywordHighlight: true,
    aspect: '9:16',
    layout: 'auto',
    cropX: 0.5
};

function readMeta(url: string): Promise<{ duration: number; width: number; height: number }> {
    const v = document.createElement('video');
    return new Promise<{ duration: number; width: number; height: number }>((resolve, reject) => {
        v.preload = 'metadata';
        v.onloadedmetadata = () => {
            // the sound opens but there is no picture: nothing could be previewed, framed or shown in thumbnails
            if (!v.videoWidth) reject(new Error('Your browser can’t show the picture of this video. It is probably HEVC (H.265). Record in H.264 (in OBS: Settings, Output, Video Encoder), or convert it to an H.264 MP4 with the free HandBrake app.'));
            else if (Number.isFinite(v.duration)) done();
            else {
                // recordings made in a browser don't say how long they are: jumping past the end finds out
                timer = window.setTimeout(() => reject(new Error('The length of this video can’t be read. Convert it to an MP4 first, for example with the free HandBrake app.')), 60_000);
                v.ondurationchange = v.onseeked = () => Number.isFinite(v.duration) && done();
                v.currentTime = 1e10;
            }
        };
        let timer = 0;
        const done = () => {
            clearTimeout(timer);
            v.ondurationchange = v.onseeked = null;
            resolve({ duration: v.duration, width: v.videoWidth, height: v.videoHeight });
        };
        v.onerror = () => reject(new Error('This file could not be opened as a video. It may be damaged or unfinished. Try an MP4.'));
        v.src = url;
    }).finally(() => {
        // this video was only opened to read its size
        v.onloadedmetadata = v.ondurationchange = v.onseeked = v.onerror = null;
        closeVideo(v);
    });
}

export default function Studio() {
    const [view, setView] = useState<View>({ name: 'home' });
    const [projects, setProjects] = useState<Project[]>([]);
    const [videos, setVideos] = useState<Record<string, LoadedVideo>>({});
    // the latest videos, for steps that run long after they were started (e.g. after captions finish)
    const videosRef = useRef(videos);
    videosRef.current = videos;
    const [progress, setProgress] = useState<Record<string, { label: string; ratio: number }>>({});
    const [errors, setErrors] = useState<Record<string, string>>({});
    // work is waiting because the app itself (the black window) isn’t running
    const [appGone, setAppGone] = useState(false);
    useEffect(() => onAppWaiting(setAppGone), []);
    // get everything that comes from the app now, while it surely runs: later work goes on without it
    useEffect(() => {
        const t = setTimeout(() => {
            prepareEngine();
            prepareSpeech();
            document.fonts.forEach((f) => void f.load().catch(() => {}));
            getLooseDetector().catch(() => {});
        }, 1500);
        return () => clearTimeout(t);
    }, []);
    const [brand, setBrandState] = useState<Brand>(DEFAULT_BRAND);
    const [accessCode, setAccessCodeState] = useState('');
    const projectsRef = useRef<Project[]>([]);
    projectsRef.current = projects;

    useEffect(() => {
        // older projects may hold speech-model glitches (long repeat runs); clean them on load
        listProjects()
            .then((ps) => {
                const loaded = ps.map((p) => (p.transcript ? { ...p, transcript: { ...p.transcript, words: cleanWords(p.transcript.words) } } : p));
                // a project made before loading finished is kept
                const made = projectsRef.current.filter((x) => !loaded.some((l) => l.id === x.id));
                projectsRef.current = [...made, ...loaded];
                setProjects(projectsRef.current);
            })
            .catch(() => {});
        setBrandState(loadBrand());
        try {
            setAccessCodeState(localStorage.getItem(ACCESS_KEY) ?? '');
        } catch {}
    }, []);

    const setAccessCode = (c: string) => {
        setAccessCodeState(c);
        try {
            localStorage.setItem(ACCESS_KEY, c);
        } catch {}
    };
    const setBrand = (b: Brand) => {
        setBrandState(b);
        saveBrand(b);
    };

    const update = useCallback((p: Project) => {
        // keep the ref current straight away, so the next change (even in the same moment) builds on this one
        const ps = projectsRef.current;
        const next = ps.some((x) => x.id === p.id) ? ps.map((x) => (x.id === p.id ? p : x)) : [p, ...ps];
        projectsRef.current = next;
        setProjects(next);
        store(p);
    }, []);
    /** changes that could not be written to disk: kept here and tried again */
    const [unsaved, setUnsaved] = useState<string[]>([]);
    const editCount = useRef<Record<string, number>>({});
    function store(p: Project) {
        editCount.current[p.id] = (editCount.current[p.id] ?? 0) + 1;
        void saveProject(p).then((ok) => setUnsaved((u) => (ok ? (u.includes(p.id) ? u.filter((x) => x !== p.id) : u) : u.includes(p.id) ? u : [...u, p.id])));
    }
    const saveAgain = () => projectsRef.current.filter((p) => unsaved.includes(p.id)).forEach(store);
    // closing now would lose those changes
    useEffect(() => {
        if (!unsaved.length) return;
        const warn = (e: BeforeUnloadEvent) => e.preventDefault();
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [unsaved.length]);

    // a second Ocean Flow window: take over what it saves, so the two never undo each other's work
    useEffect(() => {
        const pull = async (id: string) => {
            for (;;) {
                const before = editCount.current[id] ?? 0;
                const p = await getProject(id).catch(() => undefined);
                if (!p) return;
                // changed here while reading: read again, that save is in there by then
                if ((editCount.current[id] ?? 0) !== before) continue;
                const ps = projectsRef.current;
                projectsRef.current = ps.some((x) => x.id === id) ? ps.map((x) => (x.id === id ? p : x)) : [p, ...ps];
                setProjects(projectsRef.current);
                return;
            }
        };
        const off = onOtherWindow((type, id) => {
            if (type === 'saved') return void pull(id);
            runTokens.current[id] = (runTokens.current[id] ?? 0) + 1;
            projectsRef.current = projectsRef.current.filter((p) => p.id !== id);
            setProjects(projectsRef.current);
            clearProgress(id);
        });
        const onStorage = (e: StorageEvent) => e.key === 'clipsmith.brand' && setBrandState(loadBrand());
        window.addEventListener('storage', onStorage);
        return () => {
            off();
            window.removeEventListener('storage', onStorage);
        };
    }, []);
    /**
     * Change part of a project, on top of its newest version. Work that runs in the background
     * (thumbnails, captions, face zoom...) must use this, so it never undoes what you change in
     * the editor meanwhile. Does nothing if the project was deleted.
     */
    const patch = useCallback((id: string, change: (cur: Project) => Project): Project | undefined => {
        const cur = projectsRef.current.find((x) => x.id === id);
        if (!cur) return undefined;
        const next = change(cur);
        update(next);
        return next;
    }, [update]);

    const runTokens = useRef<Record<string, number>>({});
    const clearProgress = (id: string) =>
        setProgress((pr) => {
            if (!(id in pr)) return pr;
            const n = { ...pr };
            delete n[id];
            return n;
        });
    const setStep = (id: string, label: string, ratio: number) => {
        if (!projectsRef.current.some((p) => p.id === id)) return; // deleted meanwhile
        // remember the last step, so "Processing stopped" can say where it stopped if the tab closes
        try {
            localStorage.setItem(`clipsmith.lastStep.${id}`, label);
        } catch {
            /* storage full or blocked: not important */
        }
        setProgress((pr) => ({ ...pr, [id]: { label, ratio } }));
    };

    /** transcribe (if needed) -> find clips -> reframe + thumbnails */
    const runPromises = useRef<Record<string, Promise<void>>>({});
    function run(project: Project, file: File, url: string, retranscribe: boolean): Promise<void> {
        const job = workingElsewhere(project.id).then((busy) => {
            if (busy) {
                setProgress((pr) => { const n = { ...pr }; delete n[project.id]; return n; });
                setErrors((e) => ({ ...e, [project.id]: 'Another Ocean Flow window is already working on this video. Let it finish there.' }));
                return;
            }
            return holdWhile(project.id, () => runJob(project, file, url, retranscribe));
        });
        runPromises.current[project.id] = job;
        return job;
    }

    async function runJob(project: Project, file: File, url: string, retranscribe: boolean) {
        // a newer run for the same project (e.g. after switching caption speed) replaces this one
        const token = (runTokens.current[project.id] ?? 0) + 1;
        runTokens.current[project.id] = token;
        const live = () => runTokens.current[project.id] === token;
        // only the fields this job owns are written, on top of the newest saved version
        const save = (fields: Partial<Project>) => {
            p = { ...p, ...fields };
            if (live()) patch(project.id, (cur) => ({ ...cur, ...fields }));
        };
        const step = (label: string, r: number) => live() && setStep(project.id, label, r);
        let p = { ...project };
        const o = p.options;
        setErrors((e) => ({ ...e, [p.id]: '' }));
        // stopped while making thumbnails: the clips are already there, so only finish that step
        if (!retranscribe && p.status === 'clipping' && p.clips.length && p.transcript) {
            try {
                await complete(p.id, url);
            } finally {
                setProgress((pr) => {
                    const n = { ...pr };
                    delete n[p.id];
                    return n;
                });
            }
            return;
        }
        try {
            if (!p.transcript || retranscribe) {
                save({ status: 'transcribing' });
                step('Loading video engine', 0.02);
                // speed boost (optional): a quick first pass is enough to find the moments
                const boost = !!o.speedBoost && (o.asr ?? 'local') === 'local' && !o.captionsOnly;
                const quality = boost ? (o.asrQuality === 'fastest' ? 'fastest' : 'fast') : o.asrQuality ?? 'fast';
                const key = `${o.asr ?? 'local'}|${o.language ?? 'english'}|${quality}`;
                const resume = p.partial && p.partial.key === key ? p.partial : undefined;
                const transcript = await transcribeVideo(
                    file,
                    p.duration,
                    accessCode,
                    (label, r) => step(label, 0.05 + r * 0.45),
                    { asr: o.asr ?? 'local', language: o.language ?? 'english', quality },
                    resume,
                    (state) => {
                        save({ partial: { key, ...state } });
                    },
                    () => !live()
                );
                if (transcript.words.length === 0) throw new Error('No speech was found in this video. Check that the video language is set correctly.');
                save({ transcript: fixTranscript(transcript, o.vocab), partial: undefined });
            }
            if (o.captionsOnly) {
                // captions only: one "clip" that is the whole video, opened straight in the editor
                const whole: Clip = {
                    id: 'whole',
                    title: p.name,
                    start: 0,
                    end: p.duration,
                    hook: '',
                    score: 100,
                    subscores: { hook: 0, flow: 0, value: 0, shareability: 0 },
                    reason: 'The whole video with captions',
                    category: 'Captions',
                    description: '',
                    hashtags: [],
                    keywords: [],
                    emojis: []
                };
                save({ clips: [whole], status: 'ready' });
                if (live()) setView((v) => (v.name === 'project' && v.id === p.id ? { name: 'editor', id: p.id, clipId: 'whole' } : v));
                return;
            }
            // look at the picture too: explosions, sudden action, big reactions on camera, and
            // (optional) GTA's death/arrest screens. One pass finds them all.
            const wantEye = o.eyeScan !== false && !p.visual;
            const wantGame = !!o.gameScan && !p.gameScreens;
            if (wantEye || wantGame) {
                const label = o.gameScan ? 'Looking for WASTED / BUSTED screens and eye-catching moments' : 'Looking for eye-catching moments';
                step(label, 0.5);
                let gv: HTMLVideoElement | null = null;
                try {
                    // the facecam is judged on its own: a jump or a fall there is a reaction, not game action
                    const cam = p.style.facecam ?? (wantEye ? await detectFacecam(url, p.duration).catch(() => null) : null) ?? undefined;
                    gv = await openVideo(url);
                    const found = await scanPicture(gv, p.duration, cam, (r) => step(`${label} · ${Math.round(r * 100)}%`, 0.5 + 0.04 * r), () => !live());
                    if (live()) save({ ...(wantEye ? { visual: found.visual } : {}), ...(o.gameScan ? { gameScreens: found.screens } : {}) });
                } catch {
                    /* the picture couldn't be read: clips are still found from the sound */
                } finally {
                    if (gv) closeVideo(gv);
                }
            }
            const picker = o.picker ?? 'laughs';
            // sentences are built from the words as they are now, with every fix you made
            const heard = { ...p.transcript!, segments: segmentsFromWords(p.transcript!.words) };
            if (picker === 'chat') {
                // wait for the creator to paste Claude's answer (see ProjectView)
                save({ status: 'awaiting-paste' });
                return;
            }
            save({ status: 'clipping' });
            let clips: Clip[];
            if (picker === 'laughs') {
                step('Finding the best moments', 0.55);
                clips = pickByLaughs(heard, projectEvents(p), o, p.duration);
                if (clips.length === 0) throw new Error('No laughs or loud reactions were found. Try "With Claude chat" to pick clips from what is said.');
            } else {
                step('AI is finding the best moments', 0.55);
                clips = await findClips(heard, projectEvents(p), o, accessCode);
                if (clips.length === 0) throw new Error('The AI did not find any clips. Try a different clip length.');
            }
            if (live()) await finish(p, clips, url);
        } catch (e) {
            if (!live()) return;
            save({ status: 'error' });
            const msg = e instanceof Error ? e.message : String(e);
            setErrors((er) => ({ ...er, [p.id]: /FS error|ErrnoError/.test(msg) ? 'The video engine had a hiccup. Click “Try again”.' : isConnectionError(msg) ? CONNECTION_HELP : msg }));
        } finally {
            if (live()) setProgress((pr) => {
                const n = { ...pr };
                delete n[p.id];
                return n;
            });
        }
    }

    /** reframe each clip around the speaker and grab thumbnails */
    async function finish(project: Project, found: Clip[], url: string) {
        let style = project.style;
        let searched = false;
        // a layout with a facecam needs to know where the facecam is
        if (hasFacecam(style.layout) && !style.facecam) {
            setStep(project.id, 'Looking for the facecam', 0.66);
            const fc = await detectFacecam(url, project.duration).catch(() => null);
            searched = true;
            // no facecam found: fall back to following the speaker instead of a wrong crop
            style = fc ? { ...style, facecam: fc } : { ...style, layout: 'auto' };
        }
        const tag = (project.options.topic ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
        const events = projectEvents(project);
        const words = project.transcript?.words ?? [];
        const clips = found.map((c) => {
            let n = tag && !c.hashtags.some((h) => h.replace('#', '').toLowerCase() === tag) ? { ...c, hashtags: [tag, ...c.hashtags] } : c;
            if (project.options.fx) n = applyFx(n, project.options.fx, events, words);
            return n;
        });
        const found2 = style;
        const p = patch(project.id, (cur) => ({ ...cur, status: 'clipping', clips, previousClips: cur.clips.length ? cur.clips : cur.previousClips, style: searched ? { ...cur.style, layout: found2.layout, facecam: found2.facecam } : cur.style }));
        if (!p) return; // deleted meanwhile
        await complete(p.id, url);
    }

    /** What is left once the clips are chosen: thumbnails, their final captions, and the face zooms. */
    async function complete(id: string, url: string) {
        const p = projectsRef.current.find((x) => x.id === id);
        if (!p) return;
        await reframe(p, url);
        const local = (p.options.asr ?? 'local') === 'local' && !p.options.captionsOnly;
        // the clips get the most accurate captions (Best) if asked; else Speed boost's Accurate pass
        let polished = false;
        if (local && p.options.polishBest && p.options.asrQuality !== 'best') polished = await recaption(p.id, 'clips-best');
        // Best couldn't run (e.g. the download failed): Speed boost still gives the clips Accurate captions
        if (!polished && local && p.options.speedBoost) {
            if (await recaption(p.id, 'clips')) setErrors((er) => ({ ...er, [p.id]: '' }));
        }
        if (p.options.faceZoom) await faceZoomAll(p.id, url);
    }

    /** optional: slow zoom on the eyes at awkward silences, in every clip (after the final captions) */
    async function faceZoomAll(id: string, url: string) {
        const start = projectsRef.current.find((x) => x.id === id);
        if (!start?.transcript) return;
        const ids = start.clips.map((c) => c.id);
        let video: HTMLVideoElement | null = null;
        try {
            video = await openVideo(url);
            for (let i = 0; i < ids.length; i++) {
                setStep(id, `Face zoom on awkward silences: clip ${i + 1} of ${ids.length}`, 0.9 + (0.1 * i) / ids.length);
                // always read the newest version: the clip may have been edited (or deleted) meanwhile
                const cur = projectsRef.current.find((x) => x.id === id);
                const clip = cur?.clips.find((c) => c.id === ids[i]);
                if (!cur?.transcript || !clip) continue;
                try {
                    const r = await makeFaceZooms(video, clip, cur.transcript.words, cur.transcript.energy, cur.style, cur.style.faceAim);
                    if (!r.total) continue;
                    patch(id, (now) => ({ ...now, clips: now.clips.map((c) => (c.id === ids[i] ? { ...c, zooms: withFaceZooms(c, r.zooms) } : c)) }));
                } catch {
                    /* optional: the clip still works without it */
                }
            }
        } catch {
            /* the video couldn't be read: no face zooms, everything else is fine */
        } finally {
            if (video) closeVideo(video);
        }
    }

    /** Thumbnails. The follow layout finds the face later, when a clip is opened, watched or exported (useFollow, renderClip). */
    async function reframe(project: Project, url: string) {
        const id = project.id;
        const ids = project.clips.map((c) => c.id);
        let video: HTMLVideoElement | null = null;
        try {
            video = await openVideo(url);
            for (let i = 0; i < ids.length; i++) {
                setStep(id, `Making thumbnails for clip ${i + 1} of ${ids.length}`, 0.7 + (0.3 * i) / ids.length);
                const clip = projectsRef.current.find((x) => x.id === id)?.clips.find((c) => c.id === ids[i]);
                if (!clip) continue;
                try {
                    const thumb = await clipThumb(video, clip.start, clip.end);
                    // "Follow the action" (remembered from last time): where the action is in this clip
                    const style = projectsRef.current.find((x) => x.id === id)?.style ?? project.style;
                    const actionTrack = style.followAction && hasPosition(style.layout) ? await analyseAction(video, clip, style).catch(() => undefined) : undefined;
                    // only the thumbnail (and the action) is written, on top of any edits made meanwhile
                    patch(id, (cur) => ({ ...cur, thumb: cur.thumb ?? thumb, clips: cur.clips.map((c) => (c.id === ids[i] ? { ...c, thumb, actionTrack: actionTrack ?? c.actionTrack } : c)) }));
                } catch {
                    /* reframing is optional; keep the clip centred */
                }
            }
        } catch {
            /* the video couldn't be read for thumbnails: the clips still work */
        } finally {
            if (video) closeVideo(video);
        }
        patch(id, (cur) => ({ ...cur, status: 'ready' }));
    }

    /** clips pasted back from a Claude chat */
    async function pasteClips(id: string, answer: string) {
        const p = projectsRef.current.find((x) => x.id === id);
        const vid = videos[id];
        if (!p) return;
        const clips = parseChatAnswer(answer, p.duration); // throws a readable error
        if (!vid) {
            patch(id, (cur) => ({ ...cur, clips, previousClips: cur.clips.length ? cur.clips : cur.previousClips, status: 'ready' }));
            return;
        }
        try {
            await finish(p, clips, vid.url);
        } finally {
            setProgress((pr) => {
                const n = { ...pr };
                delete n[id];
                return n;
            });
        }
    }

    // videos are processed one after another so a batch doesn't overload the PC
    const queue = useRef<Promise<void>>(Promise.resolve());
    /** Returns the files that could not be used; the others carry on. */
    async function createProjects(inputs: NewProjectInput[]): Promise<{ name: string; reason: string }[]> {
        const made: { project: Project; file: File; url: string }[] = [];
        const skipped: { name: string; reason: string }[] = [];
        for (const input of inputs) {
            try {
                made.push(await makeProject(input));
            } catch (e) {
                skipped.push({ name: input.file.name, reason: e instanceof Error ? e.message : String(e) });
            }
        }
        if (!made.length) return skipped;
        // ask the browser not to clear the projects by itself when the disk gets full
        void navigator.storage?.persist?.().catch(() => false);
        if (inputs.length === 1) setView({ name: 'project', id: made[0].project.id });
        else setView({ name: 'home' });
        for (const m of made) {
            setStep(m.project.id, 'Waiting in line (starts when the video before it is done)', 0);
            queue.current = queue.current
                .then(() => {
                    const p = projectsRef.current.find((x) => x.id === m.project.id);
                    if (p) return run(p, m.file, m.url, true);
                    clearProgress(m.project.id); // deleted while it waited in line
                })
                .catch(() => {});
        }
        return skipped;
    }

    async function makeProject(input: NewProjectInput): Promise<{ project: Project; file: File; url: string }> {
        const url = URL.createObjectURL(input.file);
        const letGo = (e: unknown) => {
            URL.revokeObjectURL(url);
            throw e;
        };
        const meta = await readMeta(url).catch(letGo);
        const chatText = await input.chatFile?.text().catch(letGo);
        let chat: Project['chat'];
        if (input.chatFile && typeof chatText === 'string')
            try {
                const msgs = parseChat(chatText);
                chat = { name: input.chatFile.name, spikes: chatSpikes(msgs), messages: keepMessages(msgs) };
            } catch (e) {
                letGo(e);
            }
        const remembered = loadStylePrefs();
        const project: Project = {
            id: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
            name: input.file.name.replace(/\.[^.]+$/, ''),
            fileName: input.file.name,
            fileSize: input.file.size,
            duration: meta.duration,
            width: meta.width,
            height: meta.height,
            createdAt: Date.now(),
            status: 'transcribing',
            clips: [],
            style: {
                ...DEFAULT_STYLE,
                // your last choices (emojis, facecam box and height, position...) carry over
                ...remembered,
                template: input.template,
                // a colour you picked stays when you keep the same caption style
                highlight: remembered.template === input.template && remembered.highlight ? remembered.highlight : input.highlight,
                // a template's look (a saved preset keeps its own caption style and facecam box)
                ...(input.preset?.style ?? {}),
                aspect: input.keepShape ? closestAspect(meta.width, meta.height) : input.aspect,
                // captions only in the video's own shape: show the whole frame, nothing cropped
                ...(input.keepShape ? { layout: 'fit' as const } : {})
            },
            options: { ...input.options, fx: input.preset?.fx },
            chat
        };
        setVideos((v) => ({ ...v, [project.id]: { file: input.file, url } }));
        update(project);
        void rememberVideo(project.id, input.file);
        return { project, file: input.file, url };
    }

    async function attachVideo(id: string, file: File) {
        const p = projectsRef.current.find((x) => x.id === id);
        if (!p) return;
        if (file.name !== p.fileName || file.size !== p.fileSize) {
            setErrors((e) => ({ ...e, [id]: `That is a different file. Choose "${p.fileName}".` }));
            return;
        }
        setErrors((e) => ({ ...e, [id]: '' }));
        setVideos((v) => ({ ...v, [id]: { file, url: URL.createObjectURL(file) } }));
        void rememberVideo(id, file);
    }

    // open the project's video again by itself after a restart (or offer it with one click)
    const [links, setLinks] = useState<Record<string, Reopened['state']>>({});
    async function reconnect(id: string, ask: boolean): Promise<LoadedVideo | null> {
        if (videosRef.current[id]) return videosRef.current[id];
        const r = await reopenVideo(id, ask);
        const p = projectsRef.current.find((x) => x.id === id);
        if (!p) return null;
        // the file was replaced by another one with a different size
        const state = r.state === 'file' && r.file.size !== p.fileSize ? 'missing' : r.state;
        setLinks((l) => ({ ...l, [id]: state }));
        if (r.state !== 'file' || state !== 'file') return null;
        if (videosRef.current[id]) return videosRef.current[id];
        const vid = { file: r.file, url: URL.createObjectURL(r.file) };
        videosRef.current = { ...videosRef.current, [id]: vid };
        setVideos((v) => ({ ...v, [id]: vid }));
        setErrors((e) => ({ ...e, [id]: '' }));
        return vid;
    }
    const openId = view.name === 'project' || view.name === 'editor' ? view.id : '';
    const known = projects.some((p) => p.id === openId);
    useEffect(() => {
        if (openId && known) void reconnect(openId, false);
    }, [openId, known]);

    // exports that were still waiting when Ocean Flow was closed
    const [leftovers, setLeftovers] = useState<SavedExport[]>([]);
    const [leftoverNote, setLeftoverNote] = useState('');
    useEffect(() => void leftoverExports().then(setLeftovers).catch(() => {}), []);
    const todo = leftovers.filter((x) => projects.some((p) => p.id === x.projectId && p.clips.some((c) => c.id === x.clipId)));
    async function continueExports() {
        for (const id of [...new Set(todo.map((x) => x.projectId))]) {
            const vid = await reconnect(id, true);
            const p = projectsRef.current.find((x) => x.id === id);
            if (!p?.transcript) continue;
            if (!vid) {
                setLeftoverNote(`Select the video for “${p.name}” first, then press Continue again.`);
                setView({ name: 'project', id });
                return;
            }
            for (const x of todo.filter((t) => t.projectId === id)) {
                const clip = p.clips.find((c) => c.id === x.clipId)!;
                enqueueExport({
                    ...x,
                    save: saveBlob,
                    run: (onProgress) => renderClip({ file: vid.file, clip, words: p.transcript!.words, style: p.style, brand, quality: x.again.quality, fps: x.again.fps, videoWidth: p.width, videoHeight: p.height, speakers: p.speakers, music: p.music, chat: p.chat?.messages, onProgress })
                });
            }
            await clearLeftovers(id);
            setLeftovers((l) => l.filter((t) => t.projectId !== id));
        }
        setLeftoverNote('');
    }

    function downloadBackup() {
        saveBlob(new Blob([backupText(projectsRef.current)], { type: 'application/json' }), `ocean-flow-backup-${new Date().toISOString().slice(0, 10)}.json`);
        markBackup();
    }
    /** Adds the projects that aren't here yet. Projects you already have are never overwritten. */
    function restore(b: { projects: Project[]; settings: Record<string, string> }): { added: number; kept: number } {
        const fresh = b.projects.filter((p) => !projectsRef.current.some((x) => x.id === p.id));
        fresh.forEach((p) => update({ ...p, status: p.status === 'transcribing' || p.status === 'clipping' ? 'error' : p.status }));
        const replace = settingsDiffer(b.settings) && window.confirm('Also replace your brand kit, post planner and settings on this PC with the ones from the backup?\n\nOK = use the backup’s. Cancel = keep what you have now.');
        restoreSettings(b.settings, replace);
        setBrandState(loadBrand());
        return { added: fresh.length, kept: b.projects.length - fresh.length };
    }

    /** Captioning too slow: stop it and start again with a lighter caption setting. */
    async function switchCaptions(id: string) {
        const p = projectsRef.current.find((x) => x.id === id);
        const vid = videos[id];
        if (!p || !vid) return;
        // stop the current run, and wait until it has really stopped (it may be busy reading the audio)
        runTokens.current[id] = (runTokens.current[id] ?? 0) + 1;
        setStep(id, 'Switching to faster captions', 0.03);
        const order = ['best', 'accurate', 'fast', 'fastest'] as const;
        const cur = p.options.asrQuality ?? 'fast';
        const next = order[Math.min(order.length - 1, order.indexOf(cur) + 1)];
        stopUnwanted(); // only this video's captions: another video's carry on
        await runPromises.current[id]?.catch(() => {});
        const np = patch(id, (now) => ({ ...now, options: { ...now.options, asrQuality: next }, partial: undefined, transcript: undefined }));
        if (np) run(np, vid.file, vid.url, true);
    }

    function regenerate(id: string, options: Project['options']) {
        const p = projectsRef.current.find((x) => x.id === id);
        const vid = videos[id];
        if (!p || !vid) return;
        const next = patch(id, (cur) => ({ ...cur, options }));
        if (next) run(next, vid.file, vid.url, !p.transcript);
    }

    /** new captions for an existing project (fixed timing, Accurate model); clips and edits stay */
    /** Returns whether it worked. */
    async function recaption(id: string, scope: 'clips' | 'clips-best' | 'all' = 'all'): Promise<boolean> {
        const p = projectsRef.current.find((x) => x.id === id);
        const vid = videosRef.current[id];
        if (!p || !vid) return false;
        setErrors((e) => ({ ...e, [id]: '' }));
        setStep(id, 'Redoing captions', 0.02);
        const gone = () => !projectsRef.current.some((x) => x.id === id); // deleted meanwhile: stop (and stop paying)
        // new captions are made at the times they are really said, so a shift made earlier is taken off the old words first
        const off = -(p.captionShift ?? 0);
        const base = p.transcript && shiftTranscript(p.transcript, off);
        try {
            const engine = { asr: p.options.asr ?? 'local', language: p.options.language ?? 'english', quality: (p.options.asr ?? 'local') === 'local' ? ('accurate' as const) : p.options.asrQuality ?? 'fast' };
            const transcript =
                scope !== 'all' && p.transcript && p.clips.length
                    ? await recaptionRanges(vid.file, base!, clipRanges(p.clips, p.duration), engine.language, (label, r) => setStep(id, label, r), gone, scope === 'clips-best' && engine.asr === 'local' ? 'best' : 'accurate')
                    : await transcribeVideo(vid.file, p.duration, accessCode, (label, r) => setStep(id, label, r), engine, undefined, undefined, gone);
            if (transcript.words.length === 0) throw new Error('No speech was found. Check that the video language is set correctly.');
            patch(id, (cur) => {
                // captions fixed or moved while this was running stay as you made them
                const moved = Math.round(((cur.captionShift ?? 0) - (p.captionShift ?? 0)) * 100) / 100;
                const now = cur.transcript && (cur.transcript.words === p.transcript?.words ? base : shiftTranscript(cur.transcript, off));
                const fresh = mergeRecaption(base, now, fixTranscript(transcript, cur.options.vocab), moved);
                const clips = off ? cur.clips.map((c) => (c.translation ? { ...c, translation: { ...c.translation, lines: c.translation.lines.map((l) => ({ ...l, start: Math.max(0, l.start + off), end: Math.max(0.05, l.end + off) })) } } : c)) : cur.clips;
                return { ...cur, clips, transcript: fresh, captionShift: moved, partial: undefined, options: scope === 'all' ? { ...cur.options, asrQuality: engine.quality } : cur.options };
            });
            return true;
        } catch (e) {
            if (gone()) return false;
            const msg = e instanceof Error ? e.message : String(e);
            setErrors((er) => ({ ...er, [id]: isConnectionError(msg) ? CONNECTION_HELP.replace('“Try again”', '“Redo captions”') : `Redoing captions failed: ${msg}` }));
            return false;
        } finally {
            setProgress((pr) => {
                const n = { ...pr };
                delete n[id];
                return n;
            });
        }
    }

    async function removeProject(id: string) {
        await deleteProject(id);
        void forgetVideo(id);
        runTokens.current[id] = (runTokens.current[id] ?? 0) + 1; // stop its background work
        projectsRef.current = projectsRef.current.filter((p) => p.id !== id);
        stopUnwanted();
        setProjects(projectsRef.current);
        clearProgress(id);
        setView({ name: 'home' });
        // let go of the video, so it doesn't stay in memory
        const url = videosRef.current[id]?.url;
        setVideos(({ [id]: _gone, ...rest }) => rest);
        if (url) setTimeout(() => URL.revokeObjectURL(url), 5000);
    }

    const current = view.name === 'project' || view.name === 'editor' ? projects.find((p) => p.id === view.id) : undefined;

    return (
        <div className="flex min-h-screen flex-col">
            <PostReminders projects={projects} onOpen={() => setView({ name: 'planner' })} />
            {appGone && (
                <div role="alert" data-app-gone className="fixed inset-x-3 bottom-4 z-[100] mx-auto max-w-2xl rounded-xl border border-amber-300/50 bg-[#2a2110] px-4 py-3 text-sm text-amber-50 shadow-2xl">
                    <p className="font-bold">Ocean Flow’s black window isn’t running, so the work is paused.</p>
                    <p className="mt-0.5 text-amber-100/85">Open <b>start-windows.bat</b> (or your Ocean Flow icon) again and leave the black window open. Keep this window open too: it carries on by itself.</p>
                </div>
            )}
            {view.name !== 'editor' && (
                <header className="sticky top-0 z-40 border-b border-line bg-ink/85 backdrop-blur-md">
                    <div className="mx-auto flex h-16 w-full max-w-[1400px] items-center gap-2 px-4 sm:gap-6 sm:px-8">
                        <a href="/" className="flex shrink-0 items-center gap-2.5 text-[17px] font-extrabold tracking-tight no-underline">
                            <img src="/app/ocean-flow-mark.png" alt="" width={32} height={32} className="size-8" />
                            <span className="hidden sm:inline">Ocean Flow</span>
                        </a>
                        <nav className="flex min-w-0 gap-1 overflow-x-auto">
                            <NavButton active={view.name === 'home' || view.name === 'project'} onClick={() => setView({ name: 'home' })}>
                                <HomeIcon size={15} className="mr-2 hidden opacity-70 sm:block" />Home
                            </NavButton>
                            <NavButton active={view.name === 'planner'} onClick={() => setView({ name: 'planner' })}>
                                <CalendarDays size={15} className="mr-2 hidden opacity-70 sm:block" />Post planner
                            </NavButton>
                            <NavButton active={view.name === 'brand'} onClick={() => setView({ name: 'brand' })}>
                                <Palette size={15} className="mr-2 hidden opacity-70 sm:block" />Brand kit
                            </NavButton>
                        </nav>
                        <div className="grow" />
                        {Object.keys(progress).length > 0 && (
                            <button onClick={() => { const id = Object.keys(progress)[0]; setView({ name: 'project', id }); }} className="hidden items-center gap-2 rounded-full border border-line2 px-3.5 py-1.5 text-sm font-semibold sm:inline-flex fade-in">
                                <span className="size-2 animate-pulse rounded-full bg-accent" />
                                {Object.keys(progress).length === 1 ? '1 video working' : `${Object.keys(progress).length} videos working`}
                            </button>
                        )}
                    </div>
                </header>
            )}

            {unsaved.length > 0 && (
                <div role="alert" className="flex flex-wrap items-center gap-3 bg-red-500/20 px-4 py-2.5 text-sm text-red-50 sm:px-8" data-unsaved>
                    <span className="grow"><b>Your last changes are not saved.</b> Your disk may be full. Free some space, then try again. Don’t close Ocean Flow yet.</span>
                    <button className="btn-ghost !py-1.5" onClick={saveAgain}>Try again</button>
                    <button className="btn-ghost !py-1.5" onClick={downloadBackup}>Download a backup</button>
                </div>
            )}
            {todo.length > 0 && view.name !== 'editor' && (
                <div className="flex flex-wrap items-center gap-3 border-b border-line bg-surface px-4 py-2.5 text-sm sm:px-8" data-leftover-exports>
                    <span className="grow"><b>{todo.length === 1 ? '1 export was' : `${todo.length} exports were`} not finished</b> when Ocean Flow closed.{leftoverNote && <span className="text-amber-200"> {leftoverNote}</span>}</span>
                    <button className="btn-accent !py-1.5" onClick={continueExports}>Continue</button>
                    <button className="btn-ghost !py-1.5" onClick={() => { void clearLeftovers(); setLeftovers([]); }}>Forget them</button>
                </div>
            )}

            <div className="flex min-w-0 grow flex-col">
                <main key={view.name === 'editor' ? 'editor' : view.name + ('id' in view ? view.id : '')} className={view.name === 'editor' ? 'w-full grow' : 'mx-auto w-full max-w-[1400px] grow px-4 py-8 sm:px-8 fade-in'}>
                    {view.name === 'home' && (
                        <Home projects={projects} running={progress} onCreate={createProjects} onOpen={(id) => setView({ name: 'project', id })} onOpenClip={(id, clipId) => setView({ name: 'editor', id, clipId })} onRestore={restore} onBackup={downloadBackup} accessCode={accessCode} setAccessCode={setAccessCode} />
                    )}
                    {view.name === 'brand' && <BrandKit brand={brand} setBrand={setBrand} />}
                    {view.name === 'planner' && <Planner projects={projects} onOpenClip={(id, clipId) => setView({ name: 'editor', id, clipId })} />}
                    {view.name === 'project' && current && (
                        <ProjectView
                            project={current}
                            video={videos[current.id]}
                            progress={progress[current.id]}
                            error={errors[current.id]}
                            brand={brand}
                            onOpenClip={(clipId) => setView({ name: 'editor', id: current.id, clipId })}
                            onAttach={(f) => attachVideo(current.id, f)}
                            link={links[current.id]}
                            onReconnect={() => reconnect(current.id, true)}
                            onRegenerate={(o) => regenerate(current.id, o)}
                            onDelete={() => removeProject(current.id)}
                            onPaste={(answer) => pasteClips(current.id, answer)}
                            onSwitchCaptions={() => switchCaptions(current.id)}
                            onRecaption={(scope) => recaption(current.id, scope)}
                            onChange={update}
                            onPatch={(change) => patch(current.id, change)}
                            onBack={() => setView({ name: 'home' })}
                        />
                    )}
                    {view.name === 'editor' && current && (
                        <Editor
                            project={current}
                            clipId={view.clipId}
                            video={videos[current.id]}
                            brand={brand}
                            onChange={update}
                            onPatch={(change) => patch(current.id, change)}
                            onBack={() => setView({ name: 'project', id: current.id })}
                            onSelectClip={(clipId) => setView({ name: 'editor', id: current.id, clipId })}
                            onAttach={(f) => attachVideo(current.id, f)}
                            link={links[current.id]}
                            onReconnect={() => reconnect(current.id, true)}
                            attachError={errors[current.id]}
                        />
                    )}
                    {(view.name === 'project' || view.name === 'editor') && !current && <p className="text-muted">This project no longer exists.</p>}
                </main>
            </div>
            <ExportQueuePanel />
        </div>
    );
}

/** While this window works on a video it holds a lock, so another window doesn't start the same work. */
const workLock = (id: string) => `clipsmith-work-${id}|`;
async function workingElsewhere(id: string): Promise<boolean> {
    const held = (await navigator.locks?.query().catch(() => undefined))?.held ?? [];
    return held.some((l) => l.name?.startsWith(workLock(id)) && !l.name.endsWith(`|${WINDOW_ID}`));
}
function holdWhile(id: string, fn: () => Promise<void>): Promise<void> {
    if (!navigator.locks) return fn();
    return new Promise((resolve, reject) => {
        void navigator.locks.request(workLock(id) + WINDOW_ID, { mode: 'shared' }, () => fn().then(resolve, reject));
    });
}

function NavButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
    return (
        <button onClick={onClick} className={`flex shrink-0 items-center rounded-[9px] px-3 py-2 text-left text-sm font-semibold whitespace-nowrap transition duration-150 ${active ? 'bg-raised text-white' : 'text-muted hover:bg-white/5 hover:text-white'}`}>
            {children}
        </button>
    );
}

function closestAspect(w: number, h: number): Aspect {
    const r = w / Math.max(1, h);
    return r > 1.4 ? '16:9' : r < 0.75 ? '9:16' : '1:1';
}
