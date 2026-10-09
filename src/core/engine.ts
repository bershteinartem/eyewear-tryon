import { Group, Quaternion, Vector3 } from 'three';
import { Calibrator, DEFAULT_GATE, type CalibrationResult, type GateFailure } from './calibration/calibrator';
import { poseFromMatrix } from './calibration/headModel';
import { fitGlasses, type GlassesFit, type FitConstants, DEFAULT_FIT } from './fitting/fit';
import { applyFit, loadGlasses, type GlassesModel } from './render/glassesModel';
import { GRAIN, type FrameLook, type QualityTier } from './render/materials';
import { buildOccluders } from './render/occluders';
import { TryOnRenderer } from './render/tryOnRenderer';
import type { Detector, FaceObservation } from './tracking/detector';
import { OneEuroFilter, OneEuroRotation } from './tracking/oneEuro';
import type { FrameSize } from './tracking/projection';
import { estimateLighting, estimateNoise, type LightingEstimate } from './render/lightEstimate';
import { createHairSegmenter, makeHairUniforms, trackHairMask, type FaceAnchor, type HairSegmenter } from './tracking/hairMask';

/** Pose filter tuning: position of the glasses in metres, rotation in radians. Tuned on replays. */
export const DEFAULT_SMOOTHING = { posMinCutoff: 0.8, posBeta: 120, rotMinCutoff: 0.8, rotBeta: 12 };

export type EngineState = 'idle' | 'searching' | 'calibrating' | 'tracking';

export interface EngineEvents {
  state: (s: EngineState) => void;
  calibration: (progress: number, hint: GateFailure) => void;
  calibrated: (r: CalibrationResult) => void;
  fit: (f: GlassesFit) => void;
  frame: (obs: FaceObservation | null, stats: EngineStats) => void;
  error: (e: unknown) => void;
}

export interface EngineStats {
  fps: number;
  detectMs: number;
  renderMs: number;
  drawMs: number;
  hairMs: number;
  delegate: string;
  droppedFrames: number;
  /** recent capture-time intervals between processed frames, ms */
  frameInterval: RingBuffer;
  detectTimes: RingBuffer;
  /** main-thread ms per live frame: draw + detect + render (+ inline hair) */
  procTimes: RingBuffer;
  tier: string;
  /** camera grain added to the glasses, sRGB std-dev */
  grain: number;
  /** hair segmentation: 'worker/GPU', 'sync/CPU', ... and its own time per mask */
  hairMode: string;
  hairSegMs: number;
}

/** Fixed-size numeric ring buffer with percentiles, for the debug HUD. */
export class RingBuffer {
  private buf: number[] = [];
  constructor(private readonly size = 120) {}
  push(v: number): void {
    this.buf.push(v);
    if (this.buf.length > this.size) this.buf.shift();
  }
  percentile(p: number): number {
    if (!this.buf.length) return 0;
    const s = [...this.buf].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))];
  }
}

export interface TelemetrySample {
  ts: number;
  wall: number;
  detectMs: number;
  /** render + lighting + hair bookkeeping after detection, ms */
  renderMs?: number;
  face: boolean;
  raw?: { q: number[]; t: number[] };
  filt?: { q: number[]; t: number[] };
  lm?: number[];
}

export interface EngineOptions {
  canvas: HTMLCanvasElement;
  detector: Detector;
  tier: QualityTier;
  fit?: Partial<FitConstants>;
  /** hair segmentation for temples (lazy-loaded after calibration); omit to disable */
  hair?: { wasmBaseUrl: string; modelUrl: string };
  /** pose filter tuning */
  smoothing?: { posMinCutoff: number; posBeta: number; rotMinCutoff: number; rotBeta: number };
}

type Listener<K extends keyof EngineEvents> = EngineEvents[K];

