import type { FaceShape, ShapeResult } from './classify';
import { FACE_SHAPES } from './classify';
import type { FaceMeasurements } from './measure';
import { idealFrameWidthFromTemples } from '../fitting/fit';

export type FrameShape = 'rectangle' | 'square' | 'round' | 'oval' | 'cat_eye' | 'aviator' | 'browline' | 'wayfarer';
export const FRAME_SHAPES: FrameShape[] = ['rectangle', 'square', 'round', 'oval', 'cat_eye', 'aviator', 'browline', 'wayfarer'];

/**
 * How often each frame shape is advised for each face shape (optical-retail consensus,
 * softened). Nothing is forbidden: the floor is 0.55. Oval faces suit almost everything.
 * Square frames on square faces are kept at 0.75, not lower: in a rater study (Ramlagun,
 * Anglia Ruskin) square frames were rated well on square and oval faces, so "always contrast"
 * is treated as a tendency, not a rule.
 */
const MATCH: Record<FaceShape, Record<FrameShape, number>> = {
  oval: { rectangle: 0.9, square: 0.9, round: 0.85, oval: 0.85, cat_eye: 0.9, aviator: 0.9, browline: 0.9, wayfarer: 0.95 },
  round: { rectangle: 1, square: 0.95, round: 0.55, oval: 0.6, cat_eye: 0.8, aviator: 0.75, browline: 0.9, wayfarer: 1 },
  square: { rectangle: 0.65, square: 0.75, round: 1, oval: 0.95, cat_eye: 0.9, aviator: 0.9, browline: 0.75, wayfarer: 0.7 },
  oblong: { rectangle: 0.7, square: 0.9, round: 0.8, oval: 0.75, cat_eye: 0.75, aviator: 0.95, browline: 0.8, wayfarer: 0.95 },
  heart: { rectangle: 0.75, square: 0.7, round: 0.9, oval: 0.95, cat_eye: 0.7, aviator: 1, browline: 0.55, wayfarer: 0.65 },
  diamond: { rectangle: 0.75, square: 0.7, round: 0.8, oval: 1, cat_eye: 1, aviator: 0.8, browline: 0.95, wayfarer: 0.75 },
  triangle: { rectangle: 0.7, square: 0.75, round: 0.7, oval: 0.75, cat_eye: 0.95, aviator: 0.9, browline: 1, wayfarer: 0.85 },
};

export const FACE_SHAPE_RU: Record<FaceShape, { name: string; genitive: string; about: string; advice: string }> = {
  oval: {
    name: 'овальное',
    genitive: 'овального',
    about: 'Длина лица чуть больше ширины, скулы самая широкая часть, подбородок плавно сужается.',
    advice: 'Подходит почти любая форма. Главное, чтобы оправа была примерно по ширине лица.',
  },
  round: {
    name: 'круглое',
    genitive: 'круглого',
    about: 'Ширина и длина лица близки, линия челюсти мягкая, без выраженных углов.',
    advice: 'Часто советуют оправы с прямыми линиями: прямоугольные, вайфареры, браулайны. Они добавляют чёткости.',
  },
  square: {
    name: 'квадратное',
    genitive: 'квадратного',
    about: 'Лоб, скулы и челюсть почти одной ширины, угол челюсти выраженный.',
    advice: 'Часто советуют округлые линии: круглые, овальные, авиаторы, кошачий глаз. Квадратные тоже бывают удачными, смотрите на примерке.',
  },
  oblong: {
    name: 'вытянутое',
    genitive: 'вытянутого',
    about: 'Длина лица заметно больше ширины, боковые линии почти прямые.',
    advice: 'Хорошо работают высокие оправы, которые визуально делят длину: авиаторы, вайфареры, крупные квадратные.',
  },
  heart: {
    name: 'сердечком',
    genitive: 'лица-сердечка',
    about: 'Лоб шире челюсти, подбородок узкий.',
    advice: 'Часто советуют лёгкий верх и акцент внизу: авиаторы, овальные, круглые. Тяжёлую верхнюю линию лучше проверить на примерке.',
  },
  diamond: {
    name: 'ромбовидное',
    genitive: 'ромбовидного',
    about: 'Скулы заметно шире лба и челюсти.',
    advice: 'Хорошо работают кошачий глаз, овальные и браулайны: они расширяют линию лба.',
  },
  triangle: {
    name: 'треугольное',
    genitive: 'треугольного',
    about: 'Челюсть шире лба.',
    advice: 'Часто советуют акцент сверху: браулайны, кошачий глаз, авиаторы.',
  },
};

