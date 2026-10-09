import { Matrix4, Quaternion, Vector3, Euler } from 'three';
import { CANONICAL_VERTICES, CANONICAL_VERTEX_COUNT } from '../data/canonicalFace';
import type { FaceObservation } from '../tracking/detector';
import { unproject } from '../tracking/projection';
import { LM } from '../tracking/landmarks';

export interface HeadPose {
  /** camera-space translation, cm, at MediaPipe's canonical scale */
  position: Vector3;
  quaternion: Quaternion;
  scale: number;
  /** degrees; yaw > 0 = head turned to the subject's left */
  yaw: number;
  pitch: number;
  roll: number;
}

export function poseFromMatrix(matrix: ArrayLike<number>): HeadPose {
  const m = new Matrix4().fromArray(Array.from(matrix));
  const position = new Vector3();
  const quaternion = new Quaternion();
  const scale = new Vector3();
  m.decompose(position, quaternion, scale);
  const e = new Euler().setFromQuaternion(quaternion, 'YXZ');
  const deg = 180 / Math.PI;
  return {
    position,
    quaternion,
    scale: (scale.x + scale.y + scale.z) / 3,
    yaw: e.y * deg,
    pitch: e.x * deg,
    roll: e.z * deg,
  };
}

export const IRIS_POINT_COUNT = 478;

/**
 * Back-projects every landmark into head-local space (canonical axes, cm, MediaPipe scale).
 * Each landmark keeps its observed image position but takes the depth of the matching
 * canonical vertex, so widths and heights are the user's own while depth stays canonical.
 * Iris points (468..477) take the depth of their eye's corners, pushed slightly forward.
 */
export function backProjectToHeadLocal(obs: FaceObservation): Float32Array {
  const M = new Matrix4().fromArray(Array.from(obs.matrix));
  const Minv = M.clone().invert();
  const n = Math.min(obs.landmarks.length / 3, IRIS_POINT_COUNT);
  const out = new Float32Array(IRIS_POINT_COUNT * 3);
  const v = new Vector3();
  const depth = new Float32Array(n);
  for (let i = 0; i < Math.min(n, CANONICAL_VERTEX_COUNT); i++) {
    v.set(CANONICAL_VERTICES[i * 3], CANONICAL_VERTICES[i * 3 + 1], CANONICAL_VERTICES[i * 3 + 2]).applyMatrix4(M);
    depth[i] = v.z;
  }
  const eyeDepth = (a: number, b: number) => (depth[a] + depth[b]) / 2 + 0.25; // cornea sits ~2.5 mm in front
  for (let i = CANONICAL_VERTEX_COUNT; i < n; i++) {
    depth[i] = i < 473 ? eyeDepth(LM.rightEyeOuter, LM.rightEyeInner) : eyeDepth(LM.leftEyeOuter, LM.leftEyeInner);
  }
  for (let i = 0; i < n; i++) {
    const p = unproject(obs.landmarks[i * 3], obs.landmarks[i * 3 + 1], depth[i], obs.frame);
    v.set(p[0], p[1], p[2]).applyMatrix4(Minv);
    out[i * 3] = v.x;
    out[i * 3 + 1] = v.y;
    out[i * 3 + 2] = v.z;
  }
  return out;
}

/** Camera-space z (cm, negative) of a canonical vertex under the observation's pose. */
export function cameraDepth(obs: FaceObservation, i: number): number {
  const M = new Matrix4().fromArray(Array.from(obs.matrix));
  return new Vector3(CANONICAL_VERTICES[i * 3], CANONICAL_VERTICES[i * 3 + 1], CANONICAL_VERTICES[i * 3 + 2]).applyMatrix4(M).z;
}

/** Per-coordinate median of several head-local point sets. */
export function medianPoints(sets: Float32Array[]): Float32Array {
  const len = sets[0].length;
  const out = new Float32Array(len);
  const tmp = new Float32Array(sets.length);
  for (let j = 0; j < len; j++) {
    for (let s = 0; s < sets.length; s++) tmp[s] = sets[s][j];
    tmp.sort();
    const mid = tmp.length >> 1;
    out[j] = tmp.length % 2 ? tmp[mid] : (tmp[mid - 1] + tmp[mid]) / 2;
  }
  return out;
}

export function point(points: ArrayLike<number>, i: number): Vector3 {
  return new Vector3(points[i * 3], points[i * 3 + 1], points[i * 3 + 2]);
}

export function dist(points: ArrayLike<number>, a: number, b: number): number {
  return point(points, a).distanceTo(point(points, b));
}