export class TryOnEngine {
  readonly renderer: TryOnRenderer;
  private readonly detector: Detector;
  private calibrator = new Calibrator();
  private calibration: CalibrationResult | null = null;
  private model: GlassesModel | null = null;
  private currentFit: GlassesFit | null = null;
  private occluders: Group | null = null;
  private shadowCatcher: Group | null = null;
  private source: HTMLVideoElement | null = null;
  private running = false;
  private rvfcHandle = 0;
  private rafHandle = 0;
  private state: EngineState = 'idle';
  private listeners: { [K in keyof EngineEvents]?: Set<Listener<K>> } = {};
  private posFilter: OneEuroFilter;
  private rotFilter: OneEuroRotation;
  private lastSeen = 0;
  private fpsT = 0;
  private fpsN = 0;
  readonly stats: EngineStats;
  private fitConstants: FitConstants;
  private lightTick = 0;
  visibleGlasses = true;
  private readonly hairUniforms = makeHairUniforms();
  private hairSeg: HairSegmenter | null = null;
  private hairLoading = false;
  private hairOpts: EngineOptions['hair'];
  private hairTick = 0;
  /** runtime quality: steps are dropped one by one when frames are being dropped, never restored */
  private quality = { level: 0, hairEvery: 4, cameraEnv: true, transmission: true, hair: true, shadows: true };
  private perf = { start: 0, proc: [] as number[], intervals: [] as number[], holdUntil: 0, frameMs: 1000 / 30 };

  constructor(opts: EngineOptions) {
    this.renderer = new TryOnRenderer({ canvas: opts.canvas, tier: opts.tier });
    this.detector = opts.detector;
    const s = opts.smoothing ?? DEFAULT_SMOOTHING;
    this.posFilter = new OneEuroFilter({ minCutoff: s.posMinCutoff, beta: s.posBeta }, 3);
    this.rotFilter = new OneEuroRotation({ minCutoff: s.rotMinCutoff, beta: s.rotBeta });
    this.fitConstants = { ...DEFAULT_FIT, ...opts.fit };
    this.hairOpts = opts.hair;
    this.stats = {
      fps: 0,
      detectMs: 0,
      renderMs: 0,
      drawMs: 0,
      hairMs: 0,
      delegate: this.detector.delegate,
      droppedFrames: 0,
      frameInterval: new RingBuffer(),
      detectTimes: new RingBuffer(),
      procTimes: new RingBuffer(),
      tier: opts.tier,
      grain: 0,
      hairMode: 'off',
      hairSegMs: 0,
    };
    this.renderer.glassesHolder.visible = false;
  }

  setSmoothing(s: typeof DEFAULT_SMOOTHING): void {
    this.posFilter.params = { minCutoff: s.posMinCutoff, beta: s.posBeta };
    this.rotFilter.params = { minCutoff: s.rotMinCutoff, beta: s.rotBeta };
  }

  on<K extends keyof EngineEvents>(type: K, fn: EngineEvents[K]): () => void {
    const set = (this.listeners[type] ??= new Set() as never) as Set<Listener<K>>;
    set.add(fn);
    return () => set.delete(fn);
  }

  private emit<K extends keyof EngineEvents>(type: K, ...args: Parameters<EngineEvents[K]>): void {
    const set = this.listeners[type] as Set<(...a: unknown[]) => void> | undefined;
    set?.forEach((fn) => {
      try {
        fn(...args);
      } catch (e) {
        console.error(e);
      }
    });
  }

  private setState(s: EngineState): void {
    if (s === this.state) return;
    this.state = s;
    this.emit('state', s);
  }

  get calibrationResult(): CalibrationResult | null {
    return this.calibration;
  }

  get fit(): GlassesFit | null {
    return this.currentFit;
  }

  get glasses(): GlassesModel | null {
    return this.model;
  }

