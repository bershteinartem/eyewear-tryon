import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { cpSync, mkdirSync } from 'node:fs';

// Embeddable widget: dist/widget/eyewear-tryon.js (+ lazy chunks) and the static assets it needs.
// Upload the whole dist/widget folder to a CDN or the site's static directory.
export default defineConfig({
  publicDir: false,
  // asset and worker URLs relative to the script, wherever the widget folder is hosted
  base: './',
  // hair segmentation runs in a module worker (src/core/tracking/hairWorker.ts)
  worker: { format: 'es', rollupOptions: { output: { entryFileNames: 'chunks/[name]-[hash].js', chunkFileNames: 'chunks/[name]-[hash].js' } } },
  build: {
    outDir: 'dist/widget',
    emptyOutDir: true,
    target: 'es2020',
    lib: {
      entry: resolve(__dirname, 'src/widget/index.ts'),
      formats: ['es'],
      fileName: () => 'eyewear-tryon.js',
    },
    rollupOptions: {
      output: { chunkFileNames: 'chunks/[name]-[hash].js' },
    },
  },
  plugins: [
    {
      name: 'copy-widget-assets',
      closeBundle() {
        const out = resolve(__dirname, 'dist/widget');
        mkdirSync(out, { recursive: true });
        for (const dir of ['models', 'mediapipe', 'textures']) {
          cpSync(resolve(__dirname, 'public', dir), resolve(out, dir), {
            recursive: true,
            filter: (src) => !src.endsWith('generator-report.json'),
          });
        }
        cpSync(resolve(__dirname, 'embed.html'), resolve(out, 'embed.html'));
      },
    },
  ],
});
