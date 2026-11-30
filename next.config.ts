import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
    // The Kokoro voice runs on ONNX Runtime, a native add-on: load these from node_modules instead of bundling them.
    serverExternalPackages: ['kokoro-js', '@huggingface/transformers', 'onnxruntime-node', 'onnxruntime-common', 'sharp', 'phonemizer']
};

export default nextConfig;
