// Smooth cuts in the preview. Jumping inside a long video takes a moment (often half a second or
// more), and the picture is gone while it does. So there are two players of the same video: one plays,
// the other already waits at the place the clip jumps to next, with its picture ready.
import { replayMidpoint } from './fx';
import { segmentsOf } from './timeline';
import type { Clip } from './types';

const CLOSE = 0.06;

export class CutPlayer {
    private spare: HTMLVideoElement | null = null;
    private readyFor: number | null = null;
    private held: { src: string; since: number } | null = null;

    constructor(public active: HTMLVideoElement | null = null) {}

    /** the two <video> elements (null when the page lets go of them) */
    attach(first: HTMLVideoElement | null, second: HTMLVideoElement | null) {
        if (this.active === first || this.active === second) {
            if (this.active) {
                this.spare = this.active === first ? second : first;
                return;
            }
        }
        this.active = first;
        this.spare = second;
        this.mark();
        this.readyFor = null;
    }

    /** shows on the page which of the two is playing (video[data-active]) */
    private mark() {
        this.active?.setAttribute('data-active', '');
        this.spare?.removeAttribute('data-active');
    }

    /** get the waiting player to the next jump (null: there is none) */
    prepare(to: number | null) {
        const s = this.spare;
        if (!s || to === null || this.active?.seeking || s.readyState < 1 || s.src !== this.active?.src) return;
        if (this.readyFor !== null && Math.abs(this.readyFor - to) < 0.001 && (s.seeking || Math.abs(s.currentTime - to) < CLOSE)) return;
        this.readyFor = to;
        if (!s.paused) s.pause();
        s.currentTime = to;
    }

    private waitsAt(t: number) {
        const s = this.spare;
        return !!s && !s.seeking && s.readyState >= 3 && s.src === this.active?.src && Math.abs(s.currentTime - t) < CLOSE;
    }

    /** it is on its way there: it left earlier, so it still arrives before the playing one would */
    private headsTo(t: number) {
        const s = this.spare;
        return !!s && s.readyState >= 1 && s.src === this.active?.src && this.readyFor !== null && Math.abs(this.readyFor - t) < CLOSE && Math.abs(s.currentTime - t) < CLOSE;
    }

    /** go on playing somewhere else; returns the player that plays from now on */
    jump(to: number, rate = 1): HTMLVideoElement {
        const v = this.active!;
        if (!this.waitsAt(to) && !this.headsTo(to)) {
            v.playbackRate = rate;
            v.currentTime = to;
            return v;
        }
        const next = this.spare!;
        next.playbackRate = rate;
        next.muted = v.muted;
        next.volume = v.volume;
        this.active = next;
        this.spare = v;
        this.mark();
        this.readyFor = null;
        next.play().catch(() => {});
        v.pause();
        v.playbackRate = 1;
        return next;
    }

    /** the player whose picture shows time t, or null: keep the picture that is on screen for now */
    picture(): HTMLVideoElement | null {
        const v = this.active!;
        if (v.readyState >= 2) {
            this.held = { src: v.src, since: 0 };
            return v;
        }
        if (this.waitsAt(v.currentTime)) return this.spare;
        // still loading: hold the last picture, but not for ever (then captions and layout at least move on)
        if (this.held?.src === v.src && v.src) {
            this.held.since ||= performance.now();
            if (performance.now() - this.held.since < 4000) return null;
        }
        return v;
    }
}

/** Where playback jumps to next when it is at source time t (null: it doesn't, or it stops first). */
export function nextJump(clip: Clip, t: number, now: { waiting?: boolean; teaser?: boolean; replaying?: boolean; replayDone?: boolean } = {}): number | null {
    const r = clip.replay && clip.replay.end > clip.replay.start ? clip.replay : null;
    const middle = r?.at === 'moment' && replayMidpoint(clip) !== null;
    const atEnd = clip.freeze && clip.freeze.seconds > 0 ? null : clip.start;
    if (now.teaser) return clip.start;
    // about to play from the start: the hook-first opening comes first
    if (now.waiting && clip.teaser && clip.teaser.end > clip.teaser.start && t <= clip.start + 0.05) return clip.teaser.start;
    if (now.replaying && r) return middle ? r.end + 0.01 : atEnd;
    const segs = segmentsOf(clip);
    let cut: { from: number; to: number } | null = null;
    for (let i = 0; i + 1 < segs.length && !cut; i++) if (segs[i].end > t && segs[i + 1].start - segs[i].end > 0.02) cut = { from: segs[i].end, to: segs[i + 1].start };
    if (r && middle && !now.replayDone && t < r.end && (!cut || r.end <= cut.from)) return r.start;
    if (cut) return cut.to;
    return r && !middle ? r.start : atEnd;
}
