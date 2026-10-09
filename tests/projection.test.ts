import { describe, expect, it } from 'vitest';
import { computeCover, frameToView, project, unproject } from '../src/core/tracking/projection';

describe('projection', () => {
  it('project/unproject round-trips', () => {
    const frame = { width: 1280, height: 720 };
    const p: [number, number, number] = [3.2, -1.5, -48];
    const [u, v] = project(p, frame);
    const q = unproject(u, v, p[2], frame);
    q.forEach((c, i) => expect(c).toBeCloseTo(p[i], 6));
  });

  it('centre of view projects to the image centre', () => {
    expect(project([0, 0, -10], { width: 640, height: 480 })).toEqual([0.5, 0.5]);
  });

  it('cover fills a portrait phone with a landscape stream', () => {
    const c = computeCover({ width: 1280, height: 720 }, { width: 390, height: 844 });
    expect(c.height).toBeCloseTo(844);
    expect(c.width).toBeCloseTo(1500.4, 1);
    expect(c.x).toBeCloseTo(-555.2, 1);
    expect(c.y).toBeCloseTo(0);
  });

  it('frameToView mirrors for selfie view', () => {
    const view = { width: 400, height: 400 };
    const c = computeCover({ width: 400, height: 400 }, view);
    expect(frameToView(0.25, 0.5, c, view, true)).toEqual([300, 200]);
    expect(frameToView(0.25, 0.5, c, view, false)).toEqual([100, 200]);
  });
});
