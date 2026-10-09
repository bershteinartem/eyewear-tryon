/**
 * MediaPipe Face Mesh landmark indices used across the engine.
 * "Left"/"right" are the SUBJECT's own sides (subject's left = +X in canonical space).
 */
export const LM = {
  // eyes: 33 = right eye outer corner, 133 = right eye inner corner
  rightEyeOuter: 33,
  rightEyeInner: 133,
  leftEyeInner: 362,
  leftEyeOuter: 263,
  rightUpperLid: 159,
  rightLowerLid: 145,
  leftUpperLid: 386,
  leftLowerLid: 374,
  // iris (refined landmarks): centre + right/top/left/bottom
  rightIrisCenter: 468,
  rightIrisRing: [469, 470, 471, 472] as const,
  leftIrisCenter: 473,
  leftIrisRing: [474, 475, 476, 477] as const,
  // midline
  foreheadMid: 10,
  glabella: 168,
  sellion: 6,
  noseDorsum: 197,
  noseDorsumLow: 195,
  noseTip: 1,
  subnasale: 2,
  chin: 152,
  // face contour
  rightTemple: 127,
  leftTemple: 356,
  rightZygion: 234,
  leftZygion: 454,
  rightForehead: 54,
  leftForehead: 284,
  rightForehead2: 103,
  leftForehead2: 332,
  rightGonion: 172,
  leftGonion: 397,
  rightJawLow: 148,
  leftJawLow: 377,
  rightChinSide: 176,
  leftChinSide: 400,
  rightBrowOuter: 70,
  leftBrowOuter: 300,
  rightBrowTop: 105,
  leftBrowTop: 334,
} as const;

/** Face oval ring, clockwise from the forehead (MediaPipe FACEMESH_FACE_OVAL). */
export const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
  172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
] as const;
