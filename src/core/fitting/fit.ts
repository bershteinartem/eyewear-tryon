import { LM } from '../tracking/landmarks';
import { surfaceZ } from './faceSurface';

/** Fit metadata written by the generator into the GLB root extras (metres, glTF axes). */
export interface FrameFitMeta {
  shape: string;
  nameRu?: string;
  construction: 'acetate' | 'metal' | 'browline' | string;
  lensWidth: number;
  lensHeight: number;
  bridge: number;
  templeLength: number;
  lengthToBend: number;
  pantoDeg: number;
  wrapDeg: number;
  padContactL: [number, number, number];
  padContactR: [number, number, number];
  padSpacing: number;
  hingeL: [number, number, number];
  hingeR: [number, number, number];
  lensCenterL: [number, number, number];
  lensCenterR: [number, number, number];
}

export interface FitConstants {
  /** lens back surface to cornea, mm */
  vertexDistance: number;
  minVertexDistance: number;
  /** pupil height inside the lens as a fraction of lens height from the bottom */
  pupilHeightFrac: number;
  /** clearance between pads and skin, mm */
  padClearance: number;
  /** ear top: behind the cornea, mm (scaled by face size) */
  earBehindCornea: number;
  /** ear top: below the outer eye corners, mm */
  earBelowCanthus: number;
  /** ear top: inside the zygion landmark (234/454) laterally, mm */
  earInsideTemple: number;
  maxExtraTiltDeg: number;
  minExtraTiltDeg: number;
  maxSplayDeg: number;
  minSplayDeg: number;
}

export const DEFAULT_FIT: FitConstants = {
  vertexDistance: 12,
  minVertexDistance: 9,
  pupilHeightFrac: 0.56,
  padClearance: 0.4,
  // ear-root top, triangulated on real profile video frames (head-local, MediaPipe depth scale)
  earBehindCornea: 72,
  earBelowCanthus: 12,
  earInsideTemple: 2,
  maxExtraTiltDeg: 6,
  minExtraTiltDeg: -5,
  maxSplayDeg: 10,
  minSplayDeg: -6,
};

export interface GlassesFit {
  /** frame origin in head-local mm */
  position: [number, number, number];
  /** extra pitch about X (radians); positive = bottom of the front towards the face */
  pitch: number;
  /** hinge yaw about Y in the frame's local space (radians), ready to assign to the hinge nodes */
  hingeYawL: number;
  hingeYawR: number;
  /**
   * Full hinge orientation (x, y, z, w) in frame-local space: the temple aimed at the ear root,
   * i.e. splay plus the downward "temple bend" an optician applies when ears sit low or high.
   */
  hingeQuatL: [number, number, number, number];
  hingeQuatR: [number, number, number, number];
  /** diagnostics */
  earL: [number, number, number];
  earR: [number, number, number];
  vertexDistanceMm: number;
  totalPantoDeg: number;
  splayDegL: number;
  splayDegR: number;
  padsOnSkin: boolean;
  /** distance from each hinge to the ear root along the temple, mm: where the earpiece bends down */
  bendL: number;
  bendR: number;
}

type V3 = [number, number, number];
const deg = Math.PI / 180;

/**
 * Frame width that suits a face, as a fraction of the distance between landmarks 127/356. Those
 * points sit on the face outline near the front of the ears, wider than the temples an optician
 * looks at: on MediaPipe's average adult head they are ~155 mm apart, while the average adult
 * frame is ~138-140 mm. 0.9 keeps the frame's edges inside the face outline at eye level.
 */
export const FRAME_TO_TEMPLE_RATIO = 0.9;
/** Limits of the size adaptation: beyond these the frame would look like a different design. */
export const FIT_SCALE_MIN = 0.82;
export const FIT_SCALE_MAX = 1.1;

/** Ideal total front width for this head, mm. */
export function idealFrameWidthMm(headMm: ArrayLike<number>): number {
  const templeWidth = Math.abs(headMm[LM.leftTemple * 3] - headMm[LM.rightTemple * 3]);
  return idealFrameWidthFromTemples(templeWidth);
}

export function idealFrameWidthFromTemples(templeWidthMm: number): number {
  return templeWidthMm * FRAME_TO_TEMPLE_RATIO;
}

