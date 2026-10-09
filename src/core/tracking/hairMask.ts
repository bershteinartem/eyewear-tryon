import { DataTexture, LinearFilter, RedFormat, UnsignedByteType, Vector2 } from 'three';
import hairWorkerUrl from './hairWorker.ts?worker&url';

/** Shared uniforms the temple shader reads (see render/templeBend.ts). */
export interface HairUniforms {
  uHairMask: { value: DataTexture };
  uHairOn: { value: number };
  uViewport: { value: Vector2 };
  /** face anchor (frame uv, y down) in the current frame and in the frame the mask came from */
  uHairAnchorNow: { value: Vector2 };
  uHairAnchorMask: { value: Vector2 };
  /** mask-frame face size / current face size */
  uHairScale: { value: number };
}

export function makeHairUniforms(): HairUniforms {
  const tex = new DataTexture(new Uint8Array([0]), 1, 1, RedFormat, UnsignedByteType);
  tex.needsUpdate = true;
  return {
    uHairMask: { value: tex },
    uHairOn: { value: 0 },
    uViewport: { value: new Vector2(1, 1) },
    uHairAnchorNow: { value: new Vector2(0.5, 0.5) },
    uHairAnchorMask: { value: new Vector2(0.5, 0.5) },
    uHairScale: { value: 1 },
  };
}

/** Where the face is in a frame: a point on the nose bridge and the eye-corner distance (frame uv). */
export interface FaceAnchor {
  x: number;
  y: number;
  size: number;
}

export interface HairSegmenter {
  readonly mode: 'worker' | 'sync';
  readonly delegate: string;
  /** main-thread ms spent on this call */
  update(source: CanvasImageSource & { width: number; height: number }, timestampMs: number, anchor: FaceAnchor): number;
  /** segmentation time per mask (worker side for 'worker'), ms */
  readonly segMs: number;
  close(): void;
}

const MASK_WIDTH = 192;

function uploadMask(uniforms: HairUniforms, bytes: Uint8Array, w: number, h: number, anchor: FaceAnchor): void {
  const tex = uniforms.uHairMask.value;
  if (tex.image.width !== w || tex.image.height !== h) {
    tex.dispose();
    const next = new DataTexture(bytes, w, h, RedFormat, UnsignedByteType);
    next.minFilter = next.magFilter = LinearFilter;
    next.flipY = false;
    uniforms.uHairMask.value = next;
  } else {
    (tex.image as { data: Uint8Array }).data = bytes;
  }
  uniforms.uHairMask.value.needsUpdate = true;
  uniforms.uHairAnchorMask.value.set(anchor.x, anchor.y);
  maskSize.set(uniforms, anchor.size);
  uniforms.uHairOn.value = 1;
}

// face size of the frame the current mask came from, per uniforms set
const maskSize = new WeakMap<HairUniforms, number>();

/** Per frame: keeps the (possibly older) mask on the face while the head moves. */
export function trackHairMask(uniforms: HairUniforms, now: FaceAnchor): void {
  uniforms.uHairAnchorNow.value.set(now.x, now.y);
  const s = maskSize.get(uniforms);
  uniforms.uHairScale.value = s && now.size > 0 ? s / now.size : 1;
}

function downscaler() {
  const small = document.createElement('canvas');
  const ctx = small.getContext('2d')!;
  return (source: CanvasImageSource & { width: number; height: number }) => {
    const w = MASK_WIDTH;
    const h = Math.max(1, Math.round((w * source.height) / source.width));
    if (small.width !== w || small.height !== h) {
      small.width = w;
      small.height = h;
    }
    ctx.drawImage(source, 0, 0, w, h);
    return small;
  };
}

/** Worker scripts must be same-origin; when the widget is served from a CDN, wrap it in a blob. */
function spawnWorker(url: string): Worker {
  const abs = new URL(url, import.meta.url).href;
  try {
    if (new URL(abs).origin === location.origin) return new Worker(abs, { type: 'module' });
  } catch {
    /* fall through */
  }
  const blob = new Blob([`import ${JSON.stringify(abs)};`], { type: 'text/javascript' });
  return new Worker(URL.createObjectURL(blob), { type: 'module' });
}

