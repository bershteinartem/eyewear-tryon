import { describe, expect, it } from 'vitest';
import { OneEuroFilter, OneEuroRotation } from '../src/core/tracking/oneEuro';

function run(rateHz: number) {
  const f = new OneEuroFilter({ minCutoff: 1, beta: 0.01 }, 1);
  let out = 0;
  for (let t = 0; t <= 1000; t += 1000 / rateHz) out = f.filter([t < 200 ? 0 : 10], t)[0];
  return out;
}

describe('OneEuroFilter', () => {
  it('converges to a step regardless of frame rate', () => {
    const a = run(30);
    const b = run(60);
    expect(Math.abs(a - b)).toBeLessThan(0.15);
    expect(a).toBeGreaterThan(9.5);
  });

  it('suppresses jitter at rest', () => {
    const f = new OneEuroFilter({ minCutoff: 1, beta: 0.01 }, 1);
    let maxDev = 0;
    for (let i = 0; i < 300; i++) {
      const noisy = (i % 2 ? 1 : -1) * 0.5;
      const v = f.filter([noisy], i * 33)[0];
      if (i > 30) maxDev = Math.max(maxDev, Math.abs(v));
    }
    expect(maxDev).toBeLessThan(0.15);
  });

  it('quaternion filter stays normalized and follows rotation', () => {
    const f = new OneEuroRotation({ minCutoff: 1.5, beta: 0.3 });
    let q: [number, number, number, number] = [0, 0, 0, 1];
    for (let i = 0; i <= 90; i++) {
      const a = ((i * Math.PI) / 180) * 0.5; // up to 45 deg yaw
      q = f.filter([0, Math.sin(a / 2), 0, Math.cos(a / 2)], i * 33);
    }
    for (let i = 0; i < 60; i++) q = f.filter([0, Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)], 3000 + i * 33);
    expect(Math.hypot(...q)).toBeCloseTo(1, 6);
    expect(2 * Math.asin(q[1]) * (180 / Math.PI)).toBeCloseTo(45, 0);
  });

  const yawQ = (deg: number): [number, number, number, number] => {
    const a = (deg * Math.PI) / 180;
    return [0, Math.sin(a / 2), 0, Math.cos(a / 2)];
  };
  const yawOf = (q: number[]) => 2 * Math.atan2(q[1], q[3]) * (180 / Math.PI);
  const DEFAULT = { minCutoff: 0.8, beta: 12 };

  /** 2 rad/s head shake between +-80 deg, sampled at rateHz; returns filtered yaw per sample */
  function shake(rateHz: number) {
    const f = new OneEuroRotation(DEFAULT);
    const out: { t: number; yaw: number; truth: number }[] = [];
    for (let t = 0; t <= 4000; t += 1000 / rateHz) {
      const truth = 80 * Math.sin((2 * t) / 1000 / (80 * Math.PI / 180));
      out.push({ t, yaw: yawOf(f.filter(yawQ(truth), t)), truth });
    }
    return out;
  }

  it('rotation filter has no spikes or resets on a fast +-80 deg shake', () => {
    for (const hz of [15, 30, 60]) {
      const s = shake(hz);
      for (let i = 1; i < s.length; i++) {
        const dt = (s[i].t - s[i - 1].t) / 1000;
        // 2 rad/s ~ 115 deg/s; allow overshoot margin but no jumps
        expect(Math.abs(s[i].yaw - s[i - 1].yaw) / dt).toBeLessThan(150);
      }
      const lag = Math.max(...s.slice(s.length / 4).map((x) => Math.abs(x.yaw - x.truth)));
      expect(lag).toBeLessThan(2);
    }
  });

  it('rotation filter behaves the same at 15, 30 and 60 Hz', () => {
    const at = (hz: number, t: number) => {
      const s = shake(hz);
      return s.reduce((best, x) => (Math.abs(x.t - t) < Math.abs(best.t - t) ? x : best)).yaw;
    };
    for (const t of [1000, 2000, 3000]) {
      expect(Math.abs(at(15, t) - at(60, t))).toBeLessThan(6);
      expect(Math.abs(at(30, t) - at(60, t))).toBeLessThan(3);
    }
  });

  it('rotation filter ignores the quaternion sign flip (q and -q are the same pose)', () => {
    const f = new OneEuroRotation(DEFAULT);
    let q = f.filter(yawQ(30), 0);
    for (let i = 1; i < 40; i++) {
      const raw = yawQ(30);
      q = f.filter(i % 2 ? (raw.map((v) => -v) as typeof raw) : raw, i * 33);
      expect(Math.abs(Math.abs(yawOf(q.map((v) => v * Math.sign(q[3] || 1))) ) - 30)).toBeLessThan(0.01);
    }
  });

  it('rotation filter is quiet at rest under detector noise', () => {
    const f = new OneEuroRotation(DEFAULT);
    let maxDev = 0;
    for (let i = 0; i < 300; i++) {
      // +-0.4 deg alternating noise, typical MediaPipe tremble
      const q = f.filter(yawQ(10 + (i % 2 ? 0.4 : -0.4)), i * 33);
      if (i > 30) maxDev = Math.max(maxDev, Math.abs(yawOf(q) - 10));
    }
    expect(maxDev).toBeLessThan(0.15);
  });
});
