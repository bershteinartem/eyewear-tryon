import { Color, Vector3 } from 'three';
import { CANONICAL_TRIANGLES, CANONICAL_VERTEX_COUNT } from '../data/canonicalFace';
import type { FaceObservation } from '../tracking/detector';
import { LM } from '../tracking/landmarks';

export interface LightingEstimate {
  /** towards the key light: head-local from estimateLighting, camera space once the engine holds it */
  direction: Vector3;
  keyIntensity: number;
  /** soft light (overcast, studio) gives faint shadows */
  shadowOpacity: number;
  ambientIntensity: number;
  color: Color;
  exposure: number;
  meanLuminance: number;
}

const SAMPLE_W = 96;
let canvas: HTMLCanvasElement | OffscreenCanvas | null = null;
let ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;

interface SkinSamples {
  idx: number[];
  normals: Vector3[];
  key: ArrayLike<number>;
}
let cached: SkinSamples | null = null;

function skinSamples(headMm: ArrayLike<number>): SkinSamples {
  if (cached && cached.key === headMm) return cached;
  const n = CANONICAL_VERTEX_COUNT;
  const normals = Array.from({ length: n }, () => new Vector3());
  const P = (i: number) => new Vector3(headMm[i * 3], headMm[i * 3 + 1], headMm[i * 3 + 2]);
  const T = CANONICAL_TRIANGLES;
  for (let t = 0; t < T.length; t += 3) {
    const a = P(T[t]);
    const b = P(T[t + 1]);
    const c = P(T[t + 2]);
    const fn = b.clone().sub(a).cross(c.clone().sub(a));
    normals[T[t]].add(fn);
    normals[T[t + 1]].add(fn);
    normals[T[t + 2]].add(fn);
  }
  normals.forEach((v) => v.normalize());
  const eyeR = P(LM.rightIrisCenter);
  const eyeL = P(LM.leftIrisCenter);
  const chin = P(LM.chin);
  const top = P(LM.foreheadMid);
  const nose = P(LM.subnasale);
  const idx: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = P(i);
    if (p.y < chin.y + 18 || p.y > top.y - 4) continue;
    if (p.distanceTo(eyeR) < 19 || p.distanceTo(eyeL) < 19) continue;
    if (p.y < nose.y - 2 && p.y > chin.y + 10 && Math.abs(p.x) < 27) continue; // lips / mouth
    if (normals[i].z < 0.15) continue; // grazing, mostly shadowed by geometry
    idx.push(i);
  }
  const step = Math.max(1, Math.floor(idx.length / 70));
  const picked = idx.filter((_, j) => j % step === 0);
  cached = { idx: picked, normals: picked.map((i) => normals[i]), key: headMm };
  return cached;
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Solves a 4x4 linear system (normal equations), returns null when singular. */
function solve4(A: number[][], b: number[]): number[] | null {
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < 4; c++) {
    let piv = c;
    for (let r = c + 1; r < 4; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-9) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < 4; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k < 5; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[4] / M[i][i]);
}

/**
 * Lighting from the user's own skin: fits first-order spherical harmonics I(n) = a + b·n to
 * skin brightness sampled at ~70 face points with known head-local normals. Because it uses
 * the observed pixels, the result already includes the camera's exposure and white balance.
 */
