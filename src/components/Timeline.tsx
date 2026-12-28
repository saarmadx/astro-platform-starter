// The timeline. Everything is shown in sequence time (the finished video), so a
// deleted part disappears and the rest closes up. Parts of the video are separate blocks that
// can be selected, trimmed, split with the razor and given their own layout.
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, forwardRef } from 'react';
import {
    ArrowLeftToLine,
    ArrowRightToLine,
    Captions,
    Check,
    Copy,
    FastForward,
    Flag,
    Keyboard,
    LayoutPanelTop,
    Magnet,
    Maximize2,
    Music,
    Pause,
    Play,
    Plus,
    Redo2,
    Scissors,
    SkipBack,
    SkipForward,
    Slice,
    Sparkles,
    Trash2,
    Type,
    Undo2,
    Video,
    ZoomIn,
    ZoomOut
} from 'lucide-react';
import { groupTimes, type DWord } from '../lib/captions';
import { replayLength } from '../lib/fx';
import { LOOK_SECONDS, lookAmount, lookRecipe } from '../lib/looks';
import { SFX_KINDS } from '../lib/sfx';
import { keptSegments, newSegId, segmentsOf, toOutput, toOutputClamped, toSource, withSegs } from '../lib/timeline';
import LookGallery from './LookGallery';
import type { AudioEvent, Clip, Energy, Layout, LookKind, Seg, SfxKind, Span, StyleSettings } from '../lib/types';

export type Selection =
    | { type: 'segs'; ids: string[] }
    | { type: 'zoom' | 'caption' | 'sfx' | 'shake' | 'sticker' | 'look'; i: number }
    | null;

export type TimelineApi = { setPlayhead: (outT: number) => void };

type Props = {
    clip: Clip;
    style: StyleSettings;
    duration: number;
    playing: boolean;
    groups: DWord[][];
    energy?: Energy;
    events: AudioEvent[];
    bleeps: Span[];
    thumbs: { t: number; url: string }[];
    hasMusic: boolean;
    selection: Selection;
    setSelection: (s: Selection) => void;
    /** width / height of the video */
    aspect: number;
    /** move a caption by some seconds from where the drag began (null = the drag is over); false = it can't move */
    onMoveCaption: (i: number, delta: number | null) => boolean;
    onSeekOut: (outT: number) => void;
    onTogglePlay: () => void;
    onPlay: () => void;
    onPause: () => void;
    /** call once before a change that should be undoable (e.g. at the start of a drag) */
    onBeginEdit: () => void;
    /** apply a change without adding a new undo step */
    onUpdate: (patch: Partial<Clip>) => void;
    onUndo: () => void;
    onRedo: () => void;
    canUndo: boolean;
    canRedo: boolean;
};

export const LAYOUTS: { id: Layout | 'default'; label: string; short: string }[] = [
    { id: 'default', label: 'Project default', short: 'Default' },
    { id: 'split', label: 'Facecam + gameplay', short: 'Facecam' },
    { id: 'pip', label: 'Gameplay + facecam bubble', short: 'PiP' },
    { id: 'auto', label: 'Follow the eyes and mouth', short: 'Follow' },
    { id: 'manual', label: 'Full screen, fixed position', short: 'Fixed' },
    { id: 'fit', label: 'Whole frame + blur', short: 'Fit' },
    { id: 'below', label: 'Gameplay on top, facecam below', short: 'Cam below' },
    { id: 'card', label: 'Facecam + whole game', short: 'Whole game' },
    { id: 'react', label: 'Big facecam, small game', short: 'Reaction' },
    { id: 'side', label: 'Side by side', short: 'Side by side' },
    { id: 'square', label: 'Square + blur', short: 'Square' },
    { id: 'closeup', label: 'Whole picture + close-up', short: 'Close-up' }
];
const layoutName = (l: Layout) => LAYOUTS.find((x) => x.id === l)?.short ?? l;

const HEAD_W = 104;
/** room before the start and after the end, for the "+5s" buttons */
const PAD = 40;
const FPS = 30;
/** Short laptop windows get slimmer rows, so the video above keeps enough room. */
const COMPACT = '(min-width: 1024px) and (max-height: 859px)';
const SIZE_KEY = 'clipsmith.timelineSize';
const ROWS = [
    { id: 'ruler', h: 28, compact: 22, name: '', icon: Type },
    { id: 'text', h: 32, compact: 25, name: 'Text', icon: Type },
    { id: 'fx', h: 32, compact: 25, name: 'Effects', icon: Sparkles },
    { id: 'video', h: 92, compact: 60, name: 'Video', icon: Video },
    { id: 'cc', h: 40, compact: 31, name: 'Captions', icon: Captions },
    { id: 'snd', h: 32, compact: 25, name: 'Sounds', icon: Music }
] as const;
type RowId = (typeof ROWS)[number]['id'];
type Lanes = { of: number[]; count: number };

/** Row heights: `size` is how tall the user dragged the timeline, a row with overlapping things gets more lanes, an empty one is slim. */
function rowLayout(compact: boolean, size: number, lanes: Partial<Record<RowId, number>>) {
    let y = 0;
    const rows = ROWS.map((t) => {
        const base = compact ? t.compact : t.h;
        const n = lanes[t.id];
        let h = t.id === 'ruler' ? base : base * (1 + (size - 1) * (t.id === 'video' ? 1.7 : 0.5));
        if (n === 0) h = compact ? 18 : 22;
        else if (n && n > 1) h = 6 + n * Math.max(20, h * 0.72);
        h = Math.round(h);
        const row = { ...t, h, top: y, lanes: n ?? 1, empty: n === 0 };
        y += h;
        return row;
    });
    return { rows, total: y, row: (id: RowId) => rows.find((t) => t.id === id)! };
}

/** Things that overlap go on separate lanes (3 at most). */
function inLanes(items: { l: number; r: number }[], from = 0): Lanes {
    const ends: number[] = [];
    const of: number[] = [];
    items
        .map((x, i) => ({ ...x, i }))
        .sort((a, b) => a.l - b.l)
        .forEach((x) => {
            let k = ends.findIndex((e) => e <= x.l + 0.5);
            if (k < 0) k = ends.length < 3 - from ? ends.length : ends.indexOf(Math.min(...ends));
            ends[k] = Math.max(ends[k] ?? 0, x.r);
            of[x.i] = k + from;
        });
    return { of, count: ends.length + from };
}

const SHAKES = [
    { id: 'shake', label: 'Shake', icon: '⚡' },
    { id: 'flash', label: 'Flash', icon: '✨' },
    { id: 'both', label: 'Shake + flash', icon: '💥' }
] as const;

/** what was heard or seen in the video, shown on the sound */
const EVENTS: Partial<Record<AudioEvent['type'], { icon: string; text: (label?: string) => string }>> = {
    reaction: { icon: '😂', text: () => 'Laugh or reaction' },
    chat: { icon: '💬', text: (l) => `Chat spike: ${l}` },
    hype: { icon: '🔥', text: (l) => `Hype: “${l}”` },
    game: { icon: '💀', text: () => 'WASTED / BUSTED screen' },
    visual: { icon: '👁', text: (l) => `Catches the eye: ${l}` }
};