/** Front scale that shows a frame in the wearer's size (as if the right size were picked). */
export function fitScale(targetWidthMm: number, frontWidthMm: number): number {
  if (!(targetWidthMm > 0) || !(frontWidthMm > 0)) return 1;
  return Math.min(FIT_SCALE_MAX, Math.max(FIT_SCALE_MIN, targetWidthMm / frontWidthMm));
}

/**
 * Fit metadata of the same frame in another size: width and height scale by s, depth does not.
 * Sizes of one model differ in eye size and bridge; front depth and temple length stay the same
 * (temples follow the head, not the face width), so the earpiece still reaches the ear.
 * The model is scaled the same way: (s, s, 1).
 */
export function scaleMeta(meta: FrameFitMeta, s: number): FrameFitMeta {
  const v = (a: [number, number, number]): [number, number, number] => [a[0] * s, a[1] * s, a[2]];
  return {
    ...meta,
    lensWidth: meta.lensWidth * s,
    lensHeight: meta.lensHeight * s,
    bridge: meta.bridge * s,
    padSpacing: meta.padSpacing * s,
    padContactL: v(meta.padContactL),
    padContactR: v(meta.padContactR),
    hingeL: v(meta.hingeL),
    hingeR: v(meta.hingeR),
    lensCenterL: v(meta.lensCenterL),
    lensCenterR: v(meta.lensCenterR),
  };
}

function p(points: ArrayLike<number>, i: number): V3 {
  return [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]];
}

function rotX(v: V3, a: number): V3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [v[0], v[1] * c - v[2] * s, v[1] * s + v[2] * c];
}

function mm(v: [number, number, number]): V3 {
  return [v[0] * 1000, v[1] * 1000, v[2] * 1000];
}

/**
 * Seats a frame on a personal head model (head-local mm, MediaPipe canonical axes:
 * +X subject's left, +Y up, +Z forward). Pure function; computed once per frame model after
 * calibration, so per-frame tracking noise never moves the glasses relative to the head.
 */
