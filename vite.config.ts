import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { rmSync } from 'node:fs';

// Dev server + demo/debug pages. The embeddable widget bundle is built by vite.lib.config.ts.
export default defineConfig({
  // *.trycloudflare.com: temporary HTTPS tunnel for testing on a phone (camera needs HTTPS)
  server: { host: true, port: 5173, allowedHosts: ['.trycloudflare.com'] },
  preview: { host: true, port: 4173, allowedHosts: ['.trycloudflare.com'] },
  build: {
    outDir: 'dist/site',
    rollupOptions: {
      input: {
        demo: resolve(__dirname, 'index.html'),
        debug: resolve(__dirname, 'pages/debug.html'),
        shop: resolve(__dirname, 'pages/shop-example.html'),
      },
    },
  },
  worker: { format: 'es' },
  plugins: [
    {
      // public/dev holds local test media (face photos, a link to recorded video frames) for the
      // debug and replay pages; it must never ship
      name: 'strip-dev-media',
      apply: 'build',
      closeBundle() {
        rmSync(resolve(__dirname, 'dist/site/dev'), { recursive: true, force: true });
      },
    },
  ],
  optimizeDeps: { exclude: ['@mediapipe/tasks-vision'] },
});