const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/** runs step(0..1) every frame, easing out */
function glide(raf: { current: number }, ms: number, step: (k: number) => void) {
    cancelAnimationFrame(raf.current);
    if (calm()) return step(1);
    const t0 = performance.now();
    const tick = () => {
        const k = Math.min(1, (performance.now() - t0) / ms);
        step(1 - Math.pow(1 - k, 3));
        if (k < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
}

/** 0:05 or 1:02:05, with hundredths when asked */
function clock(t: number, fine = false) {
    const s = Math.max(0, t);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = Math.floor(s % 60);
    const rest = fine ? `.${String(Math.floor((s % 1) * 100)).padStart(2, '0')}` : '';
    return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(sec).padStart(2, '0')}${rest}`;
}

/** The pictures inside one part. They sit on a fixed grid, so trimming uncovers them instead of sliding them. */
const Film = memo(function Film({ thumbs, start, end, pps, h, aspect, from, to }: { thumbs: Props['thumbs']; start: number; end: number; pps: number; h: number; aspect: number; from: number; to: number }) {
    if (!thumbs.length) return null;
    const w = Math.max(24, h * aspect);
    const near = (t: number) => {
        let lo = 0;
        let hi = thumbs.length - 1;
        while (lo < hi) {
            const m = (lo + hi) >> 1;
            if (thumbs[m].t < t) lo = m + 1;
            else hi = m;
        }
        return lo > 0 && t - thumbs[lo - 1].t < thumbs[lo].t - t ? thumbs[lo - 1] : thumbs[lo];
    };
    const tiles = [];
    const first = Math.floor((Math.max(start, start + from / pps) * pps) / w);
    const last = Math.ceil((Math.min(end, start + to / pps) * pps) / w);
    for (let j = first; j < last; j++) tiles.push(<img key={j} src={near(((j + 0.5) * w) / pps).url} alt="" draggable={false} style={{ left: j * w - start * pps, width: w + 0.5, height: h }} />);
    return <div className="tl-film" style={{ height: h }}>{tiles}</div>;
});

const KEYS: [string, string][] = [
    ['Space', 'Play or pause'],
    ['Ctrl K', 'Split at the playhead'],
    ['C / V', 'Cutting tool / normal mouse'],
    ['Q / W', 'Cut the start / end up to the playhead'],
    ['Delete', 'Delete what is selected'],
    ['Ctrl D', 'Copy a zoom, text or sound'],
    ['T / Z', 'Add text / add a zoom'],
    ['M', 'Marker'],
    ['Ctrl Z / Y', 'Undo / redo'],
    ['← →', 'One frame (Shift: one second)'],
    ['↑ ↓', 'Previous / next cut'],
    ['J K L', 'Back / pause / play'],
    ['S', 'Snapping on or off'],
    ['Ctrl scroll', 'Zoom the timeline'],
    ['\\', 'Show the whole clip']
];

export function timecode(t: number) {
    const s = Math.max(0, t);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = Math.floor(s % 60);
    const f = Math.floor((s - Math.floor(s)) * FPS);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}:${String(f).padStart(2, '0')}`;
}
const snapFrame = (t: number) => Math.round(t * FPS) / FPS;

const Timeline = forwardRef<TimelineApi, Props>(function Timeline(p, ref) {
    const { clip } = p;
    const [compact, setCompact] = useState(() => window.matchMedia(COMPACT).matches);
    useEffect(() => {
        const mq = window.matchMedia(COMPACT);
        const on = () => setCompact(mq.matches);
        on();
        mq.addEventListener('change', on);
        return () => mq.removeEventListener('change', on);
    }, []);
    const [size, setSize] = useState(() => Math.max(0.8, Math.min(2.2, +(localStorage.getItem(SIZE_KEY) ?? 1) || 1)));
    const rootRef = useRef<HTMLDivElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const playheadRef = useRef<HTMLDivElement>(null);
    const timecodeRef = useRef<HTMLSpanElement>(null);
    const waveRef = useRef<HTMLCanvasElement>(null);
    const razorLineRef = useRef<HTMLDivElement>(null);
    const peekRef = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(900);
    const [zoom, setZoom] = useState(1);
    const [tool, setTool] = useState<'select' | 'razor'>('select');
    const [snap, setSnap] = useState(true);
    const [menu, setMenu] = useState<null | { kind: 'part' | 'effect' | 'sound' | 'keys'; x: number; y: number; segId?: string }>(null);
    // the part of the timeline that is on screen, in big steps: scrolling only re-renders now and then
    const [viewX, setViewX] = useState(0);
    const [hint, setHint] = useState<null | { x: number; y: number; text: string }>(null);
    const snapLineRef = useRef<HTMLDivElement>(null);
    const snapHit = useRef<number | null>(null);
    const drag = useRef<null | { kind: string; startX: number; startScroll: number; orig: Clip; index?: number; segId?: string; moved: boolean }>(null);
    const [dragging, setDragging] = useState(false);
    const outNow = useRef(0);

    const segs = useMemo(() => segmentsOf(clip), [clip]);
    const spans = useMemo(() => keptSegments(clip), [clip]);
    const outLen = spans.reduce((a, s) => a + s.end - s.start, 0);
    const replay = replayLength(clip);
    const freeze = clip.freeze && clip.freeze.seconds > 0 ? clip.freeze.seconds : 0;
    const seqLen = outLen + replay + freeze;

    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        const ro = new ResizeObserver(() => setWidth(el.clientWidth - HEAD_W));
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    // ---------- scale ----------
    const wantFit = Math.max(0.05, (Math.max(260, width) - PAD * 2) / Math.max(1, seqLen));
    // while something is dragged the scale stands still; afterwards it glides to the new length
    const [heldFit, setHeldFit] = useState<number | null>(null);
    const fitRaf = useRef(0);
    const lastFit = useRef({ id: clip.id, len: seqLen, width, fit: wantFit });
    const fitPps = heldFit ?? wantFit;
    useLayoutEffect(() => {
        const was = lastFit.current;
        if (dragging) return;
        if (was.id === clip.id && was.width === width && Math.abs(was.len - seqLen) > 0.001) {
            const from = was.fit;
            setHeldFit(from);
            glide(fitRaf, 200, (k) => setHeldFit(k < 1 ? from + (wantFit - from) * k : null));
        } else {
            cancelAnimationFrame(fitRaf.current);
            setHeldFit(null);
        }
        lastFit.current = { id: clip.id, len: seqLen, width, fit: wantFit };
    }, [seqLen, width, clip.id, dragging]);
    useEffect(() => () => { cancelAnimationFrame(fitRaf.current); cancelAnimationFrame(zoomRaf.current); cancelAnimationFrame(moveRaf.current); }, []);

    // long videos need much more zoom to reach frame level
    const MAXZ = Math.max(40, 300 / fitPps);
    const pps = fitPps * zoom;
    const X = useCallback((outT: number) => PAD + outT * pps, [pps]);
    const contentW = Math.max(width, PAD * 2 + (seqLen + (dragging ? 5 : 0)) * pps);
    const outOf = (src: number) => toOutputClamped(clip, src, spans);
    const srcOf = (out: number) => toSource(clip, out, spans);
    const segOut = useMemo(() => {
        let acc = 0;
        return segs.map((s) => {
            const r = { seg: s, start: acc, end: acc + (s.end - s.start) };
            acc = r.end;
            return r;
        });
    }, [segs]);
    const viewL = viewX - 400;
    const viewR = viewX + width + 700;
    const onScreen = (a: number, b: number) => X(b) > viewL && X(a) < viewR;

    // ---------- zooming: one point (mouse, playhead or middle) stays where it is on screen ----------
    const zoomRaf = useRef(0);
    const zoomGoal = useRef(1);
    const anchor = useRef<null | { t: number; px: number }>(null);
    function zoomTo(goal: number, opts: { clientX?: number; smooth?: boolean } = {}) {
        const el = scrollRef.current;
        if (!el) return;
        const to = Math.max(1, Math.min(MAXZ, goal));
        zoomGoal.current = to;
        const head = X(outNow.current) - el.scrollLeft;
        const px = opts.clientX !== undefined ? opts.clientX - el.getBoundingClientRect().left - HEAD_W : head >= 0 && head <= width ? head : width / 2;
        const t = (el.scrollLeft + px - PAD) / pps;
        cancelAnimationFrame(zoomRaf.current);
        if (!opts.smooth) {
            anchor.current = { t, px };
            return setZoom(to);
        }
        const from = Math.log(zoom);
        glide(zoomRaf, 180, (k) => {
            anchor.current = { t, px };
            setZoom(k < 1 ? Math.exp(from + (Math.log(to) - from) * k) : to);
        });
    }
    useLayoutEffect(() => {
        const a = anchor.current;
        const el = scrollRef.current;
        if (a && el) el.scrollLeft = PAD + a.t * pps - a.px;
        anchor.current = null;
    }, [pps]);
    const zoomRef = useRef(zoomTo);
    zoomRef.current = zoomTo;
    useEffect(() => {
        // React can't stop the browser from zooming the whole page on Ctrl+scroll, a plain listener can
        const el = scrollRef.current;
        if (!el) return;
        const onWheel = (e: WheelEvent) => {
            const dy = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
            lastTouch.current = performance.now();
            if (e.ctrlKey || e.metaKey) {
                e.preventDefault();
                zoomRef.current(zoomGoal.current * Math.exp(-Math.max(-120, Math.min(120, dy)) * 0.0022), { clientX: e.clientX });
            } else if (!e.shiftKey && Math.abs(dy) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth + 1) {
                e.preventDefault();
                el.scrollLeft += dy;
            }
        };
        el.addEventListener('wheel', onWheel, { passive: false });
        return () => el.removeEventListener('wheel', onWheel);
    }, []);

    // ---------- playhead: moves every frame without re-rendering React ----------
    const lastTouch = useRef(0);
    const capNow = useRef(-1);
    const capTimes = useMemo(() => groupTimes(p.groups).map((c) => ({ start: toOutputClamped(clip, c.start, spans), end: toOutputClamped(clip, c.end, spans) })), [p.groups, clip, spans]);
    const lightCaption = (outT: number) => {
        let i = -1;
        for (let lo = 0, hi = capTimes.length - 1; lo <= hi; ) {
            const m = (lo + hi) >> 1;
            if (capTimes[m].start <= outT) {
                i = m;
                lo = m + 1;
            } else hi = m - 1;
        }
        if (i >= 0 && outT >= capTimes[i].end) i = -1;
        if (i === capNow.current) return;
        const root = scrollRef.current;
        root?.querySelector('.tl-cap-now')?.classList.remove('tl-cap-now');
        root?.querySelector(`[data-cap="${i}"]`)?.classList.add('tl-cap-now');
        capNow.current = i;
    };
    useImperativeHandle(ref, () => ({
        setPlayhead(outT: number) {
            outNow.current = outT;
            if (playheadRef.current) playheadRef.current.style.transform = `translate3d(${X(outT)}px,0,0)`;
            if (timecodeRef.current) timecodeRef.current.textContent = clock(outT, true);
            lightCaption(outT);
            const el = scrollRef.current;
            // while playing, a zoomed-in timeline glides along with the playhead (unless you just scrolled it yourself)
            if (el && p.playing && !drag.current && performance.now() - lastTouch.current > 2500) {
                const x = X(outT) - el.scrollLeft;
                if (x < 0 || x > width) el.scrollLeft = Math.max(0, X(outT) - width / 4);
                else if (x > width * 0.6) el.scrollLeft += Math.max(1, (x - width * 0.6) * 0.12);
            }
        }
    }));
    useLayoutEffect(() => {
        if (playheadRef.current) playheadRef.current.style.transform = `translate3d(${X(outNow.current)}px,0,0)`;
    }, [X]);
    // a re-render can draw a caption block afresh: light the right one again
    useLayoutEffect(() => {
        capNow.current = -2;
        lightCaption(outNow.current);
    });

    // ---------- rows: overlapping things get their own lane ----------
    const visible = (src: number) => toOutput(clip, src, spans) !== null;
    const title = clip.hookTitle && clip.hookTitle.text.trim() ? Math.min(outLen, clip.hookTitle.seconds) : 0;
    const nZooms = clip.zooms?.length ?? 0;
    const nShakes = clip.shakes?.length ?? 0;
    /** the hand-placed effects come after everything else in the Effects row */
    const looksFrom = nZooms + nShakes + (replay > 0 ? 1 : 0) + (freeze > 0 ? 1 : 0);
    const spanPx = (a: number, b: number) => ({ l: X(a), r: Math.max(X(b), X(a) + 14) });
    const heldLanes = useRef<Lanes[]>([]);
    const fresh = [
        inLanes([...(title > 0 ? [spanPx(0, title)] : []), ...(clip.stickers ?? []).map((s) => spanPx(outOf(s.start), outOf(s.end)))]),
        inLanes([
            ...(clip.zooms ?? []).map((z) => spanPx(outOf(z.start), outOf(z.end))),
            ...(clip.shakes ?? []).map((s) => ({ l: X(outOf(s.t)), r: X(outOf(s.t)) + 30 + (SHAKES.find((k) => k.id === s.kind)?.label.length ?? 5) * 6.5 })),
            ...(replay > 0 ? [spanPx(outLen, outLen + replay)] : []),
            ...(freeze > 0 ? [spanPx(outLen + replay, seqLen)] : []),
            ...(clip.looks ?? []).map((l) => spanPx(outOf(l.start), outOf(l.end)))
        ]),
        inLanes((clip.sfx ?? []).map((s) => ({ l: X(outOf(s.t)), r: X(outOf(s.t)) + 30 + (SFX_KINDS.find((k) => k.id === s.kind)?.label.length ?? 5) * 6.5 })), p.hasMusic ? 1 : 0)
    ];
    // rows don't jump around while something is being dragged
    if (!dragging || heldLanes.current.some((l, i) => l.of.length !== fresh[i].of.length)) heldLanes.current = fresh;
    const [textLanes, fxLanes, sndLanes] = heldLanes.current;
    const laneCount = { text: textLanes.count, fx: fxLanes.count, snd: sndLanes.count };
    const rows = rowLayout(compact, size, laneCount);

    // ---------- editing ----------
    const selectedIds = p.selection?.type === 'segs' ? p.selection.ids : [];
    const commitSegs = (next: Seg[], begin = true) => {
        if (begin) p.onBeginEdit();
        p.onUpdate(withSegs(clip, next));
    };

    function splitAt(outT: number) {
        const t = snapFrame(outT);
        const hit = segOut.find((r) => t > r.start + 0.05 && t < r.end - 0.05);
        if (!hit) return;
        const at = hit.seg.start + (t - hit.start);
        const next = segs.flatMap((s) => (s.id === hit.seg.id ? [{ ...s, end: at }, { ...s, id: newSegId(), start: at }] : [s]));
        commitSegs(next);
    }

    function rippleDelete(ids: string[]) {
        const next = segs.filter((s) => !ids.includes(s.id));
        if (!next.length) return; // never delete everything
        commitSegs(next);
        p.setSelection(null);
    }

    function setLayout(ids: string[], layout: Layout | 'default') {
        commitSegs(segs.map((s) => (ids.includes(s.id) ? { ...s, layout: layout === 'default' ? undefined : layout } : s)));
    }

    function deleteSelection() {
        const s = p.selection;
        if (!s) return;
        if (s.type === 'segs') return rippleDelete(s.ids);
        if (s.type === 'caption') return p.setSelection(null);
        p.onBeginEdit();
        if (s.type === 'zoom') p.onUpdate({ zooms: (clip.zooms ?? []).filter((_, i) => i !== s.i) });
        else if (s.type === 'sfx') p.onUpdate({ sfx: (clip.sfx ?? []).filter((_, i) => i !== s.i) });
        else if (s.type === 'shake') p.onUpdate({ shakes: (clip.shakes ?? []).filter((_, i) => i !== s.i) });
        else if (s.type === 'sticker') p.onUpdate({ stickers: (clip.stickers ?? []).filter((_, i) => i !== s.i) });
        else if (s.type === 'look') p.onUpdate({ looks: (clip.looks ?? []).filter((_, i) => i !== s.i) });
        p.setSelection(null);
    }

    /** a copy of the selected zoom, text or effect, right after it */
    const canCopy = p.selection?.type === 'zoom' || p.selection?.type === 'sticker' || p.selection?.type === 'sfx' || p.selection?.type === 'shake' || p.selection?.type === 'look';
    function copySelection() {
        const s = p.selection;
        if (!s || s.type === 'segs' || s.type === 'caption') return;
        const span = (a: number, b: number) => {
            const len = outOf(b) - outOf(a);
            const at = Math.max(0, Math.min(outLen - len, outOf(b) + 0.1));
            return { start: srcOf(at), end: srcOf(at + len) };
        };
        const point = (t: number) => srcOf(Math.min(Math.max(0, outLen - 0.05), outOf(t) + 1));
        const add = <T,>(list: T[] | undefined, make: (x: T) => T) => (list?.[s.i] ? [...list, make(list[s.i])] : undefined);
        const zooms = s.type === 'zoom' ? add(clip.zooms, (z) => ({ ...z, ...span(z.start, z.end) })) : undefined;
        const stickers = s.type === 'sticker' ? add(clip.stickers, (x) => ({ ...x, id: `st${Date.now().toString(36)}`, ...span(x.start, x.end) })) : undefined;
        const sfx = s.type === 'sfx' ? add(clip.sfx, (x) => ({ ...x, t: point(x.t) })) : undefined;
        const shakes = s.type === 'shake' ? add(clip.shakes, (x) => ({ ...x, t: point(x.t) })) : undefined;
        const looks = s.type === 'look' ? add(clip.looks, (l) => ({ ...l, ...span(l.start, l.end) })) : undefined;
        const list = zooms ?? stickers ?? sfx ?? shakes ?? looks;
        if (!list) return;
        p.onBeginEdit();
        p.onUpdate({ ...(zooms && { zooms }), ...(stickers && { stickers }), ...(sfx && { sfx }), ...(shakes && { shakes }), ...(looks && { looks }) });
        p.setSelection({ type: s.type, i: list.length - 1 });
    }

    /** a sound or a shake at the playhead */
    function addPoint(what: { sfx: SfxKind } | { shake: 'shake' | 'flash' | 'both' }) {
        const t = srcOf(Math.min(outNow.current, Math.max(0, outLen - 0.05)));
        p.onBeginEdit();
        if ('sfx' in what) {
            const sfx = [...(clip.sfx ?? []), { t, kind: what.sfx }];
            p.onUpdate({ sfx });
            p.setSelection({ type: 'sfx', i: sfx.length - 1 });
        } else {
            const shakes = [...(clip.shakes ?? []), { t, kind: what.shake }];
            p.onUpdate({ shakes });
            p.setSelection({ type: 'shake', i: shakes.length - 1 });
        }
    }

    /** an effect from the playhead on */
    function addLook(kind: LookKind) {
        const from = Math.max(0, Math.min(outNow.current, outLen - 0.5));
        const looks = [...(clip.looks ?? []), { kind, amount: lookAmount(kind), start: srcOf(from), end: srcOf(Math.min(outLen, from + LOOK_SECONDS)) }];
        p.onBeginEdit();
        p.onUpdate({ looks });
        p.setSelection({ type: 'look', i: looks.length - 1 });
    }

    /** the layout menu, for the selected parts or else the one under the playhead */
    function openMenu(e: React.MouseEvent, kind: 'part' | 'effect' | 'sound' | 'keys') {
        if (menu?.kind === kind) return setMenu(null);
        const r = e.currentTarget.getBoundingClientRect();
        let segId: string | undefined;
        if (kind === 'part') {
            segId = selectedIds[0] ?? (segOut.find((x) => outNow.current < x.end) ?? segOut[segOut.length - 1]).seg.id;
            if (!selectedIds.length) p.setSelection({ type: 'segs', ids: [segId] });
        }
        setMenu({ kind, x: r.left, y: r.bottom + 6, segId });
    }

    /** Q / W: remove from the start of the part under the playhead up to it, or from it to the part's end */
    function trimToPlayhead(side: 'start' | 'end') {
        const t = snapFrame(outNow.current);
        const hit = segOut.find((r) => t >= r.start - 0.001 && t <= r.end + 0.001);
        if (!hit) return;
        const at = hit.seg.start + (t - hit.start);
        const next = segs.flatMap((s) => {
            if (s.id !== hit.seg.id) return [s];
            const n = side === 'start' ? { ...s, start: at } : { ...s, end: at };
            return n.end - n.start < 0.2 ? [] : [n];
        });
        if (!next.length) return;
        commitSegs(next);
        // the gap closes, so the playhead stays on the new cut
        p.onSeekOut(side === 'start' ? hit.start : Math.max(0, t - 0.01));
    }

    /** take more of the video before the first part or after the last one */
    function extend(side: 'before' | 'after', secs = 5) {
        const list = [...segs];
        if (side === 'before') list[0] = { ...list[0], start: Math.max(0, list[0].start - secs) };
        else list[list.length - 1] = { ...list[list.length - 1], end: Math.min(p.duration, list[list.length - 1].end + secs) };
        commitSegs(list);
    }

    const markers = clip.markers ?? [];
    function toggleMarker() {
        const src = srcOf(outNow.current);
        const near = markers.find((m) => Math.abs(outOf(m) - outNow.current) < 0.15);
        p.onBeginEdit();
        p.onUpdate({ markers: near !== undefined ? markers.filter((m) => m !== near) : [...markers, src].sort((a, b) => a - b) });
    }

    /** a text box at the playhead for 3 seconds (edit it in the Effects tab, drag it on the video) */
    function addText() {
        const a = Math.min(outNow.current, Math.max(0, outLen - 0.5));
        const st = { id: `st${Date.now().toString(36)}`, text: 'Your text', start: srcOf(a), end: srcOf(Math.min(outLen, a + 3)), x: 0.5, y: 0.3, size: 0.07, color: '#ffffff', box: false };
        const list = [...(clip.stickers ?? []), st];
        p.onBeginEdit();
        p.onUpdate({ stickers: list });
        p.setSelection({ type: 'sticker', i: list.length - 1 });
    }

    function addZoomAtPlayhead() {
        // at the very end there is no room after the playhead: it starts a little earlier
        const from = Math.min(outNow.current, Math.max(0, outLen - 0.5));
        const z = { start: srcOf(from), end: srcOf(Math.min(outLen, from + 1.5)), scale: 1.25 };
        const list = [...(clip.zooms ?? []), z].sort((a, b) => a.start - b.start);
        p.onBeginEdit();
        p.onUpdate({ zooms: list });
        p.setSelection({ type: 'zoom', i: list.indexOf(z) });
    }

    const editPoints = useMemo(() => [0, ...segOut.map((r) => r.end), ...markers.map((m) => toOutputClamped(clip, m, spans)), seqLen].sort((a, b) => a - b), [segOut, seqLen, markers, clip, spans]);
    const fit = () => {
        zoomTo(1, { smooth: true });
    };

    // ---------- keyboard (Premiere-style) ----------
    const keys = useRef({ splitAt, deleteSelection, addZoomAtPlayhead, fit, p, editPoints, outLen, trimToPlayhead, toggleMarker, addText, copySelection });
    keys.current = { splitAt, deleteSelection, addZoomAtPlayhead, fit, p, editPoints, outLen, trimToPlayhead, toggleMarker, addText, copySelection };
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const el = e.target as HTMLElement;
            const tag = el?.tagName;
            // sliders, checkboxes and colours don't take text: shortcuts keep working after using one, except the keys it uses itself
            const kind = tag === 'INPUT' ? (el as HTMLInputElement).type : '';
            const usesKey = kind === 'range' ? /^(Arrow|Home|End|Page)/.test(e.key) : /^(checkbox|radio|color)$/.test(kind) ? /^( |Enter|Arrow)/.test(e.key) : true;
            if (tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && usesKey)) return;
            const k = keys.current;
            const ctrl = e.ctrlKey || e.metaKey;
            const now = outNow.current;
            const key = e.key.toLowerCase();
            if (e.key === ' ') {
                e.preventDefault();
                k.p.onTogglePlay();
            } else if (key === 'k' && ctrl) {
                e.preventDefault();
                k.splitAt(now);
            } else if (key === 'd' && ctrl) {
                e.preventDefault();
                k.copySelection();
            } else if (key === 'k') k.p.onPause();
            else if (key === 'l') k.p.onPlay();
            else if (key === 'j') {
                k.p.onPause();
                k.p.onSeekOut(Math.max(0, now - 1));
            } else if (key === 'v' && !ctrl) setTool('select');
            else if (key === 'c' && !ctrl) setTool('razor');
            else if (key === 's' && !ctrl) setSnap((x) => !x);
            else if (key === 'q' && !ctrl) k.trimToPlayhead('start');
            else if (key === 'w' && !ctrl) k.trimToPlayhead('end');
            else if (key === 'm' && !ctrl) k.toggleMarker();
            else if (key === 't' && !ctrl) k.addText();
            else if (key === 'z' && !ctrl) k.addZoomAtPlayhead();
            else if ((key === 'y' && ctrl) || (key === 'z' && ctrl && e.shiftKey)) {
                e.preventDefault();
                k.p.onRedo();
            } else if (key === 'z' && ctrl) {
                e.preventDefault();
                k.p.onUndo();
            } else if (e.key === 'Delete' || e.key === 'Backspace') {
                e.preventDefault();
                k.deleteSelection();
            } else if (e.key === 'Escape') {
                k.p.setSelection(null);
                setMenu(null);
            } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                k.p.onSeekOut(Math.max(0, now - (e.shiftKey ? 1 : 1 / FPS)));
            } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                k.p.onSeekOut(now + (e.shiftKey ? 1 : 1 / FPS));
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                const prev = [...k.editPoints].reverse().find((x) => x < now - 0.02);
                k.p.onSeekOut(prev ?? 0);
            } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                const next = k.editPoints.find((x) => x > now + 0.02);
                if (next !== undefined) k.p.onSeekOut(Math.min(next, k.outLen - 0.01));
            } else if (e.key === 'Home') k.p.onSeekOut(0);
            else if (e.key === 'End') k.p.onSeekOut(Math.max(0, k.outLen - 0.05));
            else if ((e.key === '=' || e.key === '+') && !ctrl) zoomRef.current(zoomGoal.current * 1.35, { smooth: true });
            else if (e.key === '-' && !ctrl) zoomRef.current(zoomGoal.current / 1.35, { smooth: true });
            else if (e.key === '\\') k.fit();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    // ---------- pointer handling ----------
    const xToOut = (clientX: number) => {
        const el = scrollRef.current!;
        const r = el.getBoundingClientRect();
        return (clientX - r.left + el.scrollLeft - HEAD_W - PAD) / pps;
    };
    /** snap a sequence time to the playhead and edit points */
    const snapOut = (t: number) => {
        if (!snap) return t;
        const cands = [outNow.current, ...editPoints];
        let best = t;
        let dist = 8 / pps;
        for (const c of cands)
            if (Math.abs(c - t) < dist) {
                dist = Math.abs(c - t);
                best = c;
            }
        snapHit.current = best !== t ? best : null;
        return best;
    };

    function startDrag(e: React.PointerEvent, kind: string, extra: { index?: number; segId?: string } = {}) {
        e.stopPropagation();
        if (e.button !== 0) return;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        drag.current = { kind, startX: e.clientX, startScroll: scrollRef.current?.scrollLeft ?? 0, orig: clip, moved: false, ...extra };
        lastTouch.current = performance.now();
    }

    // the mouse can report far more often than the screen draws: one update per frame is enough
    const mouse = useRef({ clientX: 0, clientY: 0 });
    const moveRaf = useRef(0);
    const followRef = useRef(() => {});
    followRef.current = followMouse;
    function onPointerMove(e: React.PointerEvent) {
        mouse.current = { clientX: e.clientX, clientY: e.clientY };
        if (tool === 'razor' && razorLineRef.current) {
            const t = Math.max(0, Math.min(outLen, snapOut(xToOut(e.clientX))));
            razorLineRef.current.style.transform = `translateX(${X(t)}px)`;
            razorLineRef.current.style.opacity = '1';
        }
        if (drag.current && !moveRaf.current) moveRaf.current = requestAnimationFrame(onFrame);
    }
    function onFrame() {
        moveRaf.current = 0;
        followRef.current();
        // near the edge of a zoomed-in timeline it scrolls along
        const el = scrollRef.current;
        if (!el || !drag.current?.moved || el.scrollWidth <= el.clientWidth + 1) return;
        const r = el.getBoundingClientRect();
        const x = mouse.current.clientX;
        const push = x > r.right - 36 ? x - r.right + 36 : x < r.left + HEAD_W + 24 ? x - r.left - HEAD_W - 24 : 0;
        if (!push) return;
        const before = el.scrollLeft;
        el.scrollLeft += Math.max(-24, Math.min(24, push * 0.4));
        if (el.scrollLeft !== before) moveRaf.current = requestAnimationFrame(onFrame);
    }
    function followMouse() {
        const e = mouse.current;
        const d = drag.current;
        if (!d) return;
        const dx = e.clientX - d.startX + (scrollRef.current?.scrollLeft ?? 0) - d.startScroll;
        if (!d.moved) {
            if (Math.abs(dx) < 3 && d.kind !== 'scrub') return;
            d.moved = true;
            if (d.kind !== 'scrub') {
                setHeldFit(fitPps);
                cancelAnimationFrame(fitRaf.current);
                setDragging(true);
                if (d.kind !== 'caption') p.onBeginEdit();
            }
        }
        const o = d.orig;
        const oSpans = keptSegments(o);
        const dt = dx / pps;
        const toSrc = (out: number) => toSource(o, out, oSpans);
        const toOut = (src: number) => toOutputClamped(o, src, oSpans);

        if (d.kind === 'scrub') return p.onSeekOut(Math.max(0, Math.min(seqLen, xToOut(e.clientX))));
        snapHit.current = null;
        const showSnap = () => {
            const el = snapLineRef.current;
            if (!el) return;
            el.style.opacity = snapHit.current !== null ? '1' : '0';
            if (snapHit.current !== null) el.style.transform = `translateX(${X(snapHit.current)}px)`;
        };
        const label = (text: string) => setHint({ x: e.clientX, y: e.clientY, text });

        if (d.kind === 'caption' && d.index !== undefined) {
            const from = capFrom.current;
            const ok = p.onMoveCaption(d.index, snapOut(from + dt) - from);
            label(ok ? 'Caption moved' : "This caption runs across a cut, so it can't be moved");
            if (ok) showSnap();
            return;
        }

        if ((d.kind === 'trim-l' || d.kind === 'trim-r') && d.segId) {
            const list = segmentsOf(o);
            const i = list.findIndex((s) => s.id === d.segId);
            const s = list[i];
            if (!s) return;
            const prev = list[i - 1];
            const next = list[i + 1];
            if (d.kind === 'trim-l') {
                // the edit point moves on screen; snapping is done in sequence time
                const segStartOut = toOut(s.start);
                const want = snapOut(segStartOut + dt) - segStartOut;
                const ns = Math.max(prev ? prev.end : 0, Math.min(s.end - 0.2, s.start + want));
                list[i] = { ...s, start: snapFrame(ns) };
            } else {
                const segEndOut = toOut(s.end);
                const want = snapOut(segEndOut + dt) - segEndOut;
                const ne = Math.min(next ? next.start : p.duration, Math.max(s.start + 0.2, s.end + want));
                list[i] = { ...s, end: snapFrame(ne) };
            }
            p.onUpdate(withSegs(o, list));
            const len = list[i].end - list[i].start;
            const diff = len - (s.end - s.start);
            label(`Part ${i + 1}: ${len.toFixed(2)}s (${diff >= 0 ? '+' : '−'}${Math.abs(diff).toFixed(2)}s)`);
            showSnap();
            return;
        }

        const moveSpan = (start: number, end: number, mode: string) => {
            const a = toOut(start);
            const b = toOut(end);
            let na = a;
            let nb = b;
            if (mode === 'move') {
                na = Math.max(0, Math.min(outLen - (b - a), snapOut(a + dt)));
                nb = na + (b - a);
            } else if (mode === 'l') na = Math.max(0, Math.min(b - 0.2, snapOut(a + dt)));
            else nb = Math.min(outLen, Math.max(a + 0.2, snapOut(b + dt)));
            return { start: toSrc(na), end: toSrc(nb) };
        };
        if (d.kind.startsWith('zoom-') && d.index !== undefined) {
            const z = (o.zooms ?? [])[d.index];
            if (!z) return;
            const list = [...(o.zooms ?? [])];
            list[d.index] = { ...z, ...moveSpan(z.start, z.end, d.kind.slice(5)) };
            p.onUpdate({ zooms: list });
            label(`Zoom at ${clock(toOutputClamped(o, list[d.index].start, oSpans), true)}, ${(list[d.index].end - list[d.index].start).toFixed(2)}s long`);
            showSnap();
        } else if (d.kind.startsWith('look-') && d.index !== undefined) {
            const l = (o.looks ?? [])[d.index];
            if (!l) return;
            const list = [...(o.looks ?? [])];
            list[d.index] = { ...l, ...moveSpan(l.start, l.end, d.kind.slice(5)) };
            p.onUpdate({ looks: list });
            label(`${lookRecipe(l.kind)?.label ?? 'Effect'} at ${clock(toOut(list[d.index].start), true)}, ${(toOut(list[d.index].end) - toOut(list[d.index].start)).toFixed(2)}s long`);
            showSnap();
        } else if (d.kind.startsWith('sticker-') && d.index !== undefined) {
            const st = (o.stickers ?? [])[d.index];
            if (!st) return;
            const list = [...(o.stickers ?? [])];
            list[d.index] = { ...st, ...moveSpan(st.start, st.end, d.kind.slice(8)) };
            p.onUpdate({ stickers: list });
            label(`Text ${(list[d.index].end - list[d.index].start).toFixed(2)}s`);
            showSnap();
        } else if (d.kind === 'sfx' && d.index !== undefined) {
            const list = [...(o.sfx ?? [])];
            list[d.index] = { ...list[d.index], t: toSrc(Math.max(0, Math.min(outLen, snapOut(toOut(list[d.index].t) + dt)))) };
            p.onUpdate({ sfx: list });
            label(clock(toOutputClamped(o, list[d.index].t, oSpans), true));
            showSnap();
        } else if (d.kind === 'shake' && d.index !== undefined) {
            const list = [...(o.shakes ?? [])];
            list[d.index] = { ...list[d.index], t: toSrc(Math.max(0, Math.min(outLen, snapOut(toOut(list[d.index].t) + dt)))) };
            p.onUpdate({ shakes: list });
            label(clock(toOutputClamped(o, list[d.index].t, oSpans), true));
            showSnap();
        } else if (d.kind === 'title' && o.hookTitle) {
            p.onUpdate({ hookTitle: { ...o.hookTitle, seconds: Math.max(0.5, Math.min(15, snapFrame(o.hookTitle.seconds + dt))) } });
        } else if (d.kind === 'freeze' && o.freeze) {
            p.onUpdate({ freeze: { ...o.freeze, seconds: Math.max(0.5, Math.min(6, snapFrame(o.freeze.seconds + dt))) } });
        }
    }

    const capFrom = useRef(0);
    /** true right after a drag, so letting go doesn't also count as a click */
    const justDragged = useRef(false);
    function onPointerUp() {
        const d = drag.current;
        if (!d) return;
        if (moveRaf.current) {
            cancelAnimationFrame(moveRaf.current);
            moveRaf.current = 0;
            followMouse();
        }
        justDragged.current = d.moved;
        setTimeout(() => (justDragged.current = false), 0);
        if (d.kind === 'caption') p.onMoveCaption(d.index ?? 0, null);
        drag.current = null;
        setDragging(false);
        setHint(null);
        if (snapLineRef.current) snapLineRef.current.style.opacity = '0';
    }
    /** drag the top edge to make the whole timeline taller or smaller */
    function startResize(e: React.PointerEvent) {
        const y0 = e.clientY;
        const s0 = size;
        const full = rowLayout(compact, 2, laneCount).total - rowLayout(compact, 1, laneCount).total;
        const el = e.currentTarget as HTMLElement;
        el.setPointerCapture(e.pointerId);
        let now = s0;
        const move = (ev: PointerEvent) => {
            // the video above always keeps some room
            const most = 1 + (window.innerHeight * 0.55 - rowLayout(compact, 1, laneCount).total) / full;
            now = Math.max(0.8, Math.min(2.2, Math.max(1, most), s0 + (y0 - ev.clientY) / full));
            setSize(now);
        };
        const up = () => {
            el.removeEventListener('pointermove', move);
            el.removeEventListener('pointerup', up);
            el.removeEventListener('pointercancel', up);
            localStorage.setItem(SIZE_KEY, String(now));
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
    }

    function clickSeg(e: React.MouseEvent, id: string) {
        e.stopPropagation();
        setMenu(null);
        if (justDragged.current) return;
        if (tool === 'razor') return splitAt(snapOut(xToOut(e.clientX)));
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
            const ids = selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id];
            p.setSelection(ids.length ? { type: 'segs', ids } : null);
        } else p.setSelection({ type: 'segs', ids: [id] });
    }

    /** menus open next to the button, but always fully on screen */
    const placeMenu = (el: HTMLDivElement | null) => {
        if (!el || !menu) return;
        el.style.left = `${Math.max(8, Math.min(menu.x, window.innerWidth - el.offsetWidth - 8))}px`;
        el.style.top = `${Math.max(8, Math.min(menu.y, window.innerHeight - el.offsetHeight - 8))}px`;
    };

    // ---------- sound: drawn as water at the bottom of the video, only for what is on screen ----------
    const waveH = p.energy ? Math.round(rows.row('video').h * 0.34) : 0;
    const filmH = rows.row('video').h - 8 - waveH;
    const waveL = Math.max(0, viewL);
    const waveSel = tool === 'select' ? selectedIds : [];
    const waveW = Math.max(1, Math.min(contentW, viewR) - waveL);
    useEffect(() => {
        const c = waveRef.current;
        if (!c || !p.energy || !waveH) return;
        const { db, step } = p.energy;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        c.width = Math.ceil(waveW * dpr);
        c.height = Math.ceil(waveH * dpr);
        const ctx = c.getContext('2d')!;
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, waveW, waveH);
        const water = ctx.createLinearGradient(0, 0, 0, waveH);
        water.addColorStop(0, '#9fe8ff');
        water.addColorStop(0.35, '#22b8ff');
        water.addColorStop(1, '#0c4f80');
        // the clip's own quiet and loud: a shouty stream still shows waves instead of a full block
        const heard = segs.flatMap((s) => db.slice(Math.floor(s.start / step), Math.ceil(s.end / step))).sort((a, b) => a - b);
        const loud = Math.max(-30, heard[Math.floor(heard.length * 0.98)] ?? -10);
        const quiet = Math.min(loud - 14, Math.max(-55, heard[Math.floor(heard.length * 0.05)] ?? -55) - 3);
        for (const r of segOut) {
            const x0 = X(r.start);
            const x1 = X(r.end) - 2;
            if (x1 < waveL || x0 > waveL + waveW) continue;
            const from = Math.max(x0, waveL);
            const to = Math.min(x1, waveL + waveW);
            const top: [number, number][] = [];
            for (let x = from; x < to + 2; x += 2) {
                const a = Math.floor((r.seg.start + (x - x0) / pps) / step);
                const b = Math.max(a + 1, Math.floor((r.seg.start + (x + 2 - x0) / pps) / step));
                let v = -90;
                if (step * pps > 4) {
                    // zoomed in: glide from one measurement to the next
                    const at = (r.seg.start + (x - x0) / pps) / step - 0.5;
                    const i = Math.floor(at);
                    const k = (1 - Math.cos((at - i) * Math.PI)) / 2;
                    v = (db[Math.max(0, i)] ?? -90) * (1 - k) + (db[i + 1] ?? -90) * k;
                } else for (let i = a; i < b; i++) v = Math.max(v, db[i] ?? -90);
                top.push([Math.min(x, to) - waveL, waveH - 2 - Math.max(0, Math.min(1, (v - quiet) / (loud - quiet))) * (waveH - 4)]);
            }
            ctx.beginPath();
            ctx.moveTo(top[0][0], top[0][1]);
            for (let i = 1; i < top.length; i++) ctx.quadraticCurveTo(top[i - 1][0], top[i - 1][1], (top[i - 1][0] + top[i][0]) / 2, (top[i - 1][1] + top[i][1]) / 2);
            ctx.lineTo(top[top.length - 1][0], top[top.length - 1][1]);
            ctx.lineTo(to - waveL, waveH);
            ctx.lineTo(from - waveL, waveH);
            ctx.closePath();
            ctx.fillStyle = water;
            // keep to the part's rounded corners, and clear of the frame and handles of a selected one
            const on = waveSel.includes(r.seg.id);
            ctx.save();
            const cut = new Path2D();
            cut.roundRect(x0 - waveL + (on ? 12 : 0), -40, Math.max(1, x1 - x0 - (on ? 24 : 0)), waveH + 40 - (on ? 3 : 0), on ? 0 : 10);
            ctx.clip(cut);
            ctx.fill();
            ctx.restore();
        }
    }, [p.energy, segOut, X, waveL, waveW, waveH, waveSel.join()]);

    // ruler ticks, only for what is on screen
    const minorEvery = pps > 160 ? 1 / 6 : pps > 60 ? 0.5 : pps > 25 ? 1 : pps > 10 ? 2 : pps > 4 ? 5 : pps > 1.5 ? 15 : pps > 0.5 ? 60 : 300;
    const majorEvery = pps > 160 ? 1 : pps > 60 ? 2 : pps > 25 ? 5 : pps > 10 ? 10 : pps > 4 ? 30 : pps > 1.5 ? 60 : pps > 0.5 ? 300 : 1800;
    const ticks: { t: number; major: boolean }[] = [];
    for (let i = Math.max(0, Math.floor((viewL - PAD) / pps / minorEvery)); i * minorEvery <= Math.min(seqLen + 0.01, (viewR - PAD) / pps); i++) ticks.push({ t: i * minorEvery, major: Math.abs((i * minorEvery) / majorEvery - Math.round((i * minorEvery) / majorEvery)) < 1e-6 });

    const sel = p.selection;
    const picked = (type: string, i: number) => (sel?.type === type && (sel as { i: number }).i === i ? 'tl-selected' : '');
    const selSegs = segs.filter((s) => selectedIds.includes(s.id));
    const menuSegs = selSegs.length ? selSegs : segs.filter((s) => s.id === menu?.segId);
    const selLayout: Layout | 'default' | 'mixed' = menuSegs.length ? (menuSegs.every((s) => s.layout === menuSegs[0].layout) ? menuSegs[0].layout ?? 'default' : 'mixed') : 'default';

    /** where a block sits in its row */
    const box = (id: RowId, lane: number) => {
        const r = rows.row(id);
        const h = (r.h - 6) / Math.max(1, r.lanes);
        return { top: r.top + 3 + lane * h, height: h - (r.lanes > 1 ? 2 : 0) };
    };
    const videoRow = rows.row('video');
    const ready = (kind: string, index?: number) => (e: React.PointerEvent) => startDrag(e, kind, { index });
    /** a block that has a length: drag to move, drag its edges to resize */
    const block = (type: 'zoom' | 'sticker' | 'look', i: number, a: number, b: number, row: RowId, lane: number, title: string, inner: React.ReactNode) =>
        onScreen(a, b) && (
            <div
                key={`${type}${i}`}
                className={`tl-item tl-${type} ${picked(type, i)}`}
                style={{ ...box(row, lane), left: X(a), width: Math.max(12, (b - a) * pps - 2) }}
                onPointerDown={(e) => { p.setSelection({ type, i }); ready(`${type}-move`, i)(e); }}
                title={title}
            >
                {inner}
                <span className="tl-handle tl-handle-l" onPointerDown={(e) => { p.setSelection({ type, i }); ready(`${type}-l`, i)(e); }} />
                <span className="tl-handle tl-handle-r" onPointerDown={(e) => { p.setSelection({ type, i }); ready(`${type}-r`, i)(e); }} />
            </div>
        );
    const tool2 = (label: string, icon: React.ReactNode, title: string, onClick: (e: React.MouseEvent) => void, more: { off?: boolean; on?: boolean; extra?: string } = {}) => (
        <button className={`tl-tool ${more.on ? 'tl-on' : ''} ${more.extra ?? ''}`} onClick={onClick} disabled={more.off} title={title} aria-pressed={more.on}>
            {icon}
            <span>{label}</span>
        </button>
    );
    const empty: Partial<Record<RowId, { label: string; onClick: (e: React.MouseEvent) => void }>> = {
        text: { label: 'Add text', onClick: addText },
        fx: { label: 'Add an effect', onClick: (e) => openMenu(e, 'effect') },
        snd: { label: 'Add a sound', onClick: (e) => openMenu(e, 'sound') }
    };

    return (
        <div ref={rootRef} className="tl-root select-none" onPointerDown={() => menu && setMenu(null)}>
            <div className="tl-grip" onPointerDown={startResize} onDoubleClick={() => { setSize(1); localStorage.removeItem(SIZE_KEY); }} title="Drag to make the timeline taller or smaller (double-click: normal size)" />
            {/* toolbar */}
            <div className="tl-toolbar" onPointerDown={(e) => menu && e.stopPropagation()}>
                <div className="tl-tools">
                    {tool2('Split', <Scissors size={17} />, 'Split at the playhead (Ctrl+K)', () => splitAt(outNow.current))}
                    {tool2('Cut left', <ArrowLeftToLine size={17} />, 'Remove from the start of this part to the playhead (Q)', () => trimToPlayhead('start'))}
                    {tool2('Cut right', <ArrowRightToLine size={17} />, 'Remove from the playhead to the end of this part (W)', () => trimToPlayhead('end'))}
                    {tool2('Delete', <Trash2 size={17} />, 'Delete what is selected; the gap closes (Delete)', deleteSelection, { off: !sel || sel.type === 'caption' })}
                    {tool2('Copy', <Copy size={17} />, 'Copy the selected zoom, effect, text or sound (Ctrl+D)', copySelection, { off: !canCopy })}
                </div>
                <div className="tl-sep" />
                <div className="tl-tools">
                    {tool2('Text', <Type size={17} />, 'Add text at the playhead (T)', addText, { extra: 'tl-c-text' })}
                    {tool2('Zoom', <ZoomIn size={17} />, 'Add a zoom at the playhead (Z)', addZoomAtPlayhead, { extra: 'tl-c-fx' })}
                    {tool2('Effect', <Sparkles size={17} />, 'Add an effect at the playhead: glitch, black & white, VHS, shake…', (e) => openMenu(e, 'effect'), { extra: 'tl-c-fx' })}
                    {tool2('Sound', <Music size={17} />, 'Add a sound effect at the playhead', (e) => openMenu(e, 'sound'), { extra: 'tl-c-snd' })}
                    {tool2('Layout', <LayoutPanelTop size={17} />, 'Change the layout of the selected part', (e) => openMenu(e, 'part'), { extra: 'tl-c-vid' })}
                    {tool2('Marker', <Flag size={17} />, 'Add or remove a marker at the playhead (M)', toggleMarker, { extra: 'tl-rare' })}
                </div>
                <div className="tl-transport">
                    <button className="tl-icon" onClick={() => p.onSeekOut(0)} title="Go to the start (Home)" aria-label="Go to the start"><SkipBack size={16} /></button>
                    <button className="tl-play" onClick={p.onTogglePlay} title="Play / pause (Space)" aria-label="Play or pause">{p.playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" className="translate-x-px" />}</button>
                    <button className="tl-icon" onClick={() => p.onSeekOut(Math.max(0, outLen - 0.05))} title="Go to the end (End)" aria-label="Go to the end"><SkipForward size={16} /></button>
                    <span className="tl-timecode"><b ref={timecodeRef}>0:00.00</b> / {clock(seqLen)}</span>
                </div>
                <div className="tl-tools">
                    {tool2('Undo', <Undo2 size={17} />, 'Undo (Ctrl+Z)', p.onUndo, { off: !p.canUndo })}
                    {tool2('Redo', <Redo2 size={17} />, 'Redo (Ctrl+Shift+Z)', p.onRedo, { off: !p.canRedo })}
                    {tool2('Cutter', <Slice size={17} />, 'Cutting tool: click a part to cut it there (C, and V to stop)', () => setTool(tool === 'razor' ? 'select' : 'razor'), { on: tool === 'razor' })}
                    {tool2('Snap', <Magnet size={17} />, 'Snapping: things click into place at cuts and the playhead (S)', () => setSnap(!snap), { on: snap })}
                    {tool2('Keys', <Keyboard size={17} />, 'Keyboard shortcuts', (e) => openMenu(e, 'keys'), { on: menu?.kind === 'keys', extra: 'tl-rare' })}
                </div>
                <div className="tl-sep" />
                <div className="flex items-center gap-0.5">
                    <button className="tl-icon" onClick={() => zoomTo(zoomGoal.current / 1.5, { smooth: true })} title="Zoom out (-)" aria-label="Zoom the timeline out"><ZoomOut size={16} /></button>
                    <input type="range" min={0} max={1} step={0.001} value={Math.log(zoom) / Math.log(MAXZ)} onChange={(e) => zoomTo(Math.pow(MAXZ, +e.target.value))} onPointerUp={(e) => e.currentTarget.blur()} className="tl-range" aria-label="Timeline zoom" />
                    <button className="tl-icon" onClick={() => zoomTo(zoomGoal.current * 1.5, { smooth: true })} title="Zoom in (+)" aria-label="Zoom the timeline in"><ZoomIn size={16} /></button>
                    <button className="tl-icon" onClick={fit} title="Show the whole clip (\)" aria-label="Show the whole clip"><Maximize2 size={15} /></button>
                </div>
            </div>

            {/* rows */}
            <div
                ref={scrollRef}
                className={`tl-scroll ${tool === 'razor' ? 'tl-razor' : ''} ${dragging ? 'tl-dragging' : ''}`}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onPointerLeave={() => razorLineRef.current && (razorLineRef.current.style.opacity = '0')}
                onScroll={(e) => setViewX(Math.round(e.currentTarget.scrollLeft / 256) * 256)}
            >
                <div className="relative flex" style={{ width: contentW + HEAD_W, height: rows.total }}>
                    {/* row names */}
                    <div className="tl-heads" style={{ width: HEAD_W }}>
                        {rows.rows.map((t) => (
                            <div key={t.id} className={`tl-head tl-head-${t.id} ${t.empty ? 'tl-head-empty' : ''}`} style={{ height: t.h }}>
                                {t.id !== 'ruler' && <><t.icon size={t.empty ? 12 : 15} /><span>{t.name}</span></>}
                            </div>
                        ))}
                    </div>

                    <div
                        className="relative"
                        style={{ width: contentW, height: rows.total }}
                        onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            p.setSelection(null);
                            startDrag(e, 'scrub');
                            p.onSeekOut(Math.max(0, Math.min(seqLen, xToOut(e.clientX))));
                        }}
                    >
                        {rows.rows.slice(1).map((t) => (
                            <div key={t.id} className="tl-lane" style={{ top: t.top, height: t.h }}>
                                {t.empty && empty[t.id] && (
                                    <button className="tl-add" style={{ left: Math.max(0, PAD) }} onPointerDown={(e) => e.stopPropagation()} onClick={empty[t.id]!.onClick}><Plus size={11} /> {empty[t.id]!.label}</button>
                                )}
                            </div>
                        ))}

                        {/* ruler */}
                        <div
                            className="tl-ruler"
                            style={{ height: rows.row('ruler').h }}
                            onPointerDown={(e) => { startDrag(e, 'scrub'); p.onSeekOut(Math.max(0, Math.min(seqLen, xToOut(e.clientX)))); }}
                            onPointerMove={(e) => {
                                // a small picture of that moment above the mouse
                                const el = peekRef.current;
                                if (!el || !p.thumbs.length) return;
                                const t = Math.max(0, Math.min(outLen, xToOut(e.clientX)));
                                const src = srcOf(t);
                                const th = p.thumbs.reduce((a, b) => (Math.abs(b.t - src) < Math.abs(a.t - src) ? b : a));
                                const root = rootRef.current!.getBoundingClientRect();
                                el.style.opacity = '1';
                                el.style.transform = `translate3d(${Math.max(4, Math.min(root.width - 134, e.clientX - root.left - 65))}px,0,0)`;
                                el.style.bottom = `${root.bottom - e.currentTarget.getBoundingClientRect().top + 6}px`;
                                const img = el.firstElementChild as HTMLImageElement;
                                if (img.src !== th.url) img.src = th.url;
                                el.lastElementChild!.textContent = clock(t, true);
                            }}
                            onPointerLeave={() => peekRef.current && (peekRef.current.style.opacity = '0')}
                        >
                            {ticks.map((tk) => (
                                <div key={tk.t} className={`tl-tick ${tk.major ? 'tl-tick-major' : ''}`} style={{ left: X(tk.t) }}>
                                    {tk.major && <span>{clock(tk.t + 0.001)}</span>}
                                </div>
                            ))}
                        </div>

                        {/* text: the hook title and text boxes */}
                        {title > 0 && (
                            <div className="tl-item tl-title" style={{ ...box('text', textLanes.of[0]), left: X(0), width: title * pps - 2 }} onPointerDown={(e) => e.stopPropagation()} title="The hook title. Drag its right edge to change how long it shows.">
                                <Type size={12} /> <span className="truncate">{clip.hookTitle!.text}</span>
                                <span className="tl-handle tl-handle-r" onPointerDown={ready('title')} />
                            </div>
                        )}
                        {(clip.stickers ?? []).map((st, i) =>
                            (visible(st.start) || visible(st.end - 0.01)) &&
                            block('sticker', i, outOf(st.start), outOf(st.end), 'text', textLanes.of[i + (title > 0 ? 1 : 0)], 'Text. Drag to move it, drag the edges to make it longer or shorter.', <><Type size={12} /> <span className="truncate">{st.text}</span></>)
                        )}

                        {/* effects: zooms, shakes, replay, freeze */}
                        {(clip.zooms ?? []).map((z, i) =>
                            (visible(z.start) || visible(z.end - 0.01)) &&
                            block('zoom', i, outOf(z.start), outOf(z.end), 'fx', fxLanes.of[i], 'Zoom. Drag to move it, drag the edges to make it longer or shorter.', <><ZoomIn size={12} /> <span className="truncate">{z.scale.toFixed(1)}×</span></>)
                        )}
                        {(clip.shakes ?? []).map((sh, i) => {
                            const at = outOf(sh.t);
                            if (!visible(sh.t) || !onScreen(at, at + 1)) return null;
                            const k = SHAKES.find((x) => x.id === sh.kind)!;
                            return (
                                <button key={`sh${i}`} className={`tl-item tl-shake ${picked('shake', i)}`} style={{ ...box('fx', fxLanes.of[nZooms + i]), left: X(at) }} onPointerDown={(e) => { p.setSelection({ type: 'shake', i }); ready('shake', i)(e); }} title={`${k.label}. Drag to move it.`}>
                                    {k.icon} {k.label}
                                </button>
                            );
                        })}
                        {replay > 0 && (
                            <div className="tl-item tl-replay" style={{ ...box('fx', fxLanes.of[nZooms + nShakes]), left: X(outLen), width: replay * pps - 2 }} onPointerDown={(e) => e.stopPropagation()} title="Instant replay (plays after the clip)">
                                <FastForward size={12} className="shrink-0 rotate-180" /> <span className="truncate">Replay</span>
                            </div>
                        )}
                        {freeze > 0 && (
                            <div className="tl-item tl-freeze" style={{ ...box('fx', fxLanes.of[nZooms + nShakes + (replay > 0 ? 1 : 0)]), left: X(outLen + replay), width: freeze * pps - 2 }} onPointerDown={(e) => e.stopPropagation()} title="Freeze ending. Drag its right edge to change how long it holds.">
                                <span className="truncate">❄ {clip.freeze?.text || 'Freeze'}</span>
                                <span className="tl-handle tl-handle-r" onPointerDown={ready('freeze')} />
                            </div>
                        )}

                        {(clip.looks ?? []).map((l, i) => {
                            const k = lookRecipe(l.kind);
                            return (visible(l.start) || visible(l.end - 0.01) || outOf(l.end) - outOf(l.start) > 0.02) &&
                                block('look', i, outOf(l.start), outOf(l.end), 'fx', fxLanes.of[looksFrom + i], `${k?.label ?? 'Effect'}. Drag to move it, drag the edges to make it longer or shorter.`, <><span>{k?.icon}</span> <span className="truncate">{k?.label}</span></>);
                        })}

                        {/* the parts of the video, with their sound as water underneath */}
                        {segOut.map((r, idx) => {
                            const s = r.seg;
                            if (!onScreen(r.start, r.end)) return null;
                            const w = Math.max(4, (r.end - r.start) * pps - 2);
                            return (
                                <div
                                    key={s.id}
                                    className={`tl-seg ${selectedIds.includes(s.id) ? 'tl-seg-selected' : ''}`}
                                    style={{ top: videoRow.top + 4, height: videoRow.h - 8, left: X(r.start), width: w }}
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={(e) => clickSeg(e, s.id)}
                                    onDoubleClick={() => p.onSeekOut(r.start)}
                                    onContextMenu={(e) => {
                                        e.preventDefault();
                                        if (!selectedIds.includes(s.id)) p.setSelection({ type: 'segs', ids: [s.id] });
                                        setMenu({ kind: 'part', x: e.clientX, y: e.clientY, segId: s.id });
                                    }}
                                    title="Click to select, right-click for options, drag the edges to trim"
                                >
                                    <Film thumbs={p.thumbs} start={s.start} end={s.end} pps={pps} h={filmH} aspect={p.aspect} from={Math.max(0, viewL - X(r.start))} to={viewR - X(r.start)} />
                                    {w > 34 && (
                                        <div className="tl-seg-label">
                                            <span className={s.layout ? 'tl-seg-own' : ''}><b>{idx + 1}</b>{w > 90 && ` ${layoutName(s.layout ?? p.style.layout)}`}{w > 160 && <i>{(s.end - s.start).toFixed(1)}s</i>}</span>
                                        </div>
                                    )}
                                    {tool === 'select' && (
                                        <>
                                            <span className="tl-trim tl-trim-l" onPointerDown={(e) => startDrag(e, 'trim-l', { segId: s.id })} title="Drag to trim the start" />
                                            <span className="tl-trim tl-trim-r" onPointerDown={(e) => startDrag(e, 'trim-r', { segId: s.id })} title="Drag to trim the end" />
                                        </>
                                    )}
                                </div>
                            );
                        })}
                        {waveH > 0 && <canvas ref={waveRef} className="tl-wave" style={{ top: videoRow.top + 4 + filmH, left: waveL, width: waveW, height: waveH }} />}
                        {waveH > 0 && p.bleeps.map((b, i) =>
                            visible(b.start) && onScreen(outOf(b.start), outOf(b.end)) ? <div key={`b${i}`} className="tl-bleep" style={{ top: videoRow.top + 4 + filmH, height: waveH, left: X(outOf(b.start)), width: Math.max(3, (outOf(b.end) - outOf(b.start)) * pps) }} /> : null
                        )}
                        {p.events.map((e, i) => {
                            const kind = EVENTS[e.type];
                            if (!kind || !visible(e.start) || !onScreen(outOf(e.start), outOf(e.start))) return null;
                            return <span key={`l${i}`} className="tl-event" style={{ top: videoRow.top + videoRow.h - 22, left: X(outOf(e.start)) - 8 }} title={kind.text(e.label)}>{kind.icon}</span>;
                        })}
                        {clip.transition && (clip.transition.kind !== 'none' || clip.transition.sound) &&
                            segOut.slice(1).map((r) => (
                                <span key={`tr${r.seg.id}`} className="tl-trans" style={{ top: videoRow.top + 4 + filmH / 2 - 9, left: X(r.start) - 10 }}>
                                    {clip.transition!.kind === 'flash' ? '✦' : clip.transition!.kind === 'shake' ? '⚡' : clip.transition!.kind === 'zoom' ? '🔍' : '♪'}
                                </span>
                            ))}
                        {segs[0].start > 0.01 && <button className="tl-more" style={{ top: videoRow.top + 4, height: videoRow.h - 8, left: 4 }} onPointerDown={(e) => e.stopPropagation()} onClick={() => extend('before')} title="Take 5 more seconds of the video before the clip"><Plus size={12} />5s</button>}
                        {segs[segs.length - 1].end < p.duration - 0.01 && <button className="tl-more" style={{ top: videoRow.top + 4, height: videoRow.h - 8, left: X(outLen) + 4 }} onPointerDown={(e) => e.stopPropagation()} onClick={() => extend('after')} title="Take 5 more seconds of the video after the clip"><Plus size={12} />5s</button>}

                        {/* captions */}
                        {p.groups.map((g, i) => {
                            const { start: a, end: b } = capTimes[i];
                            if (b - a < 0.02 || !onScreen(a, b)) return null;
                            const text = g.map((w) => w.text).join(' ');
                            const w = Math.max(4, (b - a) * pps - 2);
                            return (
                                <button
                                    key={g[0].index}
                                    data-cap={i}
                                    className={`tl-cap ${w < 48 ? 'tl-cap-slim' : ''} ${picked('caption', i)}`}
                                    style={{ ...box('cc', 0), left: X(a), width: w }}
                                    onPointerDown={(e) => { capFrom.current = a; ready('caption', i)(e); }}
                                    onClick={() => {
                                        if (justDragged.current) return;
                                        p.setSelection({ type: 'caption', i });
                                        p.onSeekOut(a + 0.01);
                                    }}
                                    title={`${text}\nClick to change the words, drag to change when it shows`}
                                >
                                    {w > 14 && <span>{text}</span>}
                                </button>
                            );
                        })}

                        {/* sounds: music and sound effects */}
                        {p.hasMusic && <div className="tl-item tl-music" style={{ ...box('snd', 0), left: X(0), width: seqLen * pps - 2 }}><Music size={12} /> Music</div>}
                        {(clip.sfx ?? []).map((sx, i) => {
                            const at = outOf(sx.t);
                            if (!visible(sx.t) || !onScreen(at, at + 1)) return null;
                            const k = SFX_KINDS.find((x) => x.id === sx.kind);
                            return (
                                <button key={`sx${i}`} className={`tl-item tl-sfx ${picked('sfx', i)}`} style={{ ...box('snd', sndLanes.of[i]), left: X(at) }} onPointerDown={(e) => { p.setSelection({ type: 'sfx', i }); ready('sfx', i)(e); }} title={`${k?.label}. Drag to move it.`}>
                                    {k?.icon} {k?.label}
                                </button>
                            );
                        })}

                        {/* cutting guide, snapping line, markers and playhead */}
                        <div ref={razorLineRef} className="tl-razor-line" style={{ height: rows.total }} />
                        <div ref={snapLineRef} className="tl-snap-line" style={{ height: rows.total }} />
                        {markers.map((m) =>
                            visible(m) ? (
                                <button
                                    key={m}
                                    className="tl-marker"
                                    style={{ left: X(outOf(m)) - 6 }}
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={() => p.onSeekOut(outOf(m))}
                                    onDoubleClick={() => {
                                        p.onBeginEdit();
                                        p.onUpdate({ markers: markers.filter((x) => x !== m) });
                                    }}
                                    title="Marker: click to jump, double-click to remove"
                                    aria-label="Marker"
                                />
                            ) : null
                        )}
                        <div ref={playheadRef} className="tl-playhead" style={{ height: rows.total }}><i /></div>
                    </div>
                </div>
            </div>

            <div ref={peekRef} className="tl-peek"><img alt="" /><span /></div>
            {hint && <div className="tl-hint" style={{ left: Math.min(hint.x + 12, window.innerWidth - 320), top: hint.y - 36 }}>{hint.text}</div>}

            {/* menus */}
            {menu && (
                <div ref={placeMenu} className={`tl-menu ${menu.kind === 'keys' ? 'tl-menu-keys' : ''}`} onPointerDown={(e) => e.stopPropagation()}>
                    {menu.kind === 'part' && (
                        <>
                            <p className="tl-menu-title">Layout for {menuSegs.length > 1 ? `${menuSegs.length} parts` : 'this part'}</p>
                            {LAYOUTS.map((l) => (
                                <button key={l.id} onClick={() => { setLayout(menuSegs.map((s) => s.id), l.id); setMenu(null); }}>
                                    <span className="w-4">{selLayout === l.id && <Check size={13} />}</span>
                                    {l.label}
                                </button>
                            ))}
                            <div className="tl-menu-sep" />
                            <button onClick={() => { splitAt(outNow.current); setMenu(null); }}><span className="w-4"><Scissors size={13} /></span>Split at the playhead<kbd>Ctrl+K</kbd></button>
                            <button onClick={() => { rippleDelete(menuSegs.map((s) => s.id)); setMenu(null); }}><span className="w-4"><Trash2 size={13} /></span>Delete (close the gap)<kbd>Del</kbd></button>
                            <button onClick={() => { p.setSelection({ type: 'segs', ids: segs.map((s) => s.id) }); setMenu(null); }}><span className="w-4" />Select all parts</button>
                        </>
                    )}
                    {menu.kind === 'sound' && SFX_KINDS.map((k) => <button key={k.id} onClick={() => { addPoint({ sfx: k.id }); setMenu(null); }}><span className="w-5">{k.icon}</span>{k.label}</button>)}
                    {menu.kind === 'effect' && (
                        <>
                            <p className="tl-menu-title">Quick hits, at the playhead</p>
                            <div className="flex">
                                {SHAKES.map((k) => <button key={k.id} onClick={() => { addPoint({ shake: k.id }); setMenu(null); }}><span>{k.icon}</span>{k.label}</button>)}
                            </div>
                            <div className="tl-menu-sep" />
                            <p className="tl-menu-title">Effects with a length: drag them where you want</p>
                            <LookGallery thumbs={p.thumbs} at={srcOf(Math.min(outNow.current, outLen))} onPick={(k) => { addLook(k); setMenu(null); }} />
                        </>
                    )}
                    {menu.kind === 'keys' && KEYS.map(([k, what]) => <p key={k}><kbd>{k}</kbd>{what}</p>)}
                </div>
            )}
        </div>
    );
});

export default memo(Timeline);
