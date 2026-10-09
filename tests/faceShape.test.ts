import { describe, expect, it } from 'vitest';
import { Calibrator } from '../src/core/calibration/calibrator';
import { analyzeFace, rankFrames, type FrameCandidate } from '../src/core/faceShape';
import { syntheticObservation } from './synthetic';

function analyze(shape: [number, number, number], k = 1) {
  const c = new Calibrator(10);
  for (let i = 0; i < 12; i++) c.add(syntheticObservation({ k, shape, seed: i + 9, noisePx: 0.3, distanceCm: 40 }, i * 33));
  const r = c.result()!;
  return analyzeFace(r.headMm, r.cameraDistanceMm);
}

describe('face shape', () => {
  it('average (canonical) face reads as oval', () => {
    expect(analyze([1, 1, 1]).shape.primary).toBe('oval');
  });
  it('long narrow face reads as oblong', () => {
    expect(analyze([0.93, 1.12, 1]).shape.primary).toBe('oblong');
  });
  it('short wide face reads as round or square', () => {
    expect(['round', 'square']).toContain(analyze([1.06, 0.9, 1]).shape.primary);
  });
  it('probabilities sum to 1', () => {
    const p = analyze([1, 1, 1]).shape.probabilities;
    expect(Object.values(p).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
  });
  it('size follows true head size', () => {
    const small = analyze([1, 1, 1], 0.92).size;
    const large = analyze([1, 1, 1], 1.08).size;
    expect(large.frameWidth - small.frameWidth).toBeGreaterThan(18);
    expect(small.bucket).toBe('S');
    expect(large.bucket).toBe('L');
    expect(analyze([1, 1, 1]).size.pdFar).toBeGreaterThan(58);
    expect(analyze([1, 1, 1]).size.pdFar).toBeLessThan(70);
  });
  it('ranks a size-matched frame above an oversized one of the same shape', () => {
    const a = analyze([1, 1, 1]);
    const frames: FrameCandidate[] = [
      { id: 'big', shape: 'rectangle', totalWidth: a.size.frameWidth + 14 },
      { id: 'fit', shape: 'rectangle', totalWidth: a.size.frameWidth },
    ];
    expect(rankFrames(a.shape, a.size, frames)[0].frame.id).toBe('fit');
  });
});
