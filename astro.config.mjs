import { defineConfig } from 'astro/config';
import netlify from '@astrojs/netlify';
import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';

// https://astro.build/config
export default defineConfig({
    // Astro's own developer bar would pop up at the bottom of the app
    devToolbar: { enabled: false },
    vite: {
        // no live connection to the page: it would reload the page (and stop your work) when the PC wakes from sleep.
        // Changing the code? Start with LIVE_RELOAD=1 to have it.
        server: process.env.LIVE_RELOAD ? {} : { hmr: false, ws: false },
        plugins: [tailwindcss()],
        // ffmpeg.wasm spins up its own web worker; pre-bundling breaks that in dev
        optimizeDeps: {
            exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'],
            // prepared at start: found later, they make the page reload in the middle of captioning
            include: ['@huggingface/transformers', '@mediapipe/tasks-vision', 'lucide-react']
        }
    },
    integrations: [react()],
    adapter: netlify()
});
