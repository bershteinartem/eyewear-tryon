import type { ShapeFeatures } from './measure';

export type FaceShape = 'oval' | 'round' | 'square' | 'oblong' | 'heart' | 'diamond' | 'triangle';

export const FACE_SHAPES: FaceShape[] = ['oval', 'round', 'square', 'oblong', 'heart', 'diamond', 'triangle'];

/**
 * Feature baseline = MediaPipe's canonical face (an average adult face, reads as oval).
 * Prototypes are offsets from it. These are a starting point: the plan is to refit them on
 * volunteers labelled by opticians. Face-shape labels are subjective even among experts
 * (moderate agreement in published rater studies), so the output is a soft distribution.
 */
const BASE: ShapeFeatures = { elongation: 1.153, forehead: 0.819, jaw: 0.775, chinTaper: 0.611, jawAngle: 132.2 };

type Proto = Partial<Record<keyof ShapeFeatures, number>>;

const PROTOTYPES: Record<FaceShape, Proto> = {
  oval: { elongation: +0.03 },
  round: { elongation: -0.1, jaw: +0.035, chinTaper: -0.06, jawAngle: +7 },
  square: { elongation: -0.07, jaw: +0.075, forehead: +0.03, chinTaper: -0.08, jawAngle: -9 },
  oblong: { elongation: +0.14, jaw: +0.03, forehead: +0.02 },
  heart: { forehead: +0.045, jaw: -0.06, chinTaper: +0.07 },
  diamond: { forehead: -0.06, jaw: -0.06, elongation: +0.03, chinTaper: +0.04 },
  triangle: { forehead: -0.07, jaw: +0.06, chinTaper: -0.04 },
};

const SIGMA: ShapeFeatures = { elongation: 0.055, forehead: 0.03, jaw: 0.035, chinTaper: 0.06, jawAngle: 7 };
const WEIGHT: ShapeFeatures = { elongation: 1.0, forehead: 0.8, jaw: 0.9, chinTaper: 0.5, jawAngle: 0.4 };

export interface ShapeResult {
  primary: FaceShape;
  secondary: FaceShape;
  probabilities: Record<FaceShape, number>;
  /** 0..1, low when the top two are close */
  confidence: number;
  /** true when the face sits between two shapes and the UI should say so */
  between: boolean;
}

export function classifyShape(f: ShapeFeatures, temperature = 1): ShapeResult {
  const keys = Object.keys(BASE) as (keyof ShapeFeatures)[];
  const logits = FACE_SHAPES.map((s) => {
    let ll = 0;
    for (const k of keys) {
      const mu = BASE[k] + (PROTOTYPES[s][k] ?? 0);
      const z = (f[k] - mu) / SIGMA[k];
      ll += -0.5 * WEIGHT[k] * z * z;
    }
    return ll / temperature;
  });
  const max = Math.max(...logits);
  const exps = logits.map((l) => Math.exp(l - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  const probs = exps.map((e) => e / sum);
  const order = probs.map((p, i) => [p, i] as const).sort((a, b) => b[0] - a[0]);
  const probabilities = Object.fromEntries(FACE_SHAPES.map((s, i) => [s, probs[i]])) as Record<FaceShape, number>;
  const p1 = order[0][0];
  const p2 = order[1][0];
  return {
    primary: FACE_SHAPES[order[0][1]],
    secondary: FACE_SHAPES[order[1][1]],
    probabilities,
    confidence: Math.min(1, (p1 - p2) / 0.5 + p1 * 0.3),
    between: p1 - p2 < 0.15,
  };
}
