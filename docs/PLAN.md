# StoryForge — Design & Build Plan

StoryForge turns a topic or story idea into a vertical (9:16) 30–60s 3D-animated explainer short:
realistic detailed 3D renders, cinematic soft lighting, macro close-ups, cutaway / x-ray views, fast
pacing, one energetic narrator, word-by-word captions. Inspired by the genre — never copying any
creator's characters, branding or videos.

## Decisions so far

| Decision | Choice | Why |
|---|---|---|
| Where it runs | The owner's own Windows PC (Ryzen 7 5800X, RTX 4060 8 GB, 32 GB RAM) | Free to run; long jobs and local files are fine |
| Cost goal | **$0 by default** — every step uses free, local, open-source tools | Owner's request |
| Paid providers | Optional later (Claude, fal.ai/Kling, ElevenLabs) behind the same interfaces | Swap per step / per shot when a free result isn't good enough |
| App | Next.js 16 + TypeScript + Tailwind, single user, no login | Owner's request |
| Storage | Plain files in `./storage` (JSON per project + images/clips) | Simple, inspectable, no database to install |
| Job queue | In-process, persisted to `storage/jobs.json`, **one job at a time** | The 8 GB GPU can only hold one model; jobs survive restarts |
| Practice mode | "Mock" providers that need nothing installed | Try the whole flow for free before installing AI tools; lets us test in CI |

## Free local engines (default)

| Step | Engine | Notes for 8 GB VRAM |
|---|---|---|
| Script + fact-check | **Ollama** with `qwen3:8b` | Fits in 8 GB; unloaded right after use (`keep_alive: 0`) so the GPU is free for images |
| Images | **ComfyUI** (SDXL built in; FLUX schnell GGUF optional) | ~30–90 s per image |
| Animation (Phase 2) | ComfyUI + **LTX-Video** (fast drafts) / **Wan 2.2 5B** (final, overnight) | ~480–720p then upscaled |
| Voice (Phase 3) | **Kokoro TTS** + **Whisper** word timestamps | CPU-friendly |
| Sound (Phase 3) | Local SFX library + optional Stable Audio Open | |
| Assembly (Phase 3) | **FFmpeg** | |

## Pipeline

1. **Script** — LLM writes a narration (hook in first 2 s → fast fact-driven story → twist/payoff) and
   splits it into shots (narration line, visual, camera move, characters). Structured JSON, validated
   and normalized in code. Shot durations are estimated from word count (≈2.7 words/s) until real
   narration timing exists (Phase 3).
2. **Fact-check** — second LLM pass lists each claim as ok / uncertain / false with a note. Skipped
   for fiction.
3. **Style lock** — one master style prompt (preset) + negative prompt is prepended to every image.
4. **Characters / objects** — the LLM writes one detailed visual description per recurring subject;
   that exact text is injected into every shot that features it, and a reference image is generated
   once. Custom ComfyUI workflows can use the reference image directly (`__REF_IMAGE__` token) —
   upgrade path to IP-Adapter / Kontext-style consistency.
5. **Keyframes** — one 9:16 first-frame image per shot; extra variations on request; pick the best.
6. **Animation** (Phase 2), **voice/captions/sound/assembly** (Phase 3).

## Provider interfaces (swap engines without touching the app)

- `LLMProvider.generateJSON(system, user, schema)` — Ollama, Mock (later: Anthropic)
- `ImageProvider.generate({prompt, negative, width, height, seed, referenceImages})` — ComfyUI, Mock (later: fal.ai)
- Phase 2+: `VideoProvider`, `TTSProvider`, `SFXProvider`

Selected in `.env`; each project can also be forced into practice (mock) mode.

## Phases

- **Phase 1 (this build):** topic → script + shot list JSON (+ fact-check) → character references →
  keyframes on a shot board; regenerate image, add variations, pick best, edit a shot's visual
  prompt; job queue with live status; health check for Ollama/ComfyUI.
- **Phase 2:** image-to-video via ComfyUI (LTX draft / Wan final), trim to shot length, per-shot
  regenerate + variations, optional paid "redo with Kling" per shot.
- **Phase 3:** Kokoro narration, Whisper word timing → shot timing, burned-in word-by-word captions,
  SFX + music bed, FFmpeg assembly to 1080×1920 MP4.
- **Phase 4:** style presets editor, cost/time tracking (incl. any paid calls), quality tweaks
  (upscaling, frame interpolation), better character consistency.

## Non-goals / anti-goals

- Not a multi-user web service; no login, no cloud hosting (for now).
- Must not imitate a specific creator's characters, branding, intro, or exact videos.
- Must never require a paid key to work end to end.
