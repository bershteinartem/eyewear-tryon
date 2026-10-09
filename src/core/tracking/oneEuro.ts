/**
 * One Euro filter (Casiez et al., CHI 2012). Driven by timestamps, so the result
 * does not depend on frame rate: steady when the head is still, low lag when it moves.
 */
function alpha(cutoffHz: number, dtSec: number): number {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / dtSec);
}

export interface OneEuroParams {
  minCutoff: number; // Hz, lower = smoother at rest
  beta: number; // speed coefficient, higher = less lag when moving
  dCutoff?: number; // Hz, cutoff for the derivative
}

export class OneEuroFilter {
  private x: Float64Array | null = null;
  private dx: Float64Array | null = null;
  private tPrev = 0;

  constructor(
    public params: OneEuroParams,
    private readonly dims: number,
  ) {}

  reset(): void {
    this.x = null;
    this.dx = null;
  }

  /** @param tMs timestamp in milliseconds */
  filter(value: ArrayLike<number>, tMs: number): Float64Array {
    if (!this.x || !this.dx) {
      this.x = Float64Array.from(value);
      this.dx = new Float64Array(this.dims);
      this.tPrev = tMs;
      return Float64Array.from(this.x);
    }
    const dt = Math.max((tMs - this.tPrev) / 1000, 1e-4);
    this.tPrev = tMs;
    const { minCutoff, beta, dCutoff = 1 } = this.params;
    const ad = alpha(dCutoff, dt);
    let speed = 0;
    for (let i = 0; i < this.dims; i++) {
      const d = (value[i] - this.x[i]) / dt;
      this.dx[i] = this.dx[i] + ad * (d - this.dx[i]);
      speed += this.dx[i] * this.dx[i];
    }
    speed = Math.sqrt(speed);
    const a = alpha(minCutoff + beta * speed, dt);
    for (let i = 0; i < this.dims; i++) this.x[i] = this.x[i] + a * (value[i] - this.x[i]);
    return Float64Array.from(this.x);
  }
}

type Quat = [number, number, number, number]; // x, y, z, w

function qMul(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

function qConj(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]];
}

function qLog(q: Quat): [number, number, number] {
  const w = Math.min(1, Math.max(-1, q[3]));
  const s = Math.sqrt(Math.max(0, 1 - w * w));
  const angle = 2 * Math.acos(w);
  if (s < 1e-8) return [0, 0, 0];
  return [(q[0] / s) * angle, (q[1] / s) * angle, (q[2] / s) * angle];
}

function qExp(v: ArrayLike<number>): Quat {
  const angle = Math.hypot(v[0], v[1], v[2]);
  if (angle < 1e-10) return [0, 0, 0, 1];
  const s = Math.sin(angle / 2) / angle;
  return [v[0] * s, v[1] * s, v[2] * s, Math.cos(angle / 2)];
}

/**
 * One Euro filter on rotations (SO(3)). The innovation is the rotation vector from the filtered
 * orientation to the new measurement; its rate is the angular speed that drives the adaptive cutoff.
 * No reference orientation and no resets, so speed estimation carries through large turns.
 */
export class OneEuroRotation {
  private q: Quat | null = null;
  private w = 0; // filtered angular speed, rad/s
  private tPrev = 0;

  constructor(public params: OneEuroParams) {}

  reset(): void {
    this.q = null;
    this.w = 0;
  }

  /** current angular speed estimate (rad/s) */
  get speed(): number {
    return this.w;
  }

  filter(q: Quat, tMs: number): Quat {
    if (!this.q) {
      this.q = [...q] as Quat;
      this.tPrev = tMs;
      return [...this.q] as Quat;
    }
    const dt = Math.max((tMs - this.tPrev) / 1000, 1e-4);
    this.tPrev = tMs;
    // keep the measurement in the same hemisphere as the estimate
    if (q[0] * this.q[0] + q[1] * this.q[1] + q[2] * this.q[2] + q[3] * this.q[3] < 0) q = [-q[0], -q[1], -q[2], -q[3]];
    const e = qLog(qMul(qConj(this.q), q));
    const angle = Math.hypot(e[0], e[1], e[2]);
    const { minCutoff, beta, dCutoff = 1 } = this.params;
    this.w += alpha(dCutoff, dt) * (angle / dt - this.w);
    const a = alpha(minCutoff + beta * this.w, dt);
    const next = qMul(this.q, qExp([e[0] * a, e[1] * a, e[2] * a]));
    const n = Math.hypot(next[0], next[1], next[2], next[3]);
    this.q = [next[0] / n, next[1] / n, next[2] / n, next[3] / n];
    return [...this.q] as Quat;
  }
}