export const FRAME_SHAPE_RU: Record<FrameShape, string> = {
  rectangle: 'Прямоугольная',
  square: 'Квадратная',
  round: 'Круглая',
  oval: 'Овальная',
  cat_eye: 'Кошачий глаз',
  aviator: 'Авиатор',
  browline: 'Браулайн',
  wayfarer: 'Вайфарер',
};

export type SizeBucket = 'S' | 'M' | 'L';

export interface SizeAdvice {
  /** recommended total frame width (front, end piece to end piece), mm */
  frameWidth: number;
  bucket: SizeBucket;
  lensWidthRange: [number, number];
  bridgeRange: [number, number];
  templeLength: 135 | 140 | 145 | 150;
  /** approximate far PD, mm (not for ordering lenses) */
  pdFar: number;
}

export function sizeAdvice(m: FaceMeasurements, cameraDistanceMm: number | null): SizeAdvice {
  // the same rule the try-on uses to show every frame in the wearer's size
  const frameWidth = Math.round(idealFrameWidthFromTemples(m.templeWidth));
  const bucket: SizeBucket = frameWidth < 132 ? 'S' : frameWidth <= 140 ? 'M' : 'L';
  const bridgeMid = Math.round(m.pdNear * 0.29); // narrower PDs usually go with narrower nose bridges
  const lensMid = Math.round((frameWidth - bridgeMid - 12) / 2);
  const d = cameraDistanceMm ?? 450;
  const pdFar = Math.round(m.pdNear * ((d + 13) / d) * 2) / 2;
  const earSpan = m.faceLength * 0.62;
  const t = earSpan + 30;
  const templeLength = t < 137.5 ? 135 : t < 142.5 ? 140 : t < 147.5 ? 145 : 150;
  return {
    frameWidth,
    bucket,
    lensWidthRange: [lensMid - 2, lensMid + 2],
    bridgeRange: [bridgeMid - 2, bridgeMid + 2],
    templeLength,
    pdFar,
  };
}

export interface FrameCandidate {
  id: string;
  shape: FrameShape;
  /** total front width in mm, if known */
  totalWidth?: number;
  lensWidth?: number;
  bridge?: number;
}

export interface RankedFrame<T extends FrameCandidate = FrameCandidate> {
  frame: T;
  score: number;
  shapeScore: number;
  sizeScore: number | null;
  reason: string;
}

/** Total width estimate when only the 52-18-140 numbers are known. */
export function estimateTotalWidth(lensWidth: number, bridge: number): number {
  return 2 * lensWidth + bridge + 12;
}

export function rankFrames<T extends FrameCandidate>(
  shape: ShapeResult,
  size: SizeAdvice | null,
  frames: T[],
): RankedFrame<T>[] {
  return frames
    .map((frame) => {
      const shapeScore = FACE_SHAPES.reduce((acc, s) => acc + shape.probabilities[s] * MATCH[s][frame.shape], 0);
      let sizeScore: number | null = null;
      const width = frame.totalWidth ?? (frame.lensWidth && frame.bridge ? estimateTotalWidth(frame.lensWidth, frame.bridge) : undefined);
      if (size && width) {
        const delta = width - size.frameWidth;
        sizeScore = Math.exp(-0.5 * (delta / 4) ** 2);
      }
      const score = sizeScore === null ? shapeScore : 0.45 * sizeScore + 0.55 * shapeScore;
      return { frame, score, shapeScore, sizeScore, reason: reasonFor(shape.primary, frame.shape, sizeScore) };
    })
    .sort((a, b) => b.score - a.score);
}

function reasonFor(face: FaceShape, frame: FrameShape, sizeScore: number | null): string {
  const m = MATCH[face][frame];
  const shapePart =
    m >= 0.95
      ? `${FRAME_SHAPE_RU[frame]} форма часто подходит для ${FACE_SHAPE_RU[face].genitive} лица`
      : m >= 0.8
        ? `${FRAME_SHAPE_RU[frame]} форма хорошо сочетается с вашими пропорциями`
        : `${FRAME_SHAPE_RU[frame]} форма на любителя, проверьте на примерке`;
  if (sizeScore === null) return shapePart + '.';
  const sizePart = sizeScore > 0.75 ? 'по ширине совпадает с лицом' : sizeScore > 0.35 ? 'по ширине близко к вашему размеру' : 'по ширине может быть велика или мала';
  return `${shapePart}, ${sizePart}.`;
}

/** Ranking of the eight base shapes (no catalog): used for the "your shapes" summary. */
export function rankShapes(shape: ShapeResult): { shape: FrameShape; score: number }[] {
  return FRAME_SHAPES.map((f) => ({
    shape: f,
    score: FACE_SHAPES.reduce((acc, s) => acc + shape.probabilities[s] * MATCH[s][f], 0),
  })).sort((a, b) => b.score - a.score);
}