  /**
   * Live camera. Every new video frame is copied into a canvas once and that same canvas is used
   * for detection and as the background texture, so the picture and the glasses always come from
   * the same frame (no "glasses trailing the face" when detection is slower than the camera).
   * Timestamps are the frame's capture/media time, not the callback time.
   */
  start(video: HTMLVideoElement): void {
    this.source = video;
    this.running = true;
    this.setState(this.calibration ? 'tracking' : 'searching');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true } as CanvasRenderingContext2DSettings)!;
    let lastTs = -1;
    let lastPresented = -1;
    const fr = (video.srcObject as MediaStream | null)?.getVideoTracks?.()[0]?.getSettings?.().frameRate;
    this.perf.frameMs = 1000 / (fr && fr > 5 ? Math.min(fr, 60) : 30);
    const onFrame = (now: number, meta?: VideoFrameCallbackMetadata) => {
      if (!this.running) return;
      if (video.readyState >= 2 && video.videoWidth) {
        if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
        }
        const t0 = performance.now();
        ctx.drawImage(video, 0, 0);
        this.stats.drawMs = this.stats.drawMs * 0.9 + (performance.now() - t0) * 0.1;
        let ts = meta?.captureTime ?? (meta?.mediaTime !== undefined ? meta.mediaTime * 1000 : now);
        if (!(ts > lastTs)) ts = lastTs + 1;
        // presentedFrames gaps: shown in the HUD only (iOS presents one frame per rendering update,
        // so skipped camera frames often don't show up here)
        if (meta && lastPresented >= 0 && meta.presentedFrames > lastPresented + 1) {
          this.stats.droppedFrames += meta.presentedFrames - lastPresented - 1;
        }
        if (meta) lastPresented = meta.presentedFrames;
        const interval = lastTs > 0 ? ts - lastTs : 0;
        this.stats.frameInterval.push(interval);
        lastTs = ts;
        this.feed(canvas, ts);
        const t1 = performance.now();
        this.stats.procTimes.push(t1 - t0);
        this.watchPerformance(t1, t1 - t0, interval);
      }
      schedule();
    };
    const schedule = () => {
      if (!this.running) return;
      if ('requestVideoFrameCallback' in video) this.rvfcHandle = video.requestVideoFrameCallback(onFrame);
      else this.rafHandle = requestAnimationFrame((t) => onFrame(t));
    };
    schedule();
  }

  /**
   * Drops one quality step when the main thread can't keep up with the camera, judged over 2 s:
   * - the per-frame work (draw + detect + render) takes most of a camera frame, or
   * - frames arrive much slower than the camera's rate while the work is substantial (GPU stalls
   *   show up as long detect/readback times).
   * A camera that is simply slow (low light drops it to 15 fps) costs nothing and changes nothing.
   * Waits 3 s after each step, and after loading a frame or calibrating (both stall once).
   */
  private watchPerformance(now: number, procMs: number, intervalMs: number): void {
    const w = this.perf;
    if (!w.start) w.start = now;
    w.proc.push(procMs);
    if (intervalMs > 0) w.intervals.push(intervalMs);
    if (now - w.start < 2000) return;
    const med = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0);
    const proc = med(w.proc);
    const gap = med(w.intervals);
    const enough = w.proc.length >= 10;
    const slow = enough && (proc > 0.85 * w.frameMs || (gap > 1.6 * w.frameMs && proc > 0.5 * w.frameMs));
    w.start = now;
    w.proc = [];
    w.intervals = [];
    if (!slow || !this.calibration || now < w.holdUntil) return;
    if (this.degrade()) w.holdUntil = now + 3000;
  }

  /** One quality step down, cheapest visual loss first. Returns false when nothing is left. */
  degrade(): boolean {
    const q = this.quality;
    const r = this.renderer;
    const steps: (() => void)[] = [
      () => (r.renderer.transmissionResolutionScale = Math.min(r.renderer.transmissionResolutionScale, 0.5)),
      () => (q.hairEvery = 6),
      () => {
        q.cameraEnv = false;
        r.useStudioEnvironment();
      },
      () => this.disableShadows(),
      () => {
        q.transmission = false;
        this.model?.root.traverse((o) => {
          const m = (o as { material?: { transmission?: number; transparent: boolean; opacity: number; needsUpdate: boolean } }).material;
          if (m?.transmission) {
            m.transparent = true;
            m.opacity = 1 - m.transmission * 0.45;
            m.transmission = 0;
            m.needsUpdate = true;
          }
        });
      },
      () => this.disableHair(),
      () => {
        r.resolutionScale = 0.75;
        r.setFrameSize(r.frameSize);
      },
    ];
    if (q.level >= steps.length) return false;
    steps[q.level++]();
    this.stats.tier = `${r.tier}-${q.level}`;
    console.info(`[eyewear-tryon] quality step ${q.level}/${steps.length}`);
    return true;
  }

  /** Turns the frame's shadow on the face off for good (quality step or debug A/B). */
  disableShadows(): void {
    this.quality.shadows = false;
    this.renderer.disableShadows();
    if (this.shadowCatcher) this.shadowCatcher.visible = false;
  }

  /** Stops hair segmentation; temples are then only hidden by the head and ear occluders. */
  disableHair(): void {
    this.quality.hair = false;
    this.hairUniforms.uHairOn.value = 0;
  }

  /** Still photo mode: detects once per call, calibrates from repeated detections of the same image. */
  async runOnImage(image: HTMLImageElement | HTMLCanvasElement | ImageBitmap, frame: FrameSize): Promise<boolean> {
    this.renderer.setSource(image, frame);
    // a photo cannot be asked to stop smiling: accept any expression, keep pose checks
    if (!this.calibration) this.calibrator = new Calibrator(8, { ...DEFAULT_GATE, maxExpression: 1, maxYawDeg: 25, maxPitchDeg: 20 });
    let found = false;
    for (let i = 0; i < 12; i++) {
      const obs = this.detector.detect(image as TexImageSource, performance.now() + i, frame);
      if (!obs) break;
      found = true;
      if (!this.calibration) this.calibrator.add(obs);
      this.updatePose(obs, true);
    }
    if (found && !this.calibration) this.finishCalibration(true);
    if (found && this.calibration) {
      const obs = this.detector.detect(image as TexImageSource, performance.now() + 20, frame);
      if (obs) this.applyLighting(image as CanvasImageSource, obs, true);
    }
    this.renderer.render();
    return found;
  }

  stop(): void {
    this.running = false;
    if (this.source && this.rvfcHandle) this.source.cancelVideoFrameCallback(this.rvfcHandle);
    cancelAnimationFrame(this.rafHandle);
    this.setState('idle');
  }

  recalibrate(): void {
    this.calibration = null;
    this.calibrator.reset();
    this.renderer.glassesHolder.visible = false;
    this.setState('searching');
  }

  /** Loads (or swaps) the frame model. Keeps the current fit pipeline. */
  async setFrame(url: string, look: Partial<FrameLook> = {}): Promise<void> {
    const tier = this.quality.transmission ? this.renderer.tier : 'low';
    const model = await loadGlasses(url, look, tier, this.hairOpts ? this.hairUniforms : undefined);
    if (this.model) {
      this.renderer.glassesHolder.remove(this.model.root);
      disposeTree(this.model.root);
    }
    this.model = model;
    this.renderer.glassesHolder.add(model.root);
    this.refit();
  }

  private refit(): void {
    if (!this.model || !this.calibration) return;
    this.currentFit = fitGlasses(this.calibration.headMm, this.model.meta, this.fitConstants);
    applyFit(this.model, this.renderer.glassesHolder, this.currentFit);
    // the filtered point moved to the new glasses position: restart instead of sliding across
    this.posFilter.reset();
    this.rotFilter.reset();
    this.rebuildOccluders();
    this.renderer.renderer.shadowMap.needsUpdate = true;
    if (!this.quality.shadows && this.shadowCatcher) this.shadowCatcher.visible = false;
    // new materials compile and the frame uploads: one stall that must not count as slowness
    this.perf.holdUntil = performance.now() + 2500;
    this.renderer.glassesHolder.visible = this.visibleGlasses;
    this.emit('fit', this.currentFit);
  }

  private rebuildOccluders(): void {
    if (!this.calibration) return;
    for (const g of [this.occluders, this.shadowCatcher]) {
      if (g) {
        this.renderer.head.remove(g);
        disposeTree(g);
      }
    }
    const { occluders, shadowCatcher } = buildOccluders(this.calibration.headMm, this.currentFit);
    this.occluders = occluders;
    const wrap = new Group();
    wrap.add(shadowCatcher);
    this.shadowCatcher = wrap;
    this.renderer.head.add(occluders, wrap);
    this.setShadowOpacity(this.shadowOpacity);
  }

  private shadowOpacity = 0.14;

  private setShadowOpacity(v: number): void {
    this.shadowOpacity = v;
    this.shadowCatcher?.traverse((o) => {
      const m = (o as { material?: { opacity: number } }).material;
      if (m) m.opacity = v;
    });
  }

  /** Debug: show occluders as wireframe instead of depth-only. */
  get occluderGroup(): Group | null {
    return this.occluders;
  }

  private finishCalibration(force = false): void {
    const r = this.calibrator.result();
    if (!r || (!force && !this.calibrator.done)) return;
    this.calibration = r;
    this.emit('calibrated', r);
    this.setState('tracking');
    this.refit();
  }

  // lighting: estimates are targets; the rendered values ease towards them (no visible pops)
  private lightTarget: LightingEstimate | null = null;
  private lightCurrent: LightingEstimate | null = null;
  private lastEnvAt = -1e9;
  private lastEnvLum = 0;
  private lastShadowDir = new Vector3();
  private lastLightEase = 0;
  private grainTarget = 0;
  private noiseTick = 0;

  private applyLighting(source: CanvasImageSource, obs: FaceObservation, force: boolean): void {
    const light = estimateLighting(source, obs, this.calibration!.headMm);
    if (!light) return;
    // The room light is fixed relative to the camera, not to the head: hold it in camera space.
    // Keep it near the camera and above it. A key from the side or below throws the frame's
    // shadow across the cheek or up the forehead, which always reads as a rendering error.
    const d = light.direction.applyQuaternion(this.renderer.head.quaternion);
    d.z = Math.max(d.z, 0.8);
    d.y = Math.max(d.y, 0.35);
    d.normalize();
    this.lightTarget = light;
    if (!this.lightCurrent || force) this.lightCurrent = { ...light, direction: light.direction.clone(), color: light.color.clone() };
    const now = performance.now();
    const lumChange = Math.abs(light.meanLuminance - this.lastEnvLum) / Math.max(this.lastEnvLum, 1e-3);
    const envDue = now - this.lastEnvAt > 2000 || lumChange > 0.1;
    if (force || (envDue && this.renderer.tier !== 'low' && this.quality.cameraEnv)) {
      this.renderer.updateCameraEnvironment(source, light.exposure);
      this.lastEnvAt = now;
      this.lastEnvLum = light.meanLuminance;
    }
    if (force || this.noiseTick++ % 3 === 0) {
      const sigma = estimateNoise(source, obs);
      // skin texture leaks into the estimate; 0.8 and the cap keep the frame from looking dirty
      if (sigma !== null) this.grainTarget = Math.min(0.03, sigma * 0.8);
    }
    if (force) this.easeLighting(1);
  }

  /** Called every rendered frame. */
  private easeLighting(forceAlpha?: number): void {
    const target = this.lightTarget;
    const cur = this.lightCurrent;
    if (!target || !cur) return;
    const now = performance.now();
    const dt = Math.min(0.2, Math.max(0, (now - (this.lastLightEase || now)) / 1000));
    this.lastLightEase = now;
    const a = forceAlpha ?? 1 - Math.exp(-dt / 0.7);
    cur.direction.lerp(target.direction, a).normalize();
    cur.color.lerp(target.color, a);
    cur.keyIntensity += (target.keyIntensity - cur.keyIntensity) * a;
    cur.ambientIntensity += (target.ambientIntensity - cur.ambientIntensity) * a;
    cur.exposure += (target.exposure - cur.exposure) * a;
    cur.shadowOpacity += (target.shadowOpacity - cur.shadowOpacity) * a;
    const r = this.renderer;
    const dHead = cur.direction.clone().applyQuaternion(r.head.quaternion.clone().invert());
    r.setLightDirection(dHead);
    r.key.intensity = cur.keyIntensity;
    r.fill.intensity = cur.ambientIntensity;
    r.key.color.copy(cur.color);
    r.renderer.toneMappingExposure = cur.exposure;
    this.setShadowOpacity(cur.shadowOpacity);
    GRAIN.uGrain.value += (this.grainTarget - GRAIN.uGrain.value) * (forceAlpha ?? a);
    GRAIN.uGrainSeed.value = Math.random() * 100;
    this.stats.grain = GRAIN.uGrain.value;
    // frame and face are rigid in head space; the shadow map only needs a refresh when the light
    // has moved relative to the head (light change or a head turn of more than ~2 degrees)
    if (dHead.angleTo(this.lastShadowDir) > 0.035) {
      r.renderer.shadowMap.needsUpdate = true;
      this.lastShadowDir.copy(dHead);
    }
  }

  private updateHair(source: HTMLVideoElement | HTMLCanvasElement, ts: number, obs: FaceObservation | null): void {
    if (!this.hairOpts || !this.calibration || this.renderer.tier === 'low' || !this.quality.hair) return;
    if (!this.hairSeg) {
      if (!this.hairLoading) {
        this.hairLoading = true;
        createHairSegmenter(this.hairOpts, this.hairUniforms)
          .then((seg) => {
            this.hairSeg = seg;
            this.stats.hairMode = `${seg.mode}/${seg.delegate}`;
          })
          .catch((e) => console.warn('[eyewear-tryon] hair segmentation unavailable', e));
      }
      return;
    }
    const size = this.renderer.renderer.getDrawingBufferSize(this.hairUniforms.uViewport.value);
    this.hairUniforms.uViewport.value.copy(size);
    if (!obs) return;
    const anchor = faceAnchor(obs);
    trackHairMask(this.hairUniforms, anchor);
    // live and replay paths feed a canvas copy of the frame; plain <video> has no hair mask
    if (!(source instanceof HTMLCanvasElement)) return;
    // the worker throttles itself (one frame in flight); inline segmentation runs every few frames
    if (this.hairSeg.mode === 'sync' && this.hairTick++ % this.quality.hairEvery !== 0) return;
    const ms = this.hairSeg.update(source, ts, anchor);
    this.stats.hairMs = this.stats.hairMs * 0.9 + ms * 0.1;
    this.stats.hairSegMs = this.hairSeg.segMs;
  }

  private updatePose(obs: FaceObservation, instant = false): void {
    const pose = poseFromMatrix(obs.matrix);
    const k = this.calibration?.k ?? 1;
    const t = obs.timestampMs;
    if (instant) {
      this.posFilter.reset();
      this.rotFilter.reset();
    }
    // Filter the position of the glasses (not MediaPipe's origin deep inside the head): otherwise any
    // rotation lag is multiplied by a ~10 cm lever arm and the frame swings sideways on turns.
    const anchor = this.renderer.glassesHolder.position; // head-local metres
    const tM = pose.position.clone().multiplyScalar(0.01 * k);
    const pRaw = anchor.clone().applyQuaternion(pose.quaternion).add(tM);
    const q = this.rotFilter.filter([pose.quaternion.x, pose.quaternion.y, pose.quaternion.z, pose.quaternion.w], t);
    const p = this.posFilter.filter([pRaw.x, pRaw.y, pRaw.z], t);
    const qf = new Quaternion(q[0], q[1], q[2], q[3]);
    const tf = new Vector3(p[0], p[1], p[2]).sub(anchor.clone().applyQuaternion(qf));
    this.renderer.setHeadPose(tf, qf);
  }

  private fedSource: HTMLCanvasElement | null = null;

  /**
   * Offline / frame-by-frame mode (tests, recorded video): pass the same canvas every time,
   * redrawn with the next frame. Deterministic: one detection and one render per call.
   */
  feed(canvas: HTMLCanvasElement, timestampMs: number): FaceObservation | null {
    const frame = { width: canvas.width, height: canvas.height };
    if (this.fedSource !== canvas) {
      this.fedSource = canvas;
      this.renderer.setSource(canvas, frame);
    } else {
      this.renderer.touchSource();
    }
    return this.process(canvas, frame, timestampMs);
  }

  /** Reuse a calibration from an earlier session (the head model is per person, not per distance). */
  setCalibration(r: CalibrationResult): void {
    this.calibration = r;
    this.emit('calibrated', r);
    this.setState('tracking');
    this.refit();
  }

  private process(
    source: HTMLVideoElement | HTMLCanvasElement,
    frame: FrameSize,
    now: number,
  ): FaceObservation | null {
    if (frame.width !== this.renderer.frameSize.width || frame.height !== this.renderer.frameSize.height) {
      this.renderer.setFrameSize(frame);
    }
    let result: FaceObservation | null = null;
    const video = source;
    try {
      const t0 = performance.now();
      const obs = this.detector.detect(video, now, frame);
      result = obs;
      const t1 = performance.now();
      if (obs) {
        this.lastSeen = now;
        if (!this.calibration) {
          this.setState('calibrating');
          this.calibrator.add(obs);
          this.emit('calibration', this.calibrator.progress, this.calibrator.lastFailure);
          if (this.calibrator.done) this.finishCalibration();
        }
        this.updatePose(obs);
        this.renderer.glassesHolder.visible = !!(this.model && this.calibration && this.visibleGlasses);
      } else if (now - this.lastSeen > 400) {
        this.renderer.glassesHolder.visible = false;
        this.posFilter.reset();
        this.rotFilter.reset();
        if (this.calibration) this.setState('searching');
      }
      this.easeLighting();
      this.updateHair(video, now, obs);
      this.renderer.render();
      // light estimation reads pixels back: do it after the frame is submitted, a few times a second
      if (obs && this.calibration && this.lightTick++ % 10 === 0) this.applyLighting(video, obs, false);
      const t2 = performance.now();
      this.fpsN++;
      if (now - this.fpsT > 1000) {
        this.stats.fps = (this.fpsN * 1000) / (now - this.fpsT);
        this.fpsN = 0;
        this.fpsT = now;
      }
      this.stats.detectMs = this.stats.detectMs * 0.9 + (t1 - t0) * 0.1;
      this.stats.detectTimes.push(t1 - t0);
      this.record(now, t1 - t0, obs, t2 - t1);
      this.stats.renderMs = this.stats.renderMs * 0.9 + (t2 - t1) * 0.1;
      if (obs && this.calibration && this.state !== 'tracking') this.setState('tracking');
      this.emit('frame', obs, this.stats);
    } catch (e) {
      this.emit('error', e);
    }
    return result;
  }

  private telemetry: TelemetrySample[] = [];
  private static readonly TELEMETRY_MS = 10_000;
  private static readonly TELEMETRY_LANDMARKS = [6, 33, 133, 263, 362, 468, 473, 1, 152, 234, 454];

  private record(ts: number, detectMs: number, obs: FaceObservation | null, renderMs = 0): void {
    const sample: TelemetrySample = { ts, wall: performance.now(), detectMs: +detectMs.toFixed(2), renderMs: +renderMs.toFixed(2), face: !!obs };
    if (obs) {
      const pose = poseFromMatrix(obs.matrix);
      sample.raw = { q: pose.quaternion.toArray().map((v) => +v.toFixed(5)), t: pose.position.toArray().map((v) => +v.toFixed(3)) };
      sample.filt = {
        q: this.renderer.head.quaternion.toArray().map((v) => +v.toFixed(5)),
        t: this.renderer.head.position.toArray().map((v) => +v.toFixed(5)),
      };
      sample.lm = TryOnEngine.TELEMETRY_LANDMARKS.flatMap((i) => [+obs.landmarks[i * 3].toFixed(4), +obs.landmarks[i * 3 + 1].toFixed(4)]);
    }
    this.telemetry.push(sample);
    while (this.telemetry.length && ts - this.telemetry[0].ts > TryOnEngine.TELEMETRY_MS) this.telemetry.shift();
  }

  /** Last ~10 s of timing + pose data, to replay a phone session on a desktop. */
  exportTelemetry(extra: Record<string, unknown> = {}): string {
    return JSON.stringify({
      version: 1,
      userAgent: navigator.userAgent,
      delegate: this.detector.delegate,
      tier: this.renderer.tier,
      k: this.calibration?.k ?? null,
      stats: this.statsSnapshot(),
      anchor: this.renderer.glassesHolder.position.toArray(),
      ...extra,
      samples: this.telemetry,
    });
  }

  /** Numbers for the HUD and the telemetry export. */
  statsSnapshot() {
    const st = this.stats;
    const r = this.renderer;
    const gap = st.frameInterval.percentile(0.5);
    return {
      camFps: gap > 0 ? +(1000 / gap).toFixed(1) : 0,
      cameraFrameMs: +this.perf.frameMs.toFixed(1),
      procMsP50: +st.procTimes.percentile(0.5).toFixed(1),
      procMsP95: +st.procTimes.percentile(0.95).toFixed(1),
      detectMsP50: +st.detectTimes.percentile(0.5).toFixed(1),
      drawMs: +st.drawMs.toFixed(1),
      renderMs: +st.renderMs.toFixed(1),
      hairMode: st.hairMode,
      hairMainMs: +st.hairMs.toFixed(2),
      hairSegMs: +st.hairSegMs.toFixed(1),
      quality: { ...this.quality },
      tier: st.tier,
      shadows: r.renderer.shadowMap.enabled,
      canvas: [r.renderer.domElement.width, r.renderer.domElement.height],
      grain255: +(st.grain * 255).toFixed(2),
    };
  }

  /** Composited PNG of the current view, mirrored like the preview. */
  async screenshot(mirror = true): Promise<Blob> {
    this.renderer.render();
    const src = this.renderer.renderer.domElement;
    const c = document.createElement('canvas');
    c.width = src.width;
    c.height = src.height;
    const ctx = c.getContext('2d')!;
    if (mirror) {
      ctx.translate(c.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(src, 0, 0);
    return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('toBlob failed'))), 'image/jpeg', 0.92));
  }

  dispose(): void {
    this.stop();
    this.hairSeg?.close();
    this.detector.close();
    this.renderer.dispose();
  }
}

/** Nose bridge point and eye-corner distance in frame uv (y down), aspect-correct size. */
function faceAnchor(obs: FaceObservation): FaceAnchor {
  const L = obs.landmarks;
  const ax = obs.frame.width / obs.frame.height;
  const dx = (L[263 * 3] - L[33 * 3]) * ax;
  const dy = L[263 * 3 + 1] - L[33 * 3 + 1];
  return { x: L[6 * 3], y: L[6 * 3 + 1], size: Math.hypot(dx, dy) };
}

function disposeTree(root: { traverse(cb: (o: unknown) => void): void }): void {
  root.traverse((o) => {
    const m = o as { geometry?: { dispose(): void }; material?: { dispose(): void } | { dispose(): void }[] };
    m.geometry?.dispose();
    if (Array.isArray(m.material)) m.material.forEach((x) => x.dispose());
    else m.material?.dispose();
  });
}
