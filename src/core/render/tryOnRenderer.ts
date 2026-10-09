import {
  DirectionalLight,
  Group,
  HemisphereLight,
  NeutralToneMapping,
  PCFShadowMap,
  PerspectiveCamera,
  PMREMGenerator,
  Quaternion,
  Scene,
  SRGBColorSpace,
  Texture,
  Vector3,
  VideoTexture,
  WebGLRenderer,
  WebGLRenderTarget,
  CanvasTexture,
  EquirectangularReflectionMapping,
  LinearFilter,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { MEDIAPIPE_VFOV_DEG, type FrameSize } from '../tracking/projection';
import type { QualityTier } from './materials';

export interface RendererOptions {
  canvas: HTMLCanvasElement;
  tier: QualityTier;
}

/**
 * Draws the camera frame and the 3D scene in one WebGL pass with a camera that matches
 * MediaPipe's geometry environment. The canvas is sized to the camera frame; CSS
 * `object-fit: cover` handles cropping and `scaleX(-1)` handles the selfie mirror.
 */
export class TryOnRenderer {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(MEDIAPIPE_VFOV_DEG, 16 / 9, 0.01, 20);
  /** head transform in true metric space; children are in head-local metres */
  readonly head = new Group();
  /** frame holder (child of head), positioned by the fitter */
  readonly glassesHolder = new Group();
  readonly key: DirectionalLight;
  readonly fill: HemisphereLight;

  private bgTexture: Texture | null = null;
  private frame: FrameSize = { width: 1280, height: 720 };
  private readonly pmrem: PMREMGenerator;
  private readonly studioEnv: Texture;
  private cameraEnv: WebGLRenderTarget | null = null;
  private envCanvas: HTMLCanvasElement | null = null;
  private envTexture: CanvasTexture | null = null;
  tier: QualityTier;
  /** extra resolution factor, lowered by the engine when the device can't keep up */
  resolutionScale = 1;

  constructor(opts: RendererOptions) {
    this.tier = opts.tier;
    this.renderer = new WebGLRenderer({
      canvas: opts.canvas,
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.autoClear = false;
    this.renderer.shadowMap.enabled = opts.tier === 'high';
    // PCF with hardware depth compare: thin metal wires still cast a shadow, and there are no
    // half-float moments (VSM) that bleed into grey blobs, worst of all on iOS
    this.renderer.shadowMap.type = PCFShadowMap;
    // shadows are refreshed on demand by the engine (light, frame and face are rigid in head space)
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    // phones: the refraction pass (clear acetate) at half resolution is indistinguishable and ~4x cheaper
    if (isMobile()) this.renderer.transmissionResolutionScale = 0.5;

    this.pmrem = new PMREMGenerator(this.renderer);
    this.studioEnv = this.pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
    this.scene.environment = this.studioEnv;
    this.scene.environmentIntensity = 0.9;

    this.fill = new HemisphereLight(0xffffff, 0x8a7a6a, 0.35);
    this.scene.add(this.fill);
    this.key = new DirectionalLight(0xffffff, 1.6);
    this.key.castShadow = opts.tier === 'high';
    // 220 x 160 mm frustum: 1024 texels is ~0.2 mm, enough for a 1.5 mm wire
    this.key.shadow.mapSize.set(1024, 1024);
    this.key.shadow.radius = 4;
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 0.0006;
    const sc = this.key.shadow.camera;
    sc.left = -0.11;
    sc.right = 0.11;
    sc.top = 0.08;
    sc.bottom = -0.08;
    sc.near = 0.05;
    sc.far = 0.6;
    this.head.add(this.key);
    this.head.add(this.key.target);
    this.setLightDirection(new Vector3(-0.2, 0.45, 0.87));

    this.head.matrixAutoUpdate = true;
    this.head.add(this.glassesHolder);
    this.scene.add(this.head);
  }

  /** key light direction in head-local space (towards the light) */
  setLightDirection(dir: Vector3): void {
    const d = dir.clone().normalize();
    this.key.position.copy(d.multiplyScalar(0.3));
    this.key.target.position.set(0, 0.02, 0.04);
  }

  /**
   * Reflection environment from the camera itself: the blurred frame wrapped around the head plus
   * a soft overhead band. Metal and lenses then reflect the real room's colour and brightness
   * instead of a generic studio. environmentIntensity cancels the tone-mapping exposure so a
   * perfect mirror would reproduce the camera's own pixel values.
   */
  updateCameraEnvironment(source: CanvasImageSource, exposure: number): void {
    const W = 128;
    const H = 64;
    if (!this.envCanvas) {
      this.envCanvas = Object.assign(document.createElement('canvas'), { width: W, height: H });
      this.envTexture = new CanvasTexture(this.envCanvas);
      this.envTexture.mapping = EquirectangularReflectionMapping;
      this.envTexture.colorSpace = SRGBColorSpace;
    }
    const ctx = this.envCanvas.getContext('2d')!;
    ctx.filter = 'blur(3px)';
    // the room behind the user, mirrored around so every direction gets plausible colour
    ctx.drawImage(source, 0, 0, W / 2, H);
    ctx.save();
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(source, 0, 0, W / 2, H);
    ctx.restore();
    ctx.filter = 'none';
    // ceiling light: brighter band at the top, fading down
    const g = ctx.createLinearGradient(0, 0, 0, H * 0.45);
    g.addColorStop(0, 'rgba(255,255,255,0.55)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H * 0.45);
    this.envTexture!.needsUpdate = true;
    // reuse one render target: no allocation churn, no GC hitches
    this.cameraEnv = this.pmrem.fromEquirectangular(this.envTexture!, this.cameraEnv ?? undefined);
    this.scene.environment = this.cameraEnv.texture;
    this.scene.environmentIntensity = Math.min(2.2, 1 / Math.max(exposure, 0.3));
  }

  useStudioEnvironment(): void {
    this.scene.environment = this.studioEnv;
    this.scene.environmentIntensity = 0.9;
  }

  setSource(source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | ImageBitmap, frame: FrameSize): void {
    this.bgTexture?.dispose();
    const tex = source instanceof HTMLVideoElement ? new VideoTexture(source) : new Texture(source as never);
    tex.colorSpace = SRGBColorSpace;
    tex.minFilter = LinearFilter;
    tex.magFilter = LinearFilter;
    tex.generateMipmaps = false;
    if (!(source instanceof HTMLVideoElement)) tex.needsUpdate = true;
    this.bgTexture = tex;
    // the camera frame is the scene background (a full-viewport plane, not tone mapped since it is
    // sRGB): the transmission pass renders it too, so clear acetate refracts the real face behind it
    this.scene.background = tex;
    this.setFrameSize(frame);
  }

  /** Marks the background as changed; call right after detection on the same frame. */
  touchSource(): void {
    if (this.bgTexture && !(this.bgTexture instanceof VideoTexture)) this.bgTexture.needsUpdate = true;
  }

  setFrameSize(frame: FrameSize, maxPixels = 1280 * 720): void {
    this.frame = frame;
    this.camera.aspect = frame.width / frame.height;
    this.camera.updateProjectionMatrix();
    const dpr = Math.min(window.devicePixelRatio || 1, this.tier === 'high' ? 2 : 1.5);
    // canvas keeps the frame aspect; resolution follows the displayed size, capped
    const canvas = this.renderer.domElement;
    const shown = canvas.getBoundingClientRect();
    const cover = Math.max(shown.width / frame.width, shown.height / frame.height) || 1;
    // never above the camera's own resolution: sharper glasses than the video look pasted on,
    // and the extra pixels only heat the GPU
    const scale = Math.min(cover * dpr, 1) * this.resolutionScale;
    let w = frame.width * scale;
    let h = frame.height * scale;
    const cap = Math.sqrt(maxPixels / (w * h));
    if (cap < 1) {
      w *= cap;
      h *= cap;
    }
    this.renderer.setSize(Math.round(w), Math.round(h), false);
  }

  get frameSize(): FrameSize {
    return this.frame;
  }

  /** Head pose: position in metres (true scale), rotation from MediaPipe. */
  setHeadPose(positionM: Vector3, quaternion: Quaternion): void {
    this.head.position.copy(positionM);
    this.head.quaternion.copy(quaternion);
  }

  render(): void {
    const r = this.renderer;
    r.clear();
    r.render(this.scene, this.camera);
  }

  /** Turns shadows off for good (runtime quality drop); materials recompile without shadow code. */
  disableShadows(): void {
    this.renderer.shadowMap.enabled = false;
    this.key.castShadow = false;
    this.scene.traverse((o) => {
      const m = (o as { material?: { needsUpdate: boolean } }).material;
      if (m) m.needsUpdate = true;
    });
  }

  dispose(): void {
    this.bgTexture?.dispose();
    this.cameraEnv?.dispose();
    this.envTexture?.dispose();
    this.pmrem.dispose();
    this.renderer.dispose();
  }
}

function isMobile(): boolean {
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac with touch
  return /iPhone|iPad|iPod|Android/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}
