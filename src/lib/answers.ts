// Reading answers copied from a Claude chat. People copy a bit too much, a bit too little, or the
// chat stops halfway: everything that is complete is used instead of refusing the whole answer.

/** JSON the way it often comes out of a chat: curly quotes, a comma too many, line breaks inside text. */
function parseLoose(s: string): unknown {
    const clean = s.replace(/[\r\n\t]+/g, ' ');
    for (const t of [s, clean, clean.replace(/,\s*(?=[}\]])/g, ''), clean.replace(/[“”„]/g, '"').replace(/,\s*(?=[}\]])/g, '')]) {
        try {
            return JSON.parse(t);
        } catch {
            /* try the next way */
        }
    }
    return undefined;
}

/** where the { at `from` is closed, ignoring brackets inside text (-1 = cut off) */
function closing(s: string, from: number): number {
    let depth = 0;
    let quoted = false;
    for (let i = from; i < s.length; i++) {
        const c = s[i];
        if (quoted) {
            if (c === '\\') i++;
            else if (c === '"') quoted = false;
        } else if (c === '"') quoted = true;
        else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) return i;
    }
    return -1;
}

/** Every complete { ... } in an answer that passes `want`, in order. Notes around them are ignored. */
export function readObjects(text: string, want: (o: Record<string, unknown>) => boolean): Record<string, any>[] {
    const out: Record<string, any>[] = [];
    let i = text.indexOf('{');
    while (i >= 0) {
        const end = closing(text, i);
        const o = end > 0 ? parseLoose(text.slice(i, end + 1)) : undefined;
        if (o && typeof o === 'object' && want(o as Record<string, unknown>)) {
            out.push(o as Record<string, any>);
            i = text.indexOf('{', end + 1);
        } else i = text.indexOf('{', i + 1); // not one itself: look inside it
    }
    return out;
}

/** A list of texts: ["...", "..."]. Null when there is none. */
export function readTexts(text: string): string[] | null {
    const a = text.search(/\[\s*["“]/);
    if (a < 0) return null;
    const b = text.lastIndexOf(']');
    const list = b > a ? parseLoose(text.slice(a, b + 1)) : undefined;
    if (Array.isArray(list) && list.length) return list.map((x) => String(x ?? ''));
    // cut off or with notes in between: every complete text
    const found = [...text.slice(a).matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => parseLoose(m[0])).filter((x): x is string => typeof x === 'string');
    return found.length ? found : null;
}

/** A number, also when it was written as text ("91" or "91/100"). */
export function readNumber(v: unknown): number | null {
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*-?\d/.test(v) ? parseFloat(v) : NaN;
    return isFinite(n) ? n : null;
}

/** A time in seconds: 83.5, "83.5", "83.5s", "1:23", "125:30" or "1:02:03". */
export function readTime(v: unknown): number | null {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v !== 'string') return null;
    const t = v.trim().replace(/\s*s$/i, '');
    if (/^\d+(\.\d+)?$/.test(t)) return parseFloat(t);
    const m = t.match(/^(?:(\d+):)?(\d{1,3}):(\d{1,2}(?:\.\d+)?)$/);
    return m ? +(m[1] ?? 0) * 3600 + +m[2] * 60 + +m[3] : null;
}
