import { CANONICAL_TRIANGLES } from '../data/canonicalFace';

/**
 * Front-most face surface depth at (x, y) in head-local space, by casting a ray along -Z
 * against the personal face mesh. Returns null when (x, y) is outside the mesh.
 */
export function surfaceZ(points: ArrayLike<number>, x: number, y: number): number | null {
  let best: number | null = null;
  const T = CANONICAL_TRIANGLES;
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t] * 3;
    const b = T[t + 1] * 3;
    const c = T[t + 2] * 3;
    const ax = points[a], ay = points[a + 1];
    const bx = points[b], by = points[b + 1];
    const cx = points[c], cy = points[c + 1];
    const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(det) < 1e-9) continue;
    const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / det;
    const l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / det;
    const l3 = 1 - l1 - l2;
    if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
    const z = l1 * points[a + 2] + l2 * points[b + 2] + l3 * points[c + 2];
    if (best === null || z > best) best = z;
  }
  return best;
}
