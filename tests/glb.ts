import { readFileSync } from 'node:fs';
import type { FrameFitMeta } from '../src/core/fitting/fit';

export function readFitMeta(file: string): FrameFitMeta {
  const b = readFileSync(file);
  const len = b.readUInt32LE(12);
  const json = JSON.parse(b.subarray(20, 20 + len).toString());
  const root = json.nodes.find((n: { name: string }) => n.name === 'eyewear');
  return JSON.parse(root.extras.fit_json);
}
