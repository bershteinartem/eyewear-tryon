/**
 * Camera model shared with MediaPipe's face-geometry pipeline: an OpenGL-style
 * perspective camera at the origin looking down -Z, vertical FOV 63 degrees
 * (face_geometry_from_landmarks_graph.cc default environment). Units: whatever
 * the caller uses for 3D points (MediaPipe matrices are in centimetres).
 */
export const MEDIAPIPE_VFOV_DEG = 63;

export interface FrameSize {
  width: number;
  height: number;
}

export function focal(vfovDeg = MEDIAPIPE_VFOV_DEG): number {
  return 1 / Math.tan((vfovDeg * Math.PI) / 360);
}

/** Camera-space point -> normalized image coordinates (x right, y down, both 0..1). */
export function project(p: ArrayLike<number>, frame: FrameSize, vfovDeg = MEDIAPIPE_VFOV_DEG): [number, number] {
  const f = focal(vfovDeg);
  const aspect = frame.width / frame.height;
  const xn = ((f / aspect) * p[0]) / -p[2];
  const yn = (f * p[1]) / -p[2];
  return [(xn + 1) / 2, (1 - yn) / 2];
}

/** Normalized image coordinates + camera-space depth (negative z) -> camera-space point. */
export function unproject(
  u: number,
  v: number,
  z: number,
  frame: FrameSize,
  vfovDeg = MEDIAPIPE_VFOV_DEG,
): [number, number, number] {
  const f = focal(vfovDeg);
  const aspect = frame.width / frame.height;
  const xn = 2 * u - 1;
  const yn = 1 - 2 * v;
  return [(xn * -z * aspect) / f, (yn * -z) / f, z];
}

export interface CoverRect {
  /** offset of the frame inside the viewport, in CSS px (can be negative) */
  x: number;
  y: number;
  /** displayed frame size in CSS px */
  width: number;
  height: number;
  scale: number;
}

/** Placement of a frame inside a viewport with `object-fit: cover`. */
export function computeCover(frame: FrameSize, view: FrameSize): CoverRect {
  const scale = Math.max(view.width / frame.width, view.height / frame.height);
  const width = frame.width * scale;
  const height = frame.height * scale;
  return { x: (view.width - width) / 2, y: (view.height - height) / 2, width, height, scale };
}

/** Normalized frame coordinates -> viewport CSS px, honouring cover and selfie mirroring. */
export function frameToView(u: number, v: number, cover: CoverRect, view: FrameSize, mirrored: boolean): [number, number] {
  const x = cover.x + u * cover.width;
  const y = cover.y + v * cover.height;
  return [mirrored ? view.width - x : x, y];
}
