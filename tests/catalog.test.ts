import { describe, expect, it, vi } from 'vitest';
import { DEMO_CATALOG, parseCatalog, parseSizeString } from '../src/widget/catalog';

describe('catalog', () => {
  it('demo catalogue has all eight shapes', () => {
    expect(new Set(DEMO_CATALOG.map((p) => p.shape)).size).toBe(8);
  });
  it('parses size strings in common formats', () => {
    expect(parseSizeString('52-18-140')).toEqual({ lensWidth: 52, bridge: 18, templeLength: 140 });
    expect(parseSizeString('53□17 145')).toEqual({ lensWidth: 53, bridge: 17, templeLength: 145 });
    expect(parseSizeString('50/21')).toEqual({ lensWidth: 50, bridge: 21, templeLength: undefined });
  });
  it('skips invalid products and keeps valid ones', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = parseCatalog({
      products: [
        { id: 1, name: 'A', shape: 'round', size: '49-21-145', variants: [{ id: 'g', name: 'Gold', front: 'metal_gold' }] },
        { id: 2, name: 'B', shape: 'hexagon', variants: [{ id: 'x', name: 'X', front: 'acetate_black' }] },
        { id: 3, name: 'C', shape: 'oval', variants: [{ id: 'x', name: 'X', front: 'plastic' }] },
      ],
    });
    expect(out.map((p) => p.id)).toEqual(['1']);
    expect(out[0].size?.lensWidth).toBe(49);
    expect(out[0].approximateModel).toBe(true);
    expect(warn).toHaveBeenCalledTimes(2);
  });
  it('keeps the difficulty flag of hard frames and drops unknown values', () => {
    const v = [{ id: 'c', name: 'Crystal', front: 'acetate_crystal' }];
    const out = parseCatalog([
      { id: 't', name: 'T', shape: 'round', difficulty: 'transparent', variants: v },
      { id: 'r', name: 'R', shape: 'oval', difficulty: 'rimless', variants: v },
      { id: 'x', name: 'X', shape: 'oval', difficulty: 'weird', variants: v },
    ]);
    expect(out.map((p) => p.difficulty)).toEqual(['transparent', 'rimless', undefined]);
  });
});
