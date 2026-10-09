import { describe, expect, it } from 'vitest';
import { Calibrator, gateCheck } from '../src/core/calibration/calibrator';
import { dist } from '../src/core/calibration/headModel';
import { LM } from '../src/core/tracking/landmarks';
import { syntheticObservation } from './synthetic';

describe('Calibrator', () => {
  for (const k of [0.9, 1.0, 1.1]) {
    it(`recovers true head scale k=${k} within 2% from noisy frontal frames`, () => {
      const c = new Calibrator(30);
      for (let i = 0; i < 40; i++) {
        c.add(syntheticObservation({ k, yawDeg: (i % 7) - 3, pitchDeg: (i % 5) - 2, distanceCm: 45, noisePx: 0.4, seed: i + 1 }, i * 33));
      }
      const r = c.result()!;
      expect(r.samples).toBeGreaterThanOrEqual(30);
      expect(Math.abs(r.k - k) / k).toBeLessThan(0.02);
      // eye-corner distance of the canonical model is 88.9 mm -> true size scales with k
      expect(dist(r.headMm, LM.rightEyeOuter, LM.leftEyeOuter)).toBeCloseTo(88.9 * k, 0);
      expect(r.confidence).toBeGreaterThan(0.6);
    });
  }

  it('rejects turned heads and far faces', () => {
    expect(gateCheck(syntheticObservation({ k: 1, yawDeg: 30 }))).toBe('turned');
    expect(gateCheck(syntheticObservation({ k: 1, distanceCm: 200 }))).toBe('far');
    expect(gateCheck(syntheticObservation({ k: 1 }))).toBe('none');
  });

  it('keeps personal proportions (wide face stays wide)', () => {
    const c = new Calibrator(10);
    for (let i = 0; i < 12; i++) c.add(syntheticObservation({ k: 1, shape: [1.08, 1, 1], seed: i }, i * 33));
    const r = c.result()!;
    const ratio = dist(r.headMm, LM.rightZygion, LM.leftZygion) / dist(r.headMm, LM.foreheadMid, LM.chin);
    expect(ratio).toBeGreaterThan(1.05 * (153.28 / 177.2));
  });
});