export function fitGlasses(headMm: ArrayLike<number>, meta: FrameFitMeta, c: FitConstants = DEFAULT_FIT): GlassesFit {
  const pupilR = p(headMm, LM.rightIrisCenter);
  const pupilL = p(headMm, LM.leftIrisCenter);
  const pupilY = (pupilR[1] + pupilL[1]) / 2;
  const corneaZ = Math.max(pupilR[2], pupilL[2]) + 2.5;
  const canthusY = (headMm[LM.rightEyeOuter * 3 + 1] + headMm[LM.leftEyeOuter * 3 + 1]) / 2;
  const eyeSpan = Math.abs(headMm[LM.leftEyeOuter * 3] - headMm[LM.rightEyeOuter * 3]);
  const faceScale = eyeSpan / 88.9; // canonical outer-canthus distance

  const x0 = headMm[LM.sellion * 3];
  const y0 = pupilY - (c.pupilHeightFrac - 0.5) * meta.lensHeight;

  const padL = mm(meta.padContactL);
  const padR = mm(meta.padContactR);
  const hingeL = mm(meta.hingeL);
  const hingeR = mm(meta.hingeR);
  const lensC = mm(meta.lensCenterL);
  const builtInPanto = meta.pantoDeg * deg;

  const earY = canthusY - c.earBelowCanthus;
  const earZ = corneaZ - c.earBehindCornea * faceScale;
  const earL: V3 = [headMm[LM.leftZygion * 3] - c.earInsideTemple, earY, earZ];
  const earR: V3 = [headMm[LM.rightZygion * 3] + c.earInsideTemple, earY, earZ];

  let pitch = 0;
  let z0 = corneaZ + c.vertexDistance;
  let padsOnSkin = true;

  const seatDepth = (theta: number): number => {
    // the frame slides back until the first pad touches the nose
    let need = -Infinity;
    for (const pad of [padL, padR]) {
      const q = rotX(pad, theta);
      const sz = surfaceZ(headMm, x0 + q[0], y0 + q[1]);
      if (sz === null) continue;
      need = Math.max(need, sz + c.padClearance - q[2]);
    }
    if (!Number.isFinite(need)) {
      padsOnSkin = false;
      return corneaZ + c.vertexDistance - rotX(lensC, theta)[2];
    }
    // never closer than the minimum vertex distance (lens back surface ~0.9 mm behind lens centre)
    const lensBack = (z: number) => z + rotX(lensC, theta)[2] - 0.9;
    const minZ = corneaZ + c.minVertexDistance - (lensBack(0));
    return Math.max(need, minZ);
  };

  const templeYAtEar = (theta: number, z: number): number => {
    // temple centre line: from the hinge, straight back with the built-in downward angle
    const h = rotX(hingeL, theta);
    const d = rotX([0, -Math.sin(builtInPanto), -Math.cos(builtInPanto)], theta);
    const t = (earZ - (z + h[2])) / d[2];
    return y0 + h[1] + d[1] * t;
  };

  for (let iter = 0; iter < 4; iter++) {
    z0 = seatDepth(pitch);
    let lo = c.minExtraTiltDeg * deg;
    let hi = c.maxExtraTiltDeg * deg;
    const f = (th: number) => templeYAtEar(th, z0) - earY;
    if (f(lo) > 0) pitch = lo;
    else if (f(hi) < 0) pitch = hi;
    else {
      for (let i = 0; i < 30; i++) {
        const mid = (lo + hi) / 2;
        if (f(mid) < 0) lo = mid;
        else hi = mid;
      }
      pitch = (lo + hi) / 2;
    }
  }
  z0 = seatDepth(pitch);

  const splay = (hinge: V3, ear: V3, side: 1 | -1): number => {
    const h = rotX(hinge, pitch);
    const hx = x0 + h[0];
    const hz = z0 + h[2];
    const outward = side * (ear[0] - hx);
    const back = hz - ear[2];
    const a = Math.atan2(outward, back) / deg;
    return Math.min(c.maxSplayDeg, Math.max(c.minSplayDeg, a));
  };
  const splayL = splay(hingeL, earL, 1);
  const splayR = splay(hingeR, earR, -1);

  const lensBackZ = z0 + rotX(lensC, pitch)[2] - 0.9;
  // aim each temple at its ear root: rotation taking the built-in temple direction to the target,
  // expressed in the frame's local space (undo the frame pitch), limited to what a frame can take
  const aim = (hinge: V3, ear: V3): [number, number, number, number] => {
    const h = rotX(hinge, pitch);
    const world: V3 = [ear[0] - (x0 + h[0]), ear[1] - (y0 + h[1]), ear[2] - (z0 + h[2])];
    const v = rotX(world, -pitch);
    const n = Math.hypot(v[0], v[1], v[2]);
    const t: V3 = [v[0] / n, v[1] / n, v[2] / n];
    const d0: V3 = [0, -Math.sin(builtInPanto), -Math.cos(builtInPanto)];
    let ax: V3 = [d0[1] * t[2] - d0[2] * t[1], d0[2] * t[0] - d0[0] * t[2], d0[0] * t[1] - d0[1] * t[0]];
    const sinA = Math.hypot(ax[0], ax[1], ax[2]);
    const cosA = d0[0] * t[0] + d0[1] * t[1] + d0[2] * t[2];
    if (sinA < 1e-9) return [0, 0, 0, 1];
    ax = [ax[0] / sinA, ax[1] / sinA, ax[2] / sinA];
    const a = Math.min(Math.atan2(sinA, cosA), 15 * deg);
    const sh = Math.sin(a / 2);
    return [ax[0] * sh, ax[1] * sh, ax[2] * sh, Math.cos(a / 2)];
  };
  // the temple runs straight from the hinge to the ear root, then bends down behind the ear
  const bendTo = (hinge: V3, ear: V3): number => {
    const h = rotX(hinge, pitch);
    return Math.hypot(ear[0] - (x0 + h[0]), ear[1] - (y0 + h[1]), ear[2] - (z0 + h[2])) + 4;
  };
  return {
    position: [x0, y0, z0],
    pitch,
    hingeYawL: -splayL * deg,
    hingeYawR: splayR * deg,
    hingeQuatL: aim(hingeL, earL),
    hingeQuatR: aim(hingeR, earR),
    earL,
    earR,
    vertexDistanceMm: lensBackZ - corneaZ,
    totalPantoDeg: meta.pantoDeg + pitch / deg,
    splayDegL: splayL,
    splayDegR: splayR,
    padsOnSkin,
    bendL: Math.min(bendTo(hingeL, earL), meta.templeLength - 25),
    bendR: Math.min(bendTo(hingeR, earR), meta.templeLength - 25),
  };
}
