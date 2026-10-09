import { describe, expect, it } from 'vitest';
import { behindEarFade } from '../src/core/render/templeBend';

describe('temple behind the ear', () => {
  const bend = 0.098; // hinge-to-ear distance + 4 mm, metres

  it('keeps the temple up to the ear root fully visible', () => {
    for (const s of [0, 0.03, 0.09, bend, bend + 0.0019]) expect(behindEarFade(s, bend)).toBe(0);
  });

  it('hides the earpiece a few millimetres past the bend', () => {
    expect(behindEarFade(bend + 0.006, bend)).toBe(1);
    expect(behindEarFade(bend + 0.03, bend)).toBe(1);
    const mid = behindEarFade(bend + 0.004, bend);
    expect(mid).toBeGreaterThan(0.3);
    expect(mid).toBeLessThan(0.7);
  });
});
