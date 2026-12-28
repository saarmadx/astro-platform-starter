export type Word = { text: string; start: number; end: number };
export type Segment = { start: number; end: number; text: string };
/** a place in the picture at a time (source seconds): fractions of the frame; s = width of the face */
export type TrackPoint = { t: number; x: number; y?: number; s?: number };
export type Energy = { step: number; db: number[] };
export type Transcript = { language: string; words: Word[]; segments: Segment[]; energy?: Energy };
export type AudioEvent = { start: number; end: number; type: 'reaction' | 'loud' | 'chat' | 'hype' | 'game' | 'visual'; strength: number; label?: string };

export type ContentMode = 'viral' | 'funny' | 'awkward' | 'gaming' | 'rage' | 'insightful' | 'story' | 'hot-takes';
/** where captions come from: free on this PC, or OpenAI (paid) */
export type AsrEngine = 'local' | 'openai';
/** how clips are picked: free laugh detector, free via Claude chat copy/paste, or Claude API (paid) */
export type Picker = 'laughs' | 'chat' | 'api';
export type AsrQuality = 'fastest' | 'fast' | 'accurate' | 'best';

export type SubScores = { hook: number; flow: number; value: number; shareability: number };

/** Picked by the free laugh detector: its score says how strong the moment is, not how it will do online. */
export const isMoment = (c: { id: string }) => c.id.startsWith('free-');
export const MOMENT_HELP = 'How much is going on (laughing, loud voices, chat, excited words, action on screen) and how strong the first seconds are. It doesn’t predict views.';

export type Clip = {
    id: string;
    title: string;
    start: number;
    end: number;
    hook: string;
    /** picked by Claude: its 0-100 rating. Picked by the laugh detector: how much is going on (see `isMoment`) */
    score: number;
    /** the parts of the rating, when they were really rated */
    subscores?: SubScores;
    reason: string;
    /** what kind of moment this is, e.g. Funny, Insight, Story */
    category?: string;
    description: string;
    hashtags: string[];
    /** words (lowercase) the captions should emphasise */
    keywords: string[];
    /** emoji to pop up next to a keyword */
    emojis: { word: string; emoji: string }[];
    /** where the eyes and mouth are (follow layout). Older projects only have x, already steadied. */
    track?: TrackPoint[];
    /** the stretches of the video that were looked at for `track` */
    trackFor?: [number, number][];
    /** what is followed: a face, the movement (nobody was found), or a point that was clicked */
    trackKind?: 'face' | 'action' | 'hand';
    thumb?: string; // data URL
    /** the parts of the video that make up this clip, in order (absolute source times).
     *  When present this is the source of truth; `cuts`/`splits` are only used by older projects. */
    segs?: Seg[];
    /** split points added in the timeline (absolute source times) */
    splits?: number[];
    /** parts of the clip removed in the timeline (absolute source times) */
    cuts?: Span[];
    /** punch-in zooms (absolute source times) */
    zooms?: Zoom[];
    /** big headline at the top for the first seconds */
    hookTitle?: { text: string; seconds: number };
    /** freeze the last frame with a line of text */
    freeze?: { seconds: number; text: string };
    /** alternative titles to pick from */
    altTitles?: string[];
    /** sound effects (absolute source times) */
    sfx?: { t: number; kind: SfxKind }[];
    /** screen shakes / flashes (absolute source times) */
    shakes?: { t: number; kind: 'shake' | 'flash' | 'both' }[];
    /** effects placed by hand, each on its own stretch (absolute source times) */
    looks?: Look[];
    /** replay a moment slowed down after the clip */
    /** where the action is through the clip (centre of the motion, fraction of the source width) */
    actionTrack?: { t: number; x: number }[];
    replay?: { start: number; end: number; speed: number; /** 'moment': right after the moment instead of after the clip */ at?: 'end' | 'moment' };
    /** hook-first opening: this peak moment (source times, inside the clip) plays first, then a quick
     *  rewind flash, then the clip from the start */
    teaser?: { start: number; end: number };
    /** text stickers placed on the video */
    stickers?: Sticker[];
    /** timeline markers (absolute source times) */
    markers?: number[];
    /** the silences were removed (so other clips can get the same), not just split by hand */
    jumpCuts?: boolean;
    /** an effect (and optional sound) at every cut between parts */
    transition?: { kind: 'none' | 'flash' | 'shake' | 'zoom'; sound?: SfxKind | null };
    /** translated captions, one line per caption block (absolute source times) */
    translation?: { language: string; lines: { start: number; end: number; text: string }[] };
};

export type SfxKind = 'boom' | 'whoosh' | 'ding' | 'pop' | 'scratch';

export type Sticker = {
    id: string;
    text: string;
    start: number;
    end: number;
    /** centre position, fractions of the frame */
    x: number;
    y: number;
    /** text height as a fraction of the frame width */
    size: number;
    color: string;
    /** white box behind the text */
    box: boolean;
};

export type Span = { start: number; end: number };
/** A zoom. Without a point it zooms on the middle; with one (fx, fy: fractions of the source
 *  video frame) it zooms on that point, e.g. the eyes. `ease` = seconds of slow push-in. */
export type Zoom = Span & { scale: number; fx?: number; fy?: number; ease?: number; /** added by face zoom on awkward silences */ face?: boolean };

export type LookKind = 'bw' | 'film' | 'cold' | 'gold' | 'vivid' | 'negative' | 'night' | 'glitch' | 'vhs' | 'blur' | 'pixels' | 'speed' | 'leak' | 'edges' | 'bars';
/** An effect placed on the timeline by hand (see looks.ts); amount = strength, 0..1. */
export type Look = Span & { kind: LookKind; amount: number };

