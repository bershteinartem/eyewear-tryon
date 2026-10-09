import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { CANONICAL_VERTICES, CANONICAL_VERTEX_COUNT } from '../src/core/data/canonicalFace';
import { project, type FrameSize } from '../src/core/tracking/projection';
import type { FaceObservation } from '../src/core/tracking/detector';
import { LM } from '../src/core/tracking/landmarks';

export interface SyntheticHead {
  /** true size factor relative to the canonical model */
  k: number;
  /** per-axis shape scaling applied to the canonical model (proportions) */
  shape?: [number, number, number];
  yawDeg?: number;
  pitchDeg?: number;
  rollDeg?: number;
  /** true distance from camera in cm */
  distanceCm?: number;
  offsetCm?: [number, number];
  frame?: FrameSize;
  /** pixel noise sigma */
  noisePx?: number;
  seed?: number;
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Head-local shape (cm, canonical scale) incl. synthetic iris points. */
export function syntheticShape(h: SyntheticHead): Vector3[] {
  const [sx, sy, sz] = h.shape ?? [1, 1, 1];
  const pts: Vector3[] = [];
  for (let i = 0; i < CANONICAL_VERTEX_COUNT; i++) {
    pts.push(new Vector3(CANONICAL_VERTICES[i * 3] * sx, CANONICAL_VERTICES[i * 3 + 1] * sy, CANONICAL_VERTICES[i * 3 + 2] * sz));
  }
  // iris: centre between eye corners, 2.5 mm forward; ring radius = 11.7mm / 2 at TRUE size -> /k in canonical scale
  const r = 0.585 / h.k;
  const eye = (a: number, b: number) => pts[a].clone().add(pts[b]).multiplyScalar(0.5).add(new Vector3(0, 0, 0.25));
  for (const c of [eye(LM.rightEyeOuter, LM.rightEyeInner), eye(LM.leftEyeOuter, LM.leftEyeInner)]) {
    pts.push(c.clone());
    pts.push(c.clone().add(new Vector3(r, 0, 0)));
    pts.push(c.clone().add(new Vector3(0, r, 0)));
    pts.push(c.clone().add(new Vector3(-r, 0, 0)));
    pts.push(c.clone().add(new Vector3(0, -r, 0)));
  }
  return pts;
}

export function syntheticObservation(h: SyntheticHead, timestampMs = 0): FaceObservation {
  const frame = h.frame ?? { width: 1280, height: 720 };
  const d = (Math.PI / 180);
  const q = new Quaternion().setFromEuler(new Euler((h.pitchDeg ?? 0) * d, (h.yawDeg ?? 0) * d, (h.rollDeg ?? 0) * d, 'YXZ'));
  const [ox, oy] = h.offsetCm ?? [0, 0];
  // a head k times bigger at distance D looks identical to a canonical head at D/k
  const t = new Vector3(ox, oy, -(h.distanceCm ?? 50)).multiplyScalar(1 / h.k);
  const M = new Matrix4().compose(t, q, new Vector3(1, 1, 1));
  const rand = rng(h.seed ?? 1);
  const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
  const pts = syntheticShape(h);
  const lm = new Float32Array(pts.length * 3);
  pts.forEach((p, i) => {
    const c = p.clone().applyMatrix4(M);
    const [u, v] = project([c.x, c.y, c.z], frame);
    const n = h.noisePx ?? 0;
    lm[i * 3] = u + (gauss() * n) / frame.width;
    lm[i * 3 + 1] = v + (gauss() * n) / frame.height;
    lm[i * 3 + 2] = 0;
  });
  return {
    timestampMs,
    frame,
    landmarks: lm,
    matrix: Float32Array.from(M.elements),
    blendshapes: { eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05 },
  };
}
