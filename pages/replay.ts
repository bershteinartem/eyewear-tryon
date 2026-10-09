// Frame-by-frame replay of a recorded video (JPEG frames) through the full engine.
// Driven from Playwright: await replay.init({...}); for each i: await replay.step(i).
import { Vector3 } from 'three';
import { TryOnEngine } from '../src/core/engine';
import { createMediaPipeDetector } from '../src/core/tracking/detector';
import { setTextureBase, type FinishPreset, type LensPreset } from '../src/core/render/materials';
import { poseFromMatrix } from '../src/core/calibration/headModel';
import type { CalibrationResult } from '../src/core/calibration/calibrator';
import { analyzeFace } from '../src/core/faceShape';

const glCanvas = document.getElementById('gl') as HTMLCanvasElement;
const src = document.createElement('canvas');
let engine: TryOnEngine;
let opts: { dir: string; fps: number; shape: string; finish?: FinishPreset; lens?: LensPreset; debugOcc?: boolean; drawLm?: boolean; hide?: string[]; smoothing?: { posMinCutoff: number; posBeta: number; rotMinCutoff: number; rotBeta: number } };

async function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}

const api = {
  async init(o: typeof opts) {
    opts = o;
    setTextureBase('/');
    const first = await loadImage(`${o.dir}/f0000.jpg`);
    src.width = first.naturalWidth;
    src.height = first.naturalHeight;
    glCanvas.style.width = `${src.width}px`;
    glCanvas.style.height = `${src.height}px`;
    const detector = await createMediaPipeDetector({ wasmBaseUrl: '/mediapipe/wasm', modelUrl: '/mediapipe/face_landmarker.task', mode: 'VIDEO' });
    engine = new TryOnEngine({ canvas: glCanvas, detector, tier: 'high', smoothing: o.smoothing, hair: { wasmBaseUrl: '/mediapipe/wasm', modelUrl: '/mediapipe/hair_segmenter.tflite' } });
    await engine.setFrame(`/models/${o.shape}.glb`, o.finish ? { front: o.finish, temples: o.finish, metal: o.finish.startsWith('metal') ? o.finish : undefined, lens: o.lens } : { lens: o.lens });
    return { width: src.width, height: src.height, delegate: detector.delegate };
  },

  /** ts: optional explicit timestamp (ms) to simulate phone timing jitter */
  async step(i: number, ts?: number) {
    const img = await loadImage(`${opts.dir}/f${String(i).padStart(4, '0')}.jpg`);
    src.getContext('2d')!.drawImage(img, 0, 0);
    const obs = engine.feed(src, ts ?? (i * 1000) / opts.fps);
    if (opts.hide?.length) {
      engine.renderer.scene.traverse((o) => {
        if (opts.hide!.includes('shadow') && o.name === 'shadow_catcher') o.visible = false;
        if (opts.hide!.includes('lens') && o.name.startsWith('lens_')) o.visible = false;
      });
      engine.renderer.render();
    }
    if (opts.debugOcc && engine.occluderGroup) {
      engine.occluderGroup.traverse((o) => {
        const m = (o as unknown as { material?: { colorWrite: boolean; wireframe: boolean; color?: { set(c: number): void } } }).material;
        if (m) {
          m.colorWrite = true;
          m.wireframe = true;
          m.color?.set(0x33ccff);
        }
      });
      engine.renderer.render();
    }
    let png = glCanvas.toDataURL('image/jpeg', 0.88);
    if (opts.drawLm && obs) {
      const c = document.createElement('canvas');
      c.width = glCanvas.width;
      c.height = glCanvas.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(glCanvas, 0, 0);
      const sx = c.width;
      const sy = c.height;
      const dot = (i: number, col: string, r = 3) => {
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(obs.landmarks[i * 3] * sx, obs.landmarks[i * 3 + 1] * sy, r, 0, Math.PI * 2);
        ctx.fill();
      };
      for (const i of [6, 168, 197, 195, 1]) dot(i, '#00e5ff');
      for (const i of [33, 133, 362, 263]) dot(i, '#ff3b30');
      for (const i of [468, 473]) dot(i, '#34c759', 4);
      png = c.toDataURL('image/jpeg', 0.88);
    }
    let info: Record<string, unknown> = { i, face: !!obs, calibrated: !!engine.calibrationResult, grain: engine.stats.grain, hair: engine.stats.hairMode, hairSegMs: +engine.stats.hairSegMs.toFixed(1), hairMs: +engine.stats.hairMs.toFixed(2) };
    if (obs) {
      const pose = poseFromMatrix(obs.matrix);
      // glasses origin projected to the image vs the sellion landmark: drift between them is jitter
      const holder = engine.renderer.glassesHolder;
      const p = holder.getWorldPosition(new Vector3()).project(engine.renderer.camera);
      const gx = ((p.x + 1) / 2) * src.width;
      const gy = ((1 - p.y) / 2) * src.height;
      info = {
        ...info,
        yaw: +pose.yaw.toFixed(1),
        pitch: +pose.pitch.toFixed(1),
        roll: +pose.roll.toFixed(1),
        glassesVisible: holder.visible,
        gx: +gx.toFixed(2),
        gy: +gy.toFixed(2),
        sx: +(obs.landmarks[6 * 3] * src.width).toFixed(2),
        sy: +(obs.landmarks[6 * 3 + 1] * src.height).toFixed(2),
        raw: { q: [pose.quaternion.x, pose.quaternion.y, pose.quaternion.z, pose.quaternion.w], t: [pose.position.x, pose.position.y, pose.position.z] },
        filt: { q: engine.renderer.head.quaternion.toArray(), t: engine.renderer.head.position.toArray() },
        k: engine.calibrationResult?.k ?? 1,
        anchor: holder.position.toArray(),
      };
    }
    return { png, info };
  },

  async setFrame(shape: string, finish?: FinishPreset, lens?: LensPreset) {
    const metal = finish?.startsWith('metal') ? finish : undefined;
    await engine.setFrame(`/models/${shape}.glb`, finish ? { front: finish, temples: finish, metal, lens } : { lens });
  },

  calibration() {
    const r = engine.calibrationResult;
    if (!r) return null;
    const a = analyzeFace(r.headMm, r.cameraDistanceMm);
    return {
      result: { ...r, headMm: Array.from(r.headMm) },
      fit: engine.fit,
      analysis: { shape: a.shape, size: a.size, measurements: a.measurements },
    };
  },

  inject(r: CalibrationResult & { headMm: number[] }) {
    engine.setCalibration({ ...r, headMm: Float32Array.from(r.headMm) });
  },
};

(window as unknown as { replay: typeof api }).replay = api;
