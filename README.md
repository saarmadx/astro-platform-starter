# StoryForge

Turn a topic or story idea into a vertical 3D-animated explainer short: realistic 3D renders,
cinematic lighting, macro close-ups, x-ray cutaways, fast narration. **Everything runs free on your own PC.**

**Status:** Phase 1 is done: topic → script + shot list (+ fact check) → keyframe images on a shot board.
Coming next: animation (Phase 2), voice + captions + sound + final MP4 (Phase 3). See [docs/PLAN.md](docs/PLAN.md).

---

## Setup on Windows (step by step)

You install four free programs once. Total download is roughly 15 GB, mostly AI models.

### 1. Node.js (runs the StoryForge app)
1. Go to **https://nodejs.org** and download the **LTS** version (22 or newer).
2. Run the installer and click Next through everything.
3. To check it worked: open **PowerShell** (press the Windows key, type `powershell`, press Enter) and type `node -v`.
   You should see something like `v22.x.x`.

### 2. Get StoryForge onto your PC
1. Install **Git** from **https://git-scm.com/download/win** (click Next through everything).
2. In PowerShell:
   ```powershell
   cd $HOME\Documents
   git clone https://github.com/saarmadx/astro-platform-starter.git storyforge
   cd storyforge
   git checkout claude/storyforge-3d-shorts-d5eimq
   npm install
   ```
3. Copy the settings file: `copy .env.example .env.local`

**Try it right away (no AI needed):** run `npm run dev`, open **http://localhost:3000**, tick
**Practice mode**, and create a video. You'll get placeholder images so you can see how everything works.
Press `Ctrl+C` in PowerShell to stop the app.

### 3. Ollama (free AI that writes the script)
1. Download from **https://ollama.com/download** and install. It runs in the background (llama icon near the clock).
2. In PowerShell, download the script-writing model (about 5 GB, one time):
   ```powershell
   ollama pull qwen3:8b
   ```

### 4. ComfyUI (free AI that draws the images)
1. Go to **https://github.com/comfyanonymous/ComfyUI/releases** and download the newest
   **ComfyUI_windows_portable_nvidia** `.7z` file. Extract it to a simple place like `C:\ComfyUI`
   (if Windows can't open `.7z`, install **7-Zip** from https://www.7-zip.org).
2. Download the image model **sd_xl_base_1.0.safetensors** (about 7 GB) from
   **https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0/tree/main**
   and put it in `C:\ComfyUI\ComfyUI\models\checkpoints\`.
3. Start ComfyUI by double-clicking **run_nvidia_gpu.bat**. Leave that black window open while you use StoryForge.

> 💡 **Better-looking images (optional):** realistic SDXL models such as *Juggernaut XL* (free on civitai.com or
> huggingface.co) often look more like high-end 3D renders than the base model. Put the file in the same
> `checkpoints` folder and set `COMFYUI_SDXL_CHECKPOINT=` to its file name in `.env.local`.

### 5. Run StoryForge
```powershell
cd $HOME\Documents\storyforge
npm run dev
```
Open **http://localhost:3000**. The **AI engines** box on the right should show two green dots.
If a dot is red, it tells you what's wrong (for example "Start ComfyUI").

---

## Using it
1. Type a topic, choose a length, a type (**Facts** get double-checked; **Story** doesn't), and a look.
2. StoryForge writes the script (1–3 min), then draws a reference image for each recurring character or object, then one image per shot.
   On an RTX 4060, expect roughly 30–90 seconds per image. You can close the page; work continues in the background,
   one step at a time, as long as `npm run dev` is running.
3. On the **shot board**, for each shot you can:
   - **Regenerate image**: replace it with a new one
   - **+2 variations**: make two more options, then click a thumbnail to pick the best
   - **Edit**: change the narration, what the image shows, or the camera move (then "Save & re-render")
4. Check the **Fact check** box. Anything marked **CHECK** or **WRONG** should be fixed in the narration.

## Troubleshooting
| Problem | Fix |
|---|---|
| "Could not reach Ollama" | Start the Ollama app (llama icon near the clock). |
| "Ollama doesn't have the model" | Run `ollama pull qwen3:8b` |
| "Could not reach ComfyUI" | Double-click `run_nvidia_gpu.bat` and wait until it says it's running on port 8188. |
| "Value not in list … ckpt_name" | The model file name in `.env.local` doesn't match the file in `models\checkpoints`. |
| "CUDA out of memory" | Close games and other GPU-heavy apps, or lower `KEYFRAME_WIDTH/HEIGHT` to 576x1024. |

## Optional: FLUX images (sharper, better at following descriptions)
1. In ComfyUI, install **ComfyUI-Manager** (https://github.com/ltdrdata/ComfyUI-Manager), then use it to install the **ComfyUI-GGUF** add-on and restart ComfyUI.
2. Download into `C:\ComfyUI\ComfyUI\models\`:
   - `unet\flux1-schnell-Q4_K_S.gguf` from https://huggingface.co/city96/FLUX.1-schnell-gguf
   - `clip\t5xxl_fp8_e4m3fn.safetensors` and `clip\clip_l.safetensors` from https://huggingface.co/comfyanonymous/flux_text_encoders
   - `vae\ae.safetensors` from https://huggingface.co/black-forest-labs/FLUX.1-schnell (you may need a free Hugging Face account)
3. In `.env.local` set `COMFYUI_WORKFLOW=flux-schnell-gguf` and restart StoryForge.

## Using your own ComfyUI workflow
Build any workflow in ComfyUI, enable **Dev mode** in settings, use **Export (API)**, then in the JSON replace the prompt
text with `__PROMPT__`, the negative with `__NEGATIVE__`, and the seed/width/height values with `"__SEED__"`, `"__WIDTH__"`, `"__HEIGHT__"`.
For character consistency, a `LoadImage` node with `"__REF_IMAGE__"` receives the character's reference image.
Set `COMFYUI_WORKFLOW=C:\path\to\workflow.json`.

---

## For developers
- `npm run dev`: start the app · `npm test`: run tests · `npm run typecheck`
- Next.js 16 + TypeScript + Tailwind. Data lives in `./storage` (JSON + images).
- Engines sit behind interfaces in `src/lib/providers/` (`LLMProvider`, `ImageProvider`) and are chosen in `.env.local`.
- Jobs run one at a time from a queue saved in `storage/jobs.json` (`src/lib/queue.ts`, `src/lib/worker.ts`).