/** One part of a clip on the timeline. Each part can have its own framing. */
export type Seg = { id: string; start: number; end: number; layout?: Layout; cropX?: number; /** facecam height for this part (split layout) */ splitRatio?: number };

export type Aspect = '9:16' | '1:1' | '16:9';
/** auto = follow the speaker, manual = fixed, fit = whole frame + blur, split = facecam on top, pip = facecam bubble,
 *  below = facecam under the gameplay, card = facecam + the whole game, react = big facecam with the game in a small box,
 *  side = facecam next to the gameplay, square = square picture + blur, closeup = whole picture + a close-up */
export type Layout = 'auto' | 'manual' | 'fit' | 'split' | 'pip' | 'below' | 'card' | 'react' | 'side' | 'square' | 'closeup';
export type PipSettings = { corner: 'tl' | 'tr' | 'bl' | 'br'; size: number; shape: 'circle' | 'rounded' };
export type CaptionPosition = 'top' | 'middle' | 'bottom';

export type Brand = {
    logo?: string; // data URL (PNG)
    logoCorner: 'tl' | 'tr' | 'bl' | 'br';
    logoSize: number; // fraction of output width
    accent: string;
    /** your name / @handle on every clip, so it can't be passed off as someone else's */
    watermark?: Watermark;
};
export type Watermark = { text: string; corner: 'tl' | 'tr' | 'bl' | 'br'; size: number; opacity: number; moving: boolean };

export type StyleSettings = {
    template: string;
    highlight: string;
    position: CaptionPosition;
    wordsPerLine: number;
    emojis: boolean;
    keywordHighlight: boolean;
    aspect: Aspect;
    layout: Layout;
    cropX: number; // used when layout === 'manual' (and for the gameplay part of 'split')
    /** facecam rectangle in the source (fractions of width/height), for layout === 'split' */
    facecam?: { x: number; y: number; w: number; h: number };
    /** share of the height the facecam takes in 'split' layout */
    splitRatio?: number;
    /** small facecam over full gameplay, for layout === 'pip' */
    pip?: PipSettings;
    progressBar?: boolean;
    /** replace swear words in captions with ****; bleep also beeps the audio */
    censor?: 'off' | 'captions' | 'bleep';
    /** emoji pop and float instead of sitting still */
    emojiAnim?: boolean;
    speakerColors?: string[];
    sfxVolume?: number;
    /** which captions to show when a clip has a translation */
    captionLang?: 'original' | 'translated' | 'both';
    /** stream chat shown on screen (needs a chat replay on the project) */
    chatOverlay?: { on: boolean; position: 'top' | 'middle' | 'bottom'; side: 'left' | 'right' };
    /** follow layout: how close the camera gets (medium when not set) */
    followSize?: 'wide' | 'medium' | 'close';
    /** the gameplay crop follows where things move on screen (Fixed, Facecam and bubble layouts) */
    followAction?: boolean;
    /** caption size, 1 = the style's normal size */
    captionScale?: number;
    /** move captions up (-) or down (+), as a fraction of the video height */
    captionOffset?: number;
    /** where face zooms aim when picked by hand (fractions of the source frame) */
    faceAim?: { x: number; y: number };
};

export type Project = {
    id: string;
    name: string;
    fileName: string;
    fileSize: number;
    duration: number;
    width: number;
    height: number;
    createdAt: number;
    status: 'transcribing' | 'clipping' | 'awaiting-paste' | 'ready' | 'error';
    transcript?: Transcript;
    clips: Clip[];
    /** the clips from before the last "Find new clips", so edits are never lost by accident */
    previousClips?: Clip[];
    style: StyleSettings;
    options: {
        minSeconds: number;
        maxSeconds: number;
        maxClips: number;
        topic: string;
        mode?: ContentMode;
        /** several kinds of moments at once (each gets its own best clips); `mode` is the first one */
        modes?: ContentMode[];
        asr?: AsrEngine;
        asrQuality?: AsrQuality;
        language?: string;
        picker?: Picker;
        /** just caption the whole video, no clip finding */
        captionsOnly?: boolean;
        /** optional: quick captions for the whole video, then Accurate captions only for the clips */
        speedBoost?: boolean;
        /** optional: slow zoom on the face (eyes) when an awkward silence hits */
        faceZoom?: boolean;
        /** after the clips are found, redo their captions with the most accurate model */
        polishBest?: boolean;
        /** look through the picture for GTA's WASTED / BUSTED screens and use them as moments */
        gameScan?: boolean;
        /** look at the picture for eye-catching moments (on unless switched off) */
        eyeScan?: boolean;
        /** names and special words to spell right in the captions (one per line or comma) */
        vocab?: string;
        /** effects applied to every clip once they are found (from a template) */
        fx?: import('./presets').PresetFx;
    };
    thumb?: string;
    /** who is speaking from each time on (speaker index into style.speakerColors) */
    speakers?: { t: number; speaker: number }[];
    /** background music chosen by the creator (their own file) */
    music?: { name: string; blob: Blob; volume: number; duck: boolean };
    /** stream chat replay: moments where chat exploded */
    /** GTA death/arrest screens found in the picture (seconds into the video) */
    gameScreens?: { t: number; kind: 'wasted' }[];
    /** eye-catching moments found in the picture: flashes, sudden action, big reactions on camera */
    visual?: import('./eyecatch').VisualMoment[];
    chat?: { name: string; spikes: { t: number; count: number; laughs: number }[]; /** the messages, to show on screen */ messages?: { t: number; text: string; user?: string }[] };
    /** captions finished so far, so a stopped run can continue where it left off */
    partial?: { key: string; words: Word[]; db: number[] | null; nextChunk: number };
    /** how far all captions were moved by hand (seconds; negative = earlier) */
    captionShift?: number;
};
