# StoryForge

Turn a topic or story idea into a finished vertical 3D-animated explainer short: realistic 3D renders,
cinematic lighting, macro close-ups, x-ray cutaways, an energetic narrator, word-by-word captions and sound effects.
**Everything runs free on your own PC**, using the best free AI models that fit an 8 GB graphics card.

| Step | Engine (free, local) | |
|---|---|---|
| Script + 2-step fact check + auto-correction | **Ollama · Qwen3 14B** | ~2–5 min |
| Characters & keyframe images | **ComfyUI · FLUX.1 dev** | ~2–3 min per image |
| Animation | **ComfyUI · Wan 2.2 (720p)** | ~10–30 min per clip, so run it overnight |
| Narration | **Kokoro** (top-rated voice "Heart") | seconds |
| Same character in every shot | **ComfyUI · FLUX Kontext** | ~2–3 min per image |
| Sound effects, music, captions, final 1080×1920 MP4 | **FFmpeg** | ~1–3 min |

Times are rough estimates for an RTX 4060 8 GB. Every slow step has a faster "draft" option in `.env.local`.

---

## Setup on Windows (step by step)

You install a few free programs once. Expect about **40 GB** of downloads, mostly AI models, and an afternoon of setup.

### 1. Node.js (runs StoryForge)
1. Go to **https://nodejs.org**, download the **LTS** version (22 or newer) and install it (click Next through everything).
2. Check it: open **PowerShell** (Windows key → type `powershell` → Enter) and type `node -v`. You should see `v22…` or higher.

### 2. FFmpeg (puts the video together)
In PowerShell:
```powershell
winget install --id Gyan.FFmpeg -e
```
**Close and reopen PowerShell**, then check it with `ffmpeg -version`.

### 3. Get StoryForge
1. Install **Git** from **https://git-scm.com/download/win**.
2. In PowerShell:
   ```powershell
   cd $HOME\Documents
   git clone https://github.com/saarmadx/astro-platform-starter.git storyforge
   cd storyforge
   git checkout claude/storyforge-3d-shorts-d5eimq
   npm install
   copy .env.example .env.local
   ```

**Try it right away:** run `npm run dev`, open **http://localhost:3000**, tick **Practice mode** and create a video.
Practice mode makes a complete video with placeholder images but the **real narrator voice**, so you can learn the buttons before the image and video AI is installed.
The first narration downloads the voice model (~330 MB), so give it a few minutes.
Press `Ctrl+C` in PowerShell to stop the app.

### 4. Ollama (writes the script)
1. Install from **https://ollama.com/download**. It runs in the background (llama icon near the clock).
2. In PowerShell: `ollama pull qwen3:14b` (about 9 GB, one time).

