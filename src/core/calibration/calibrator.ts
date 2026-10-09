import type { FaceObservation } from '../tracking/detector';
import { LM } from '../tracking/landmarks';
import { backProjectToHeadLocal, cameraDepth, dist, medianPoints, poseFromMatrix } from './headModel';

/** Horizontal visible iris diameter, adult population mean (MediaPipe Iris; 11.7 +/- 0.5 mm). */
export const IRIS_DIAMETER_MM = 11.7;

export interface CalibrationGate {
  maxYawDeg: number;
  maxPitchDeg: number;
  maxBlink: number;
  minFaceWidthFrac: number;
  minIrisPx: number;
  /** a broad smile or open mouth widens the jaw line and skews the face-shape reading */
  maxExpression: number;
}

export const DEFAULT_GATE: CalibrationGate = {
  maxYawDeg: 12,
  maxPitchDeg: 14,
  maxBlink: 0.35,
  minFaceWidthFrac: 0.12,
  minIrisPx: 7,
  maxExpression: 0.55,
};

export type GateFailure = 'turned' | 'tilted' | 'blink' | 'far' | 'expression' | 'none';

export interface CalibrationResult {
  /** real head size / MediaPipe canonical scale */
  k: number;
  /** head-local landmark positions in millimetres at true size, 478 points */
  headMm: Float32Array;
  /** 0..1 */
  confidence: number;
  samples: number;
  /** spread of the per-frame k estimates (relative IQR) */
  spread: number;
  usedFallbackScale: boolean;
  /** median camera-to-eyes distance during calibration, mm (true scale) */
  cameraDistanceMm: number;
}

function px(obs: FaceObservation, i: number): [number, number] {
  return [obs.landmarks[i * 3] * obs.frame.width, obs.landmarks[i * 3 + 1] * obs.frame.height];
}

function pxDist(obs: FaceObservation, a: number, b: number): number {
  const p = px(obs, a);
  const q = px(obs, b);
  return Math.hypot(p[0] - q[0], p[1] - q[1]);
}

/** Iris diameter / outer-eye-corner distance, both measured in the image (perspective cancels). */
export function irisRatio(obs: FaceObservation): { ratio: number; irisPx: number } | null {
  if (obs.landmarks.length < 478 * 3) return null;
  const r = pxDist(obs, LM.rightIrisRing[0], LM.rightIrisRing[2]);
  const l = pxDist(obs, LM.leftIrisRing[0], LM.leftIrisRing[2]);
  const ref = pxDist(obs, LM.rightEyeOuter, LM.leftEyeOuter);
  const irisPx = (r + l) / 2;
  if (!(ref > 0) || !(irisPx > 0)) return null;
  return { ratio: irisPx / ref, irisPx };
}

export function gateCheck(obs: FaceObservation, gate: CalibrationGate = DEFAULT_GATE): GateFailure {
  const pose = poseFromMatrix(obs.matrix);
  if (Math.abs(pose.yaw) > gate.maxYawDeg) return 'turned';
  if (Math.abs(pose.pitch) > gate.maxPitchDeg) return 'tilted';
  const blink = Math.max(obs.blendshapes.eyeBlinkLeft ?? 0, obs.blendshapes.eyeBlinkRight ?? 0);
  if (blink > gate.maxBlink) return 'blink';
  const b = obs.blendshapes;
  const smile = Math.max(b.mouthSmileLeft ?? 0, b.mouthSmileRight ?? 0);
  if (smile > gate.maxExpression || (b.jawOpen ?? 0) > gate.maxExpression * 0.6) return 'expression';
  const faceW = pxDist(obs, LM.rightZygion, LM.leftZygion) / obs.frame.width;
  if (faceW < gate.minFaceWidthFrac) return 'far';
  const iris = irisRatio(obs);
  if (!iris || iris.irisPx < gate.minIrisPx) return 'far';
  return 'none';
}

const K_MIN = 0.82;
const K_MAX = 1.18;

function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * Collects gated frontal frames, then estimates the user's true head scale from the iris
 * and a personal head model (median of back-projected landmarks).
 */
export class Calibrator {
  private heads: Float32Array[] = [];
  private kEstimates: number[] = [];
  private distances: number[] = [];
  lastFailure: GateFailure = 'none';

  constructor(
    public readonly targetSamples = 36,
    private readonly gate: CalibrationGate = DEFAULT_GATE,
  ) {}

  get progress(): number {
    return Math.min(1, this.heads.length / this.targetSamples);
  }

  get done(): boolean {
    return this.heads.length >= this.targetSamples;
  }

  reset(): void {
    this.heads = [];
    this.kEstimates = [];
    this.distances = [];
  }

  /** @returns true if the frame was accepted */
  add(obs: FaceObservation): boolean {
    const failure = gateCheck(obs, this.gate);
    this.lastFailure = failure;
    if (failure !== 'none') return false;
    const head = backProjectToHeadLocal(obs);
    const iris = irisRatio(obs)!;
    const refLocalMm = dist(head, LM.rightEyeOuter, LM.leftEyeOuter) * 10;
    // the iris sits ~5 mm in front of the outer eye corners, so it looks slightly bigger;
    // undo that with the camera-space depths of both (MediaPipe scale, the ratio is scale-free)
    const zRef = (cameraDepth(obs, LM.rightEyeOuter) + cameraDepth(obs, LM.leftEyeOuter)) / 2;
    const zIris = zRef + (head[LM.rightIrisCenter * 3 + 2] - head[LM.rightEyeOuter * 3 + 2]);
    const ratio = iris.ratio * (zIris / zRef);
    const refRealMm = IRIS_DIAMETER_MM / ratio;
    this.kEstimates.push(refRealMm / refLocalMm);
    // canonical origin sits ~4 cm behind the corneas
    this.distances.push((-poseFromMatrix(obs.matrix).position.z - 4) * 10);
    this.heads.push(head);
    return true;
  }

  result(): CalibrationResult | null {
    if (!this.heads.length) return null;
    const head = medianPoints(this.heads);
    const ks = [...this.kEstimates].sort((a, b) => a - b);
    const kMed = quantile(ks, 0.5);
    const spread = ks.length > 3 ? (quantile(ks, 0.75) - quantile(ks, 0.25)) / kMed : 1;
    let k = kMed;
    let usedFallbackScale = false;
    if (!(k >= K_MIN && k <= K_MAX)) {
      k = 1;
      usedFallbackScale = true;
    }
    const sampleConf = Math.min(1, ks.length / this.targetSamples);
    const spreadConf = Math.max(0, 1 - spread / 0.08);
    const confidence = usedFallbackScale ? 0.2 : sampleConf * (0.4 + 0.6 * spreadConf);
    const headMm = new Float32Array(head.length);
    for (let i = 0; i < head.length; i++) headMm[i] = head[i] * 10 * k;
    const ds = [...this.distances].sort((a, b) => a - b);
    const cameraDistanceMm = quantile(ds, 0.5) * k;
    return { k, headMm, confidence, samples: ks.length, spread, usedFallbackScale, cameraDistanceMm };
  }
}
