// Heavy part of the widget (three.js + MediaPipe), loaded on first "Примерить" click.
export { TryOnEngine } from '../core/engine';
export { createMediaPipeDetector } from '../core/tracking/detector';
export { analyzeFace, rankFrames, FACE_SHAPE_RU, FRAME_SHAPE_RU } from '../core/faceShape';
export { estimateTotalWidth } from '../core/faceShape/recommend';
export { setTextureBase } from '../core/render/materials';

import { poseFromMatrix } from '../core/calibration/headModel';
/** [yaw, pitch] in degrees, for the debug HUD */
export function poseYawPitch(matrix: Float32Array): [number, number] {
  const p = poseFromMatrix(matrix);
  return [p.yaw, p.pitch];
}
