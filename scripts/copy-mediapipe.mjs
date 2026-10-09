// Self-hosts MediaPipe wasm next to the app (nothing is loaded from Google at runtime).
// FilesetResolver.forVisionTasks() picks vision_wasm_internal (SIMD) or the _nosimd fallback.
import { copyFileSync, mkdirSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
const from = 'node_modules/@mediapipe/tasks-vision/wasm';
const to = 'public/mediapipe/wasm';
rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm', 'vision_wasm_nosimd_internal.js', 'vision_wasm_nosimd_internal.wasm']) {
  copyFileSync(`${from}/${f}`, `${to}/${f}`);
}
const model = 'public/mediapipe/face_landmarker.task';
if (!existsSync(model)) {
  console.error('Missing', model, '- download once: https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task');
  process.exit(1);
}
console.log('wasm copied; model sha256', createHash('sha256').update(readFileSync(model)).digest('hex'));
