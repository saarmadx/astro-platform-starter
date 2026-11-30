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
| Quality goal | **Defaults = best quality the PC can run**; faster draft settings are opt-in | Owner's request ("put every best stuff in it") |
| Paid providers | Optional later (Claude, fal.ai/Kling, ElevenLabs) behind the same interfaces | Swap per step / per shot when a free result isn't good enough |
| App | Next.js 16 + TypeScript + Tailwind, single user, no login | Owner's request |
| Storage | Plain files in `./storage` (JSON per project + images/clips) | Simple, inspectable, no database to install |
| Job queue | In-process, persisted to `storage/jobs.json`, **one job at a time** | The 8 GB GPU can only hold one model; jobs survive restarts |
| Practice mode | "Mock" providers that need nothing installed | Try the whole flow for free before installing AI tools; lets us test in CI |

## Free local engines (default)

| Step | Engine | Notes for 8 GB VRAM |
|---|---|---|
| Script + fact-check + auto-fix | **Ollama** with `qwen3:14b` (draft: 8b) | Partly offloaded to RAM; unloaded after use (`keep_alive: 0`) |
| Images | **ComfyUI · FLUX.1 dev GGUF Q4** at 832×1472 (drafts: FLUX schnell / SDXL) | ~2–3 min per image |
| Animation | **ComfyUI · Wan 2.2 TI2V 5B** at native 704×1280, 24 fps (drafts: 480p / LTX-Video); per-shot "camera move" fallback via FFmpeg | slow; overnight |
| Character consistency | **FLUX.1 Kontext dev GGUF**: shots with a character are redrawn from its reference picture (up to 2 refs via chained ReferenceLatent); falls back to text-only if the model is missing | |
| Voice | **Kokoro** fp32 in Node (`kokoro-js`), voice `af_heart`; one file per shot line | CPU |
| Word timing | Estimated per line from word length (lines are 1.5–4 s, so error is small) | Whisper alignment is a possible upgrade |
| Sound | SFX synthesized by FFmpeg (whoosh, impact, pop, riser, shimmer, heartbeat), user files override; music from `storage/music`, sidechain-ducked | |
| Assembly | **FFmpeg**: per-shot segments (frame-exact), ASS word-highlight captions, loudnorm −14 LUFS, H.264 CRF 16, 1080×1920 24 fps | |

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
- **Phase 2 (done):** image-to-video via ComfyUI (Wan 2.2 / LTX), clips fitted to shot length (slowed ≤1.5× then
  held), per-shot new clip / variations / pick / camera-move fallback, "Animate all".
- **Phase 3 (done):** Kokoro narration per line → exact shot timing, burned-in word-by-word captions, SFX per shot
  (chosen by the script AI, editable), optional ducked music, FFmpeg assembly to 1080×1920 MP4, render history.
- **Phase 4:** style presets editor, cost/time tracking (incl. any paid calls), quality tweaks
  (upscaling, frame interpolation), better character consistency.

## Non-goals / anti-goals

- Not a multi-user web service; no login, no cloud hosting (for now).
- Must not imitate a specific creator's characters, branding, intro, or exact videos.
- Must never require a paid key to work end to end.
