import { describe, expect, it } from 'vitest';
import { Calibrator } from '../src/core/calibration/calibrator';
import { fitGlasses } from '../src/core/fitting/fit';
import { LM } from '../src/core/tracking/landmarks';
import { readFitMeta } from './glb';
import { syntheticObservation } from './synthetic';

function head(k = 1, shape: [number, number, number] = [1, 1, 1]) {
  const c = new Calibrator(12);
  for (let i = 0; i < 14; i++) c.add(syntheticObservation({ k, shape, seed: i + 3, noisePx: 0.3 }, i * 33));
  return c.result()!.headMm;
}

const SHAPES = ['rectangle', 'square', 'round', 'oval', 'cat_eye', 'aviator', 'browline', 'wayfarer'];

describe('fitGlasses', () => {
  const h = head();
  for (const shape of SHAPES) {
    it(`seats ${shape} plausibly on an average head`, () => {
      const meta = readFitMeta(`public/models/${shape}.glb`);
      const f = fitGlasses(h, meta);
      expect(f.padsOnSkin).toBe(true);
      expect(f.vertexDistanceMm).toBeGreaterThanOrEqual(8.9);
      expect(f.vertexDistanceMm).toBeLessThan(22);
      expect(f.totalPantoDeg).toBeGreaterThanOrEqual(3);
      expect(f.totalPantoDeg).toBeLessThanOrEqual(14);
      // lens centre below the pupils, but not by more than a third of the lens
      const pupilY = (h[LM.rightIrisCenter * 3 + 1] + h[LM.leftIrisCenter * 3 + 1]) / 2;
      expect(f.position[1]).toBeLessThan(pupilY);
      expect(pupilY - f.position[1]).toBeLessThan(meta.lensHeight / 3);
      expect(Math.abs(f.position[0])).toBeLessThan(1);
    });
  }

  it('splays temples more on a wider head', () => {
    const meta = readFitMeta('public/models/round.glb');
    const narrow = fitGlasses(head(1, [0.93, 1, 1]), meta);
    const wide = fitGlasses(head(1, [1.08, 1, 1]), meta);
    expect(wide.splayDegL).toBeGreaterThan(narrow.splayDegL);
    expect(wide.hingeYawL).toBeLessThan(0);
    expect(wide.hingeYawR).toBeGreaterThan(0);
  });

  it('aims each temple at its ear root', () => {
    const meta = readFitMeta('public/models/rectangle.glb');
    const h = head();
    const f = fitGlasses(h, meta);
    // rotate the built-in temple direction by the hinge quaternion; it must point at the ear
    const [x, y, z, w] = f.hingeQuatL;
    const p = (meta.pantoDeg * Math.PI) / 180;
    const d = [0, -Math.sin(p), -Math.cos(p)];
    const rot = (v: number[]) => {
      const ix = w * v[0] + y * v[2] - z * v[1], iy = w * v[1] + z * v[0] - x * v[2], iz = w * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2];
      return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x];
    };
    const t = rot(d);
    const c = Math.cos(f.pitch), s = Math.sin(f.pitch);
    const hg = meta.hingeL.map((v) => v * 1000);
    const hw = [f.position[0] + hg[0], f.position[1] + hg[1] * c - hg[2] * s, f.position[2] + hg[1] * s + hg[2] * c];
    const tw = [t[0], t[1] * c - t[2] * s, t[1] * s + t[2] * c];
    const toEar = f.earL.map((v, i) => v - hw[i]);
    const n = Math.hypot(...toEar);
    const cos = (tw[0] * toEar[0] + tw[1] * toEar[1] + tw[2] * toEar[2]) / n;
    expect(Math.acos(Math.min(1, cos)) * 180 / Math.PI).toBeLessThan(1);
  });
});
