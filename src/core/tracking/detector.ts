import type { FrameSize } from './projection';

/** One MediaPipe result for one image, in a form the rest of the engine can test without MediaPipe. */
export interface FaceObservation {
  timestampMs: number;
  /** pixel size of the image that was given to the landmarker */
  frame: FrameSize;
  /** normalized landmarks, x/y in 0..1 (y down), packed x,y,z; 478 points with iris */
  landmarks: Float32Array;
  /** column-major 4x4: canonical face (cm) -> camera space (cm), camera looks down -Z */
  matrix: Float32Array;
  blendshapes: Record<string, number>;
}

export interface Detector {
  detect(image: TexImageSource, timestampMs: number, frame: FrameSize): FaceObservation | null;
  close(): void;
  readonly delegate: 'GPU' | 'CPU' | 'replay';
}

export interface DetectorOptions {
  /** base URL that contains vision_wasm_internal.{js,wasm} (self-hosted) */
  wasmBaseUrl: string;
  modelUrl: string;
  mode?: 'VIDEO' | 'IMAGE';
  preferGpu?: boolean;
}

export async function createMediaPipeDetector(opts: DetectorOptions): Promise<Detector> {
  const { FilesetResolver, FaceLandmarker } = await import('@mediapipe/tasks-vision');
  const fileset = await FilesetResolver.forVisionTasks(opts.wasmBaseUrl.replace(/\/$/, ''));
  const make = (delegate: 'GPU' | 'CPU') =>
    FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: opts.modelUrl, delegate },
      runningMode: opts.mode ?? 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });

  let delegate: 'GPU' | 'CPU' = opts.preferGpu === false ? 'CPU' : 'GPU';
  let landmarker;
  try {
    landmarker = await make(delegate);
  } catch (err) {
    if (delegate === 'CPU') throw err;
    console.warn('[eyewear-tryon] GPU delegate failed, falling back to CPU', err);
    delegate = 'CPU';
    landmarker = await make(delegate);
  }
  const mode = opts.mode ?? 'VIDEO';
  let lastTs = -1;

  return {
    delegate,
    detect(image, timestampMs, frame) {
      // VIDEO mode requires strictly increasing timestamps
      const ts = Math.max(timestampMs, lastTs + 1);
      lastTs = ts;
      const res =
        mode === 'VIDEO'
          ? landmarker.detectForVideo(image as never, ts)
          : landmarker.detect(image as never);
      const lms = res.faceLandmarks?.[0];
      const mat = res.facialTransformationMatrixes?.[0];
      if (!lms || !mat) return null;
      const landmarks = new Float32Array(lms.length * 3);
      for (let i = 0; i < lms.length; i++) {
        landmarks[i * 3] = lms[i].x;
        landmarks[i * 3 + 1] = lms[i].y;
        landmarks[i * 3 + 2] = lms[i].z;
      }
      const blendshapes: Record<string, number> = {};
      for (const c of res.faceBlendshapes?.[0]?.categories ?? []) blendshapes[c.categoryName] = c.score;
      return { timestampMs: ts, frame, landmarks, matrix: Float32Array.from(mat.data), blendshapes };
    },
    close() {
      landmarker.close();
    },
  };
}

/** Plays back recorded observations; used by tests and the debug page. */
export function createReplayDetector(frames: FaceObservation[]): Detector {
  let i = 0;
  return {
    delegate: 'replay',
    detect(_image, timestampMs) {
      if (!frames.length) return null;
      const f = frames[i++ % frames.length];
      return { ...f, timestampMs };
    },
    close() {},
  };
}