### 5. ComfyUI (images + animation)
1. Download the newest **ComfyUI_windows_portable_nvidia** `.7z` from **https://github.com/comfyanonymous/ComfyUI/releases**
   and extract it to `C:\ComfyUI` (use **7-Zip** from https://www.7-zip.org if Windows can't open it).
2. Install **ComfyUI-Manager**: follow "Installation → portable" on **https://github.com/Comfy-Org/ComfyUI-Manager**.
3. Start ComfyUI (`run_nvidia_gpu.bat`), click **Manager → Custom Nodes Manager**, search **ComfyUI-GGUF** (by city96), install it, and restart ComfyUI.
4. Download these model files into the folders shown (all inside `C:\ComfyUI\ComfyUI\models\`):

   **Images (FLUX.1 dev):**
   | File | From | Put in |
   |---|---|---|
   | `flux1-dev-Q4_K_S.gguf` | https://huggingface.co/city96/FLUX.1-dev-gguf | `unet` |
   | `t5xxl_fp8_e4m3fn.safetensors` and `clip_l.safetensors` | https://huggingface.co/comfyanonymous/flux_text_encoders | `clip` |
   | `ae.safetensors` | https://huggingface.co/black-forest-labs/FLUX.1-dev (free Hugging Face account; accept the license) | `vae` |

   **Same character in every shot (FLUX Kontext), about 7 GB:**
   | File | From | Put in |
   |---|---|---|
   | `flux1-kontext-dev-Q4_K_S.gguf` | https://huggingface.co/QuantStack/FLUX.1-Kontext-dev-GGUF | `unet` |

      **Animation (Wan 2.2 5B):**
   | File | From | Put in |
   |---|---|---|
   | `wan2.2_ti2v_5B_fp16.safetensors` | https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged (folder `split_files/diffusion_models`) | `diffusion_models` |
   | `wan2.2_vae.safetensors` | same page, folder `split_files/vae` | `vae` |
   | `umt5_xxl_fp8_e4m3fn_scaled.safetensors` | https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged (folder `split_files/text_encoders`) | `text_encoders` |

5. Leave the ComfyUI black window open while you use StoryForge.

### 6. Run StoryForge
**Easiest:** open the `storyforge` folder (File Explorer → Documents → storyforge) and double-click **Start StoryForge.bat**.
It updates StoryForge, starts it and opens your browser. Keep its black window open while you work.

Or in PowerShell:
```powershell
cd $HOME\Documents\storyforge
npm run dev
```
Open **http://localhost:3000**. The **AI engines** box should show five green dots. A red dot tells you what's missing.

---

## Making a video
1. **Type a topic** and pick a length, a type and a look. For stories with people, choose **Story / fiction**: the look switches to **Story 3D (characters)**.
   Each recurring character is drawn once as a reference picture, and every shot they appear in is redrawn from that picture (FLUX Kontext), so they keep the same face, hair and clothes. **Facts** videos are fact-checked, and wrong or doubtful lines are rewritten automatically; check the **Fact check** box anyway.
2. StoryForge writes the script, draws each recurring character once, then draws one image per shot.
   On each shot card, use **New image** or **+2 images**, then click the thumbnail you like. **Edit** changes a shot's words, picture, camera move or sound effect.
   The blue **Action** line says what moves in the clip (e.g. *"the man slowly bends his fingers until the knuckle cracks"*).
   It's what the AI animator follows most. Keep it to one simple motion, and use **Save & re-animate** to try a new action on the same image.
3. Click **Record narration**. Each shot now gets its exact spoken length (the ▶ button plays it).
4. Click **Animate all** and leave it running, ideally overnight. If a clip glitches, use **New clip** or **+2 clips** on that shot.
   Choosing **Camera** instead of **AI** on a shot gives an instant smooth camera move over the image. That's a good fallback when a clip keeps glitching.
5. Click **Make final video**. You get a 1080×1920 MP4 with narration, captions, sound effects and optional music, which you can download.

You can close the browser at any time. Work continues in the background, one job at a time, as long as `npm run dev` is running.

**Music:** put `.mp3` files in the `storage\music` folder (free tracks: YouTube Audio Library, Pixabay Music) and pick one under **Final video → Background music**. It gets quieter automatically while the narrator speaks.
**Your own sound effects:** put e.g. `whoosh.mp3`, `impact.wav`, `pop.wav`, `riser.wav`, `shimmer.wav` or `heartbeat.wav` in `storage\sfx` to replace the built-in ones.

## Faster drafts (in `.env.local`)
| Want | Change |
|---|---|
| Faster script | `OLLAMA_MODEL=qwen3:8b` (run `ollama pull qwen3:8b`) |
| 4× faster images | `COMFYUI_WORKFLOW=flux-schnell-gguf` and download `flux1-schnell-Q4_K_S.gguf` from https://huggingface.co/city96/FLUX.1-schnell-gguf into `unet` |
| Faster animation | `VIDEO_WIDTH=480` and `VIDEO_HEIGHT=864`, or `COMFYUI_VIDEO_WORKFLOW=ltxv` (needs `ltx-video-2b-v0.9.5.safetensors` from https://huggingface.co/Lightricks/LTX-Video in `checkpoints` and `t5xxl_fp16.safetensors` in `text_encoders`) |
| No AI animation at all | `VIDEO_PROVIDER=camera` |

Restart StoryForge (`Ctrl+C`, then `npm run dev`) after changing `.env.local`.

## Troubleshooting
| Problem | Fix |
|---|---|
| "Could not reach Ollama" | Start the Ollama app. |
| "Ollama doesn't have the model" | `ollama pull qwen3:14b` |
| "Could not reach ComfyUI" | Run `run_nvidia_gpu.bat` and wait for "To see the GUI go to: http://127.0.0.1:8188". |
| "Value not in list …" | A model file is missing or named differently from `.env.local`. |
| "…does not exist" (a node name) | Update ComfyUI (`update\update_comfyui.bat`) or install the add-on it names (e.g. ComfyUI-GGUF). |
| "CUDA out of memory" / very slow | Close games, browsers with many tabs and other GPU apps. Try the draft settings above. |
| "ffmpeg was not found" | Redo step 2 and reopen PowerShell, or set `FFMPEG_PATH` in `.env.local`. |
| Voice fails the first time | The first narration downloads the voice model (~330 MB). Check your internet and try again. |

## Using your own ComfyUI workflows
In ComfyUI, enable **Dev mode** in settings, build or load a workflow (ComfyUI → **Templates** has good ones), and use **Export (API)**.
In the JSON, replace values with these placeholders:
- `__PROMPT__`, `__NEGATIVE__`, `"__SEED__"`, `"__WIDTH__"`, `"__HEIGHT__"` (all workflows)
- `__REF_IMAGE__` (images, optional): a `LoadImage` node gets the character's reference image, for consistent characters
- `__IMAGE__`, `"__FRAMES__"`, `"__FPS__"` (video workflows): the keyframe to animate, clip length and frame rate

Then set `COMFYUI_WORKFLOW=` (images) or `COMFYUI_VIDEO_WORKFLOW=` (video) to the file's full path.

---

## For developers
- `npm run dev` · `npm test` (unit + full practice-mode pipeline, including a real FFmpeg render) · `npm run typecheck`
- Next.js 16 + TypeScript + Tailwind. Data in `./storage` (JSON + media). Plan: [docs/PLAN.md](docs/PLAN.md).
- Engines sit behind interfaces in `src/lib/providers/` (`LLMProvider`, `ImageProvider`, `VideoProvider`, `TTSProvider`), chosen in `.env.local`.
- Jobs run one at a time from a queue saved in `storage/jobs.json` (`src/lib/queue.ts`, `src/lib/worker.ts`). Assembly is in `src/lib/media/assemble.ts`.