async function createWorkerSegmenter(opts: { wasmBaseUrl: string; modelUrl: string }, uniforms: HairUniforms): Promise<HairSegmenter> {
  const worker = spawnWorker(hairWorkerUrl);
  const delegate = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('hair worker init timeout')), 20000);
    worker.onerror = (e) => {
      clearTimeout(timer);
      reject(e instanceof ErrorEvent ? new Error(e.message) : new Error('hair worker failed'));
    };
    worker.onmessage = (e) => {
      if (e.data.type === 'ready') {
        clearTimeout(timer);
        resolve(e.data.delegate);
      } else if (e.data.type === 'error') {
        clearTimeout(timer);
        reject(new Error(e.data.message));
      }
    };
    worker.postMessage({
      type: 'init',
      wasmBaseUrl: new URL(opts.wasmBaseUrl, location.href).href,
      modelUrl: new URL(opts.modelUrl, location.href).href,
    });
  });
  const shrink = downscaler();
  let busy = false;
  let nextId = 0;
  const pending = new Map<number, FaceAnchor>();
  const api = {
    mode: 'worker' as const,
    delegate,
    segMs: 0,
    update(source: CanvasImageSource & { width: number; height: number }, ts: number, anchor: FaceAnchor): number {
      if (busy) return 0;
      const t0 = performance.now();
      busy = true;
      const id = nextId++;
      pending.set(id, { ...anchor });
      createImageBitmap(shrink(source)).then(
        (bitmap) => worker.postMessage({ type: 'frame', bitmap, ts, id }, [bitmap]),
        () => {
          busy = false;
          pending.delete(id);
        },
      );
      return performance.now() - t0;
    },
    close() {
      worker.terminate();
    },
  };
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type !== 'mask') return;
    busy = false;
    const anchor = pending.get(m.id);
    pending.delete(m.id);
    api.segMs = api.segMs ? api.segMs * 0.8 + m.ms * 0.2 : m.ms;
    if (m.bytes && anchor) uploadMask(uniforms, m.bytes, m.width, m.height, anchor);
  };
  return api;
}

async function createSyncSegmenter(opts: { wasmBaseUrl: string; modelUrl: string }, uniforms: HairUniforms): Promise<HairSegmenter> {
  const { FilesetResolver, ImageSegmenter } = await import('@mediapipe/tasks-vision');
  const fileset = await FilesetResolver.forVisionTasks(opts.wasmBaseUrl.replace(/\/$/, ''));
  const make = (delegate: 'GPU' | 'CPU') =>
    ImageSegmenter.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: opts.modelUrl, delegate },
      runningMode: 'VIDEO',
      outputConfidenceMasks: true,
      outputCategoryMask: false,
    });
  let seg;
  let delegate = 'GPU';
  try {
    seg = await make('GPU');
  } catch {
    seg = await make('CPU');
    delegate = 'CPU';
  }
  const shrink = downscaler();
  let lastTs = -1;
  return {
    mode: 'sync',
    delegate,
    segMs: 0,
    update(source, timestampMs, anchor) {
      const t0 = performance.now();
      const small = shrink(source);
      const ts = Math.max(timestampMs, lastTs + 1);
      lastTs = ts;
      const res = seg.segmentForVideo(small, ts);
      const masks = res.confidenceMasks;
      const hair = masks && masks.length > 1 ? masks[1] : masks?.[0];
      if (hair) {
        const f = hair.getAsFloat32Array();
        const bytes = new Uint8Array(f.length);
        for (let i = 0; i < f.length; i++) bytes[i] = f[i] * 255;
        uploadMask(uniforms, bytes, hair.width, hair.height, anchor);
      }
      res.close();
      const ms = performance.now() - t0;
      (this as { segMs: number }).segMs = ms;
      return ms;
    },
    close() {
      seg.close();
    },
  };
}

/**
 * MediaPipe hair segmentation on a small copy of the camera frame. The mask is a hair-confidence
 * image aligned with the frame; temples fade where hair lies over them (only past the hinge).
 * Runs in a Web Worker when possible; falls back to the main thread (the engine then calls it
 * less often).
 */
export async function createHairSegmenter(
  opts: { wasmBaseUrl: string; modelUrl: string; worker?: boolean },
  uniforms: HairUniforms,
): Promise<HairSegmenter> {
  if (opts.worker !== false && typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined') {
    try {
      return await createWorkerSegmenter(opts, uniforms);
    } catch (e) {
      console.warn('[eyewear-tryon] hair worker unavailable, segmenting on the main thread', e);
    }
  }
  return createSyncSegmenter(opts, uniforms);
}
