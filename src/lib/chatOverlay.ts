// Stream chat on screen: the real chat messages pop up in a box during the clip, like on stream.
// The same states drive the preview (canvas) and the export (one picture per change).
import { outputDuration, toOutput } from './timeline';
import type { Clip, StyleSettings } from './types';

export type ChatMsg = { t: number; text: string; user?: string };
/** What the chat box shows from `from` to `to` (seconds in the finished clip). */
export type ChatState = { from: number; to: number; lines: ChatMsg[] };

const MAX_LINES = 5;

/** The chat box over the clip: a new state each time messages arrive (grouped so it stays readable). */
export function chatStates(clip: Clip, messages: ChatMsg[] | undefined): ChatState[] {
    if (!messages?.length) return [];
    const total = outputDuration(clip);
    // messages from a little before the clip fill the box from the first frame
    const near = messages.filter((m) => m.t >= clip.start - 20 && m.t < clip.end).sort((a, b) => a.t - b.t);
    const timed: { at: number; m: ChatMsg }[] = [];
    for (const m of near) {
        if (m.t < clip.start) timed.push({ at: 0, m });
        else {
            const at = toOutput(clip, m.t);
            if (at !== null) timed.push({ at, m }); // messages during a cut-out part are skipped
        }
    }
    if (!timed.length) return [];
    // a busy chat: group arrivals so the box changes at most ~3 times a second (and at most 150 times)
    const gap = Math.max(0.33, total / 150);
    const states: ChatState[] = [];
    let shown: ChatMsg[] = [];
    let i = 0;
    while (i < timed.length) {
        const at = timed[i].at;
        while (i < timed.length && timed[i].at < at + gap) shown = [...shown, timed[i++].m].slice(-MAX_LINES);
        const prev = states[states.length - 1];
        if (prev) prev.to = at;
        states.push({ from: at, to: total, lines: shown });
    }
    return states.filter((s) => s.to - s.from > 0.01);
}

export function chatStateAt(states: ChatState[], outT: number): ChatState | undefined {
    for (const s of states) if (outT >= s.from && outT < s.to) return s;
    return undefined;
}

const NAME_COLORS = ['#ff4d6d', '#4dd2ff', '#ffd60a', '#7dff5c', '#ff9f1c', '#c77dff', '#2ee6d6', '#ff7ab6'];
const nameColor = (user: string) => NAME_COLORS[[...user].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % NAME_COLORS.length];

/** Draws the chat box (a dark rounded panel, newest message at the bottom). */
export function drawChatBox(ctx: CanvasRenderingContext2D, lines: ChatMsg[], style: StyleSettings) {
    const o = style.chatOverlay;
    if (!o?.on || !lines.length) return;
    const W = ctx.canvas.width;
    const H = ctx.canvas.height;
    const vertical = H > W;
    const fs = Math.round(W * (vertical ? 0.034 : 0.02));
    const pad = Math.round(fs * 0.6);
    const boxW = Math.round(W * (vertical ? 0.62 : 0.32));
    const lh = Math.round(fs * 1.3);
    ctx.save();
    ctx.font = `800 ${fs}px CapMontserrat, 'Arial Black', 'Segoe UI Emoji', sans-serif`;
    ctx.textBaseline = 'top';
    // each message: "name: text", wrapped to at most 2 lines
    const rows: { name?: string; color?: string; text: string }[][] = [];
    for (const m of lines) {
        const name = m.user ? `${m.user}: ` : '';
        const words = m.text.split(/\s+/);
        const out: { name?: string; color?: string; text: string }[] = [];
        let line = '';
        let first = true;
        const room = (isFirst: boolean) => boxW - pad * 2 - (isFirst ? ctx.measureText(name).width : 0);
        for (const w of words) {
            const next = line ? `${line} ${w}` : w;
            if (ctx.measureText(next).width > room(first) && line) {
                out.push(first ? { name, color: m.user ? nameColor(m.user) : undefined, text: line } : { text: line });
                first = false;
                line = w;
                if (out.length === 2) break;
            } else line = next;
        }
        if (out.length < 2 && line) out.push(first ? { name, color: m.user ? nameColor(m.user) : undefined, text: line } : { text: line });
        else if (out.length === 2) out[1].text = `${out[1].text.replace(/\s*\S*$/, '')}…`;
        rows.push(out);
    }
    const n = rows.reduce((a, r) => a + r.length, 0);
    const boxH = n * lh + pad * 2;
    const x = o.side === 'right' ? W - boxW - Math.round(W * 0.04) : Math.round(W * 0.04);
    const y = o.position === 'top' ? Math.round(H * (vertical ? 0.17 : 0.08)) : o.position === 'middle' ? Math.round(H * 0.45 - boxH / 2) : Math.round(H * (vertical ? 0.63 : 0.7) - boxH);
    ctx.fillStyle = 'rgba(10,10,14,0.62)';
    const r = Math.round(fs * 0.6);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + boxW, y, x + boxW, y + boxH, r);
    ctx.arcTo(x + boxW, y + boxH, x, y + boxH, r);
    ctx.arcTo(x, y + boxH, x, y, r);
    ctx.arcTo(x, y, x + boxW, y, r);
    ctx.closePath();
    ctx.fill();
    let ly = y + pad;
    for (const row of rows) {
        for (const part of row) {
            let lx = x + pad;
            if (part.name) {
                ctx.fillStyle = part.color ?? '#c8ff3d';
                ctx.fillText(part.name, lx, ly);
                lx += ctx.measureText(part.name).width;
            }
            ctx.fillStyle = '#ffffff';
            ctx.fillText(part.text, lx, ly);
            ly += lh;
        }
    }
    ctx.restore();
}