export function estimateLighting(
  source: CanvasImageSource & { videoWidth?: number; videoHeight?: number },
  obs: FaceObservation,
  headMm: ArrayLike<number>,
): LightingEstimate | null {
  const w = SAMPLE_W;
  const h = Math.round((w * obs.frame.height) / obs.frame.width);
  if (!canvas) {
    canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
    ctx = canvas.getContext('2d', { willReadFrequently: true }) as typeof ctx;
  }
  if (!ctx || !canvas) return null;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  ctx.drawImage(source, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const { idx, normals } = skinSamples(headMm);
  const AtA = [0, 1, 2, 3].map(() => [0, 0, 0, 0]);
  const Atb = [0, 0, 0, 0];
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let lSum = 0;
  let count = 0;
  for (let j = 0; j < idx.length; j++) {
    const i = idx[j];
    const x = Math.min(w - 1, Math.max(0, Math.round(obs.landmarks[i * 3] * w)));
    const y = Math.min(h - 1, Math.max(0, Math.round(obs.landmarks[i * 3 + 1] * h)));
    const o = (y * w + x) * 4;
    const r = srgbToLinear(data[o] / 255);
    const g = srgbToLinear(data[o + 1] / 255);
    const b = srgbToLinear(data[o + 2] / 255);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const n = normals[j];
    const row = [1, n.x, n.y, n.z];
    for (let a = 0; a < 4; a++) {
      Atb[a] += row[a] * lum;
      for (let c = 0; c < 4; c++) AtA[a][c] += row[a] * row[c];
    }
    rSum += r;
    gSum += g;
    bSum += b;
    lSum += lum;
    count++;
  }
  if (count < 12) return null;
  for (let a = 0; a < 4; a++) AtA[a][a] += 1e-3; // ridge
  const sol = solve4(AtA, Atb);
  if (!sol) return null;
  const [a0, bx, by, bz] = sol;
  const dir = new Vector3(bx, by, bz);
  const strength = dir.length();
  if (strength < 1e-5) dir.set(0, 0.5, 1);
  dir.normalize();
  const mean = lSum / count;
  const directional = Math.min(1, strength / Math.max(a0 + strength, 1e-4));
  const skinR = rSum / count;
  const skinG = gSum / count;
  const skinB = bSum / count;
  // typical skin is warmer than the light; normalise that out and keep half of the rest
  const wb = new Color(skinR / 1.35 / skinG, 1, skinB / 0.78 / skinG);
  const maxC = Math.max(wb.r, wb.g, wb.b);
  wb.multiplyScalar(1 / maxC);
  const color = new Color(1, 1, 1).lerp(wb, 0.5);
  const exposure = Math.min(1.35, Math.max(0.45, Math.sqrt(mean / 0.18)));
  return {
    direction: dir,
    keyIntensity: 0.6 + 2.2 * directional,
    shadowOpacity: Math.min(0.12, 0.04 + 0.08 * directional),
    ambientIntensity: 0.25 + 0.35 * (1 - directional),
    color,
    exposure,
    meanLuminance: mean,
  };
}

const NOISE_PATCH = 24;
let noiseCanvas: HTMLCanvasElement | OffscreenCanvas | null = null;
let noiseCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
// mid-cheek, below the eyes: flat, evenly lit skin on both sides
const CHEEKS = [50, 280];

/**
 * Camera noise (sensor + compression) as a std-dev in sRGB units, measured at full resolution on
 * the cheeks. A 4-neighbour high-pass residual with a MAD estimate ignores smooth shading; the
 * smaller cheek wins because skin texture can only add variance, never remove it.
 */
export function estimateNoise(source: CanvasImageSource, obs: FaceObservation): number | null {
  const n = NOISE_PATCH;
  if (!noiseCanvas) {
    noiseCanvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(n, n) : Object.assign(document.createElement('canvas'), { width: n, height: n });
    noiseCtx = noiseCanvas.getContext('2d', { willReadFrequently: true }) as typeof noiseCtx;
  }
  if (!noiseCtx) return null;
  const { width: W, height: H } = obs.frame;
  let best = Infinity;
  for (const i of CHEEKS) {
    const cx = obs.landmarks[i * 3] * W;
    const cy = obs.landmarks[i * 3 + 1] * H;
    const sx = Math.round(cx - n / 2);
    const sy = Math.round(cy - n / 2);
    if (sx < 0 || sy < 0 || sx + n > W || sy + n > H) continue;
    noiseCtx.drawImage(source, sx, sy, n, n, 0, 0, n, n);
    const d = noiseCtx.getImageData(0, 0, n, n).data;
    const lum = new Float32Array(n * n);
    for (let k = 0; k < n * n; k++) lum[k] = (0.2126 * d[k * 4] + 0.7152 * d[k * 4 + 1] + 0.0722 * d[k * 4 + 2]) / 255;
    const res: number[] = [];
    for (let y = 1; y < n - 1; y++) {
      for (let x = 1; x < n - 1; x++) {
        const k = y * n + x;
        res.push(lum[k] - 0.25 * (lum[k - 1] + lum[k + 1] + lum[k - n] + lum[k + n]));
      }
    }
    res.sort((a, b) => a - b);
    const med = res[res.length >> 1];
    const dev = res.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
    // MAD -> sigma, then undo the high-pass gain sqrt(1 + 4/16)
    const sigma = (1.4826 * dev[dev.length >> 1]) / 1.118;
    best = Math.min(best, sigma);
  }
  return Number.isFinite(best) ? best : null;
}
