import { classifyShape, type ShapeResult } from './classify';
import { measureFace, shapeFeatures, type FaceMeasurements } from './measure';
import { rankShapes, sizeAdvice, type SizeAdvice } from './recommend';

export * from './classify';
export * from './measure';
export * from './recommend';

export interface FaceAnalysis {
  measurements: FaceMeasurements;
  shape: ShapeResult;
  size: SizeAdvice;
  topShapes: ReturnType<typeof rankShapes>;
}

export function analyzeFace(headMm: ArrayLike<number>, cameraDistanceMm: number | null): FaceAnalysis {
  const measurements = measureFace(headMm);
  const shape = classifyShape(shapeFeatures(measurements));
  return { measurements, shape, size: sizeAdvice(measurements, cameraDistanceMm), topShapes: rankShapes(shape) };
}
