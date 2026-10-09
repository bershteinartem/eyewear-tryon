import { LM } from '../tracking/landmarks';

/** Face measurements in millimetres from the calibrated personal head model. */
export interface FaceMeasurements {
  /** bizygomatic: widest cheekbone breadth (234-454) */
  cheekWidth: number;
  /** across the upper forehead / temples (54-284) */
  foreheadWidth: number;
  /** across the jaw near the gonial angles (172-397) */
  jawWidth: number;
  /** across the chin (176-400) */
  chinWidth: number;
  /** mid-forehead (10) to chin (152) */
  faceLength: number;
  /** nasion to menton, morphological face height (Farkas n-gn) */
  morphHeight: number;
  /** head breadth at temple level (127-356): drives frame size */
  templeWidth: number;
  /** jaw angle at the gonion in the frontal plane, degrees (smaller = squarer jaw) */
  jawAngle: number;
  /** near pupillary distance between iris centres */
  pdNear: number;
}

function pt(h: ArrayLike<number>, i: number): [number, number, number] {
  return [h[i * 3], h[i * 3 + 1], h[i * 3 + 2]];
}

function xDist(h: ArrayLike<number>, a: number, b: number): number {
  return Math.abs(h[a * 3] - h[b * 3]);
}

function dist3(h: ArrayLike<number>, a: number, b: number): number {
  const p = pt(h, a);
  const q = pt(h, b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

function angle2d(h: ArrayLike<number>, o: number, a: number, b: number): number {
  const O = pt(h, o);
  const A = pt(h, a);
  const B = pt(h, b);
  const u = [A[0] - O[0], A[1] - O[1]];
  const w = [B[0] - O[0], B[1] - O[1]];
  const c = (u[0] * w[0] + u[1] * w[1]) / (Math.hypot(u[0], u[1]) * Math.hypot(w[0], w[1]));
  return (Math.acos(Math.min(1, Math.max(-1, c))) * 180) / Math.PI;
}

export function measureFace(headMm: ArrayLike<number>): FaceMeasurements {
  const h = headMm;
  return {
    cheekWidth: xDist(h, LM.rightZygion, LM.leftZygion),
    foreheadWidth: xDist(h, LM.rightForehead, LM.leftForehead),
    jawWidth: xDist(h, LM.rightGonion, LM.leftGonion),
    chinWidth: xDist(h, LM.rightChinSide, LM.leftChinSide),
    faceLength: dist3(h, LM.foreheadMid, LM.chin),
    morphHeight: (dist3(h, LM.glabella, LM.chin) + dist3(h, LM.sellion, LM.chin)) / 2,
    templeWidth: xDist(h, LM.rightTemple, LM.leftTemple),
    jawAngle: (angle2d(h, LM.rightGonion, LM.rightZygion, LM.chin) + angle2d(h, LM.leftGonion, LM.leftZygion, LM.chin)) / 2,
    pdNear: dist3(h, LM.rightIrisCenter, LM.leftIrisCenter),
  };
}

/** Scale-free features used by the classifier. */
export interface ShapeFeatures {
  elongation: number; // faceLength / cheekWidth
  forehead: number; // foreheadWidth / cheekWidth
  jaw: number; // jawWidth / cheekWidth
  chinTaper: number; // (jaw - chin) / jaw
  jawAngle: number;
}

export function shapeFeatures(m: FaceMeasurements): ShapeFeatures {
  return {
    elongation: m.faceLength / m.cheekWidth,
    forehead: m.foreheadWidth / m.cheekWidth,
    jaw: m.jawWidth / m.cheekWidth,
    chinTaper: (m.jawWidth - m.chinWidth) / m.jawWidth,
    jawAngle: m.jawAngle,
  };
}
