import { defineConfig } from 'astro/config';
import netlify from '@astrojs/netlify';
import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';

// the optional paid keys that add-paid-keys.bat saves (.env); without that file everything free still works
try {
    process.loadEnvFile('.env');
} catch {
    /* no keys saved */
}

// https://astro.build/config
export default defineConfig({
    // Astro's own developer bar would pop up at the bottom of the app
    devToolbar: { enabled: false },
    vite: {
        // no live connection to the page: it would reload the page (and stop your work) when the PC wakes from sleep.
        // It doesn't watch the files either: a locked or half-copied file can stop the app on Windows
        // (scripts/run.mjs notices a new version instead). Changing the code? Start with LIVE_RELOAD=1.
        // strictPort: the app window always looks at 4321, so never quietly move to another number.
        server: process.env.LIVE_RELOAD ? {} : { hmr: false, ws: false, watch: null, strictPort: true },
        plugins: [tailwindcss()],
        // ffmpeg.wasm spins up its own web worker; pre-bundling breaks that in dev
        optimizeDeps: {
            exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'],
            // prepared at start: found later, they make the page reload in the middle of captioning
            include: ['@huggingface/transformers', '@mediapipe/tasks-vision', 'lucide-react']
        }
    },
    integrations: [react()],
    // the website extras (edge functions, image service) are not used on your own PC, and starting them needs internet
    adapter: netlify({ devFeatures: { edgeFunctions: false, images: false, environmentVariables: false } })
});
