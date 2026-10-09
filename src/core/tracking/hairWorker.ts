/// <reference lib="webworker" />
/**
 * Hair segmentation off the main thread. On an iPhone the segmenter takes ~28 ms per call; run
 * inline it costs every other camera frame. Here it runs at whatever rate the device manages and
 * the main thread only pays for a small ImageBitmap.
 *
 * Protocol: {type:'init', wasmBaseUrl, modelUrl} -> {type:'ready', delegate} | {type:'error'}
 *           {type:'frame', bitmap, ts, id}      -> {type:'mask', id, width, height, bytes, ms}
 */
import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';

declare const self: DedicatedWorkerGlobalScope;

let seg: ImageSegmenter | null = null;
let lastTs = -1;

async function init(wasmBaseUrl: string, modelUrl: string): Promise<string> {
  const fileset = await FilesetResolver.forVisionTasks(wasmBaseUrl.replace(/\/$/, ''));
  // MediaPipe loads its wasm glue with importScripts; a module worker has none, so it falls back to
  // import(), where the glue breaks: it is sloppy-mode code (block-level function declarations,
  // top-level `var ModuleFactory`). Evaluate it as sloppy code once (Function bodies are sloppy)
  // and give MediaPipe a one-line loader that publishes the factory on the worker global. Each
  // attempt needs a fresh URL because an imported module is never evaluated twice, and MediaPipe
  // clears self.ModuleFactory after use.
  const glue = await (await fetch(fileset.wasmLoaderPath)).text();
  const factory = new Function(`${glue}\n;return ModuleFactory;`)();
  (self as unknown as { __ewtModuleFactory: unknown }).__ewtModuleFactory = factory;
  const freshGlue = () =>
    URL.createObjectURL(new Blob(['self.ModuleFactory = self.__ewtModuleFactory;'], { type: 'text/javascript' }));
  const make = (delegate: 'GPU' | 'CPU') =>
    ImageSegmenter.createFromOptions(
      { ...fileset, wasmLoaderPath: freshGlue() },
      {
        baseOptions: { modelAssetPath: modelUrl, delegate },
        runningMode: 'VIDEO',
        outputConfidenceMasks: true,
        outputCategoryMask: false,
      },
    );
  try {
    seg = await make('GPU');
    return 'GPU';
  } catch (e) {
    console.warn('[eyewear-tryon] hair worker: GPU delegate failed, using CPU', e);
    seg = await make('CPU');
    return 'CPU';
  }
}

self.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  if (m.type === 'init') {
    try {
      const delegate = await init(m.wasmBaseUrl, m.modelUrl);
      self.postMessage({ type: 'ready', delegate });
    } catch (err) {
      self.postMessage({ type: 'error', message: String(err) });
    }
    return;
  }
  if (m.type === 'frame') {
    const bitmap = m.bitmap as ImageBitmap;
    if (!seg) {
      bitmap.close();
      return;
    }
    const t0 = performance.now();
    const ts = Math.max(m.ts as number, lastTs + 1);
    lastTs = ts;
    try {
      const res = seg.segmentForVideo(bitmap, ts);
      const masks = res.confidenceMasks;
      const hair = masks && masks.length > 1 ? masks[1] : masks?.[0];
      if (hair) {
        const f = hair.getAsFloat32Array();
        const bytes = new Uint8Array(f.length);
        for (let i = 0; i < f.length; i++) bytes[i] = f[i] * 255;
        self.postMessage(
          { type: 'mask', id: m.id, width: hair.width, height: hair.height, bytes, ms: performance.now() - t0 },
          [bytes.buffer],
        );
      } else {
        self.postMessage({ type: 'mask', id: m.id, width: 0, height: 0, bytes: null, ms: performance.now() - t0 });
      }
      res.close();
    } catch (err) {
      self.postMessage({ type: 'mask', id: m.id, width: 0, height: 0, bytes: null, ms: 0, error: String(err) });
    } finally {
      bitmap.close();
    }
  }
};
