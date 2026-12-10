import type { TryOnEngine } from '../core/engine';
import type { FaceAnalysis } from '../core/faceShape';
import type { CalibrationResult, GateFailure } from '../core/calibration/calibrator';
import { modelUrl, thumbUrl, variantLook, type Product, type Variant } from './catalog';
import { cameraErrorKind, cameraPrecheck, guessTier } from './environment';
import { ICONS } from './icons';
import { formatPrice, RU, type ErrorKind } from './strings';
import { STYLES } from './styles';

export type WidgetEventType =
  | 'open'
  | 'close'
  | 'ready'
  | 'faceShape'
  | 'sizeRecommendation'
  | 'productChange'
  | 'addToCart'
  | 'screenshot'
  | 'error';

export interface WidgetConfig {
  assetsBase: string;
  catalog: Product[];
  tier?: 'high' | 'low';
  onAddToCart?: (e: { productId: string; variantId: string; product: Product }) => void | Promise<void>;
  emit: (type: WidgetEventType, detail?: unknown) => void;
}

type Mode = 'camera' | 'photo';
type CoreModule = typeof import('./core');

const TEMPLATE = /* html */ `
<div class="root" hidden role="dialog" aria-modal="true" aria-label="${RU.introTitle}">
  <div class="app">
    <div class="stage mirror">
      <canvas class="gl" aria-hidden="true"></canvas>
      <div class="guide" hidden>
        <svg viewBox="0 0 200 260" aria-hidden="true">
          <ellipse class="track" cx="100" cy="130" rx="88" ry="118"/>
          <ellipse class="progress" cx="100" cy="130" rx="88" ry="118" pathLength="100" transform="rotate(-90 100 130)"/>
        </svg>
      </div>
      <div class="hint" hidden aria-live="polite"></div>
      <div class="topbar">
        <button class="icon-btn" data-act="close" aria-label="${RU.close}">${ICONS.close}</button>
        <div class="group">
          <button class="icon-btn" data-act="hold" aria-label="${RU.hideGlasses}" hidden>${ICONS.eyeOff}</button>
          <button class="icon-btn" data-act="recal" aria-label="${RU.recalibrate}" hidden>${ICONS.refresh}</button>
        </div>
      </div>
      <div class="toast" hidden role="status"></div>
      <div class="hud" hidden><pre></pre><button class="pill" data-act="share-log">Поделиться логом</button></div>

      <section class="screen" data-screen="intro" hidden>
        <div class="card">
          <h2>${RU.introTitle}</h2>
          <p class="product-line"></p>
          <p>${RU.introLead}</p>
          <ul>${RU.introPoints.map((t) => `<li>${ICONS.check}<span>${t}</span></li>`).join('')}</ul>
          <div class="privacy">${ICONS.lock}<span>${RU.privacy}</span></div>
          <div class="stack">
            <button class="btn primary" data-act="camera">${ICONS.camera}${RU.startCamera}</button>
            <button class="btn secondary" data-act="photo">${ICONS.image}${RU.uploadPhoto}</button>
          </div>
        </div>
      </section>

      <section class="screen" data-screen="loading" hidden>
        <div class="card">
          <h2>${RU.loadingTitle}</h2>
          <div class="bar"><i></i></div>
          <div class="loading-step" aria-live="polite"></div>
        </div>
      </section>

      <section class="screen" data-screen="error" hidden>
        <div class="card">
          <h2 class="err-title"></h2>
          <p class="err-text"></p>
          <div class="stack">
            <button class="btn primary" data-act="retry">${RU.errors.retry}</button>
            <button class="btn secondary" data-act="photo">${ICONS.image}${RU.uploadPhoto}</button>
            <button class="btn ghost" data-act="copy" hidden>${RU.errors.copyLink}</button>
          </div>
        </div>
      </section>

    </div>

    <div class="dock" hidden>
      <div class="row between">
        <button class="face-chip" data-act="sheet" hidden><span class="dot"></span><span class="face-label"></span></button>
        <span class="size-note"></span>
      </div>
      <input class="strip-search" type="search" placeholder="${RU.searchFrames}" aria-label="${RU.searchFrames}" hidden />
      <div class="strip" role="toolbar" aria-label="Оправы"></div>
      <div class="variants"></div>
      <div class="actions">
        <button class="btn secondary" data-act="shot" aria-label="${RU.screenshot}">${ICONS.shot}</button>
        <button class="btn primary" data-act="cart"></button>
      </div>
      <p class="disclaimer fit-note" hidden></p>
      <p class="disclaimer">${RU.approxModel}</p>
    </div>
      <div class="sheet-wrap" hidden>
      <div class="sheet" role="dialog" aria-label="${RU.sheet.faceTitle}">
        <div class="grabber"></div>
        <div class="sheet-body"></div>
        <button class="btn primary" data-act="sheet-ok" style="width:100%">${RU.sheet.ok}</button>
      </div>
    </div>
  </div>
  <input class="file" type="file" accept="image/*" hidden />
</div>`;

export class TryOnModal {
  private readonly root: HTMLElement;
  private readonly q: <T extends Element = HTMLElement>(sel: string) => T;
  private core: CoreModule | null = null;
  private engine: TryOnEngine | null = null;
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private mode: Mode | null = null;
  private product: Product;
  private variant: Variant;
  private analysis: FaceAnalysis | null = null;
  private calibration: CalibrationResult | null = null;
  private frameReq = 0;
  private lastFocus: Element | null = null;
  private sheetShown = false;
  private toastTimer = 0;
  private lostTimer = 0;
  private lastError: ErrorKind | null = null;

  constructor(
    shadow: ShadowRoot,
    private readonly cfg: WidgetConfig,
  ) {
    const style = document.createElement('style');
    style.textContent = STYLES;
    const wrap = document.createElement('div');
    wrap.innerHTML = TEMPLATE;
    shadow.append(style, wrap.firstElementChild!);
    this.root = shadow.querySelector('.root')!;
    this.q = <T extends Element = HTMLElement>(sel: string) => this.root.querySelector(sel) as T;
    this.product = cfg.catalog[0];
    this.variant = this.product.variants[0];
    this.bind();
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  updateConfig(patch: Partial<Pick<WidgetConfig, 'assetsBase' | 'tier' | 'onAddToCart'>>): void {
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (this.cfg as unknown as Record<string, unknown>)[k] = v;
  }

  setCatalog(products: Product[]): void {
    this.cfg.catalog = products;
    if (!products.find((p) => p.id === this.product.id)) {
      this.product = products[0];
      this.variant = this.product.variants[0];
    }
    if (this.isOpen) this.renderDock();
  }

  /**
   * Pin the overlay to the visual viewport. Host pages often overflow horizontally, and then mobile
   * browsers widen the layout viewport that `position: fixed; inset: 0` refers to, so a plain
   * fixed overlay ends up larger than the screen and panned off-centre.
   */
  private syncViewport = (): void => {
    const vv = window.visualViewport;
    const s = this.root.style;
    if (!vv) {
      s.inset = '0';
      return;
    }
    s.inset = 'auto';
    s.left = `${vv.offsetLeft}px`;
    s.top = `${vv.offsetTop}px`;
    s.width = `${vv.width}px`;
    s.height = `${vv.height}px`;
  };

  private watchViewport(on: boolean): void {
    const vv = window.visualViewport;
    const fn = on ? 'addEventListener' : 'removeEventListener';
    vv?.[fn]('resize', this.syncViewport);
    vv?.[fn]('scroll', this.syncViewport);
    window[fn]('orientationchange', this.syncViewport);
    if (on) this.syncViewport();
  }

  open(productId?: string, mode?: Mode): void {
    const p = (productId && this.cfg.catalog.find((x) => x.id === productId)) || this.product;
    this.product = p;
    this.variant = p.variants[0];
    this.lastFocus = document.activeElement;
    this.root.hidden = false;
    this.root.classList.remove('closing');
    this.watchViewport(true);
    document.documentElement.style.setProperty('overflow', 'hidden');
    this.q('.product-line').textContent = [p.name, formatPrice(p.price, p.currency)].filter(Boolean).join(' · ');
    this.cfg.emit('open', { productId: p.id });
    if (mode === 'camera') this.startCamera();
    else if (mode === 'photo') this.pickPhoto();
    else this.showScreen('intro');
    requestAnimationFrame(() => this.q<HTMLButtonElement>(mode ? '[data-act=close]' : '.screen[data-screen=intro] .btn.primary').focus());
  }

  close(): void {
    if (!this.isOpen) return;
    this.root.classList.add('closing');
    window.setTimeout(() => {
      this.root.hidden = true;
      this.root.classList.remove('closing');
    }, 200);
    this.teardown();
    this.watchViewport(false);
    document.documentElement.style.removeProperty('overflow');
    (this.lastFocus as HTMLElement | null)?.focus?.();
    this.cfg.emit('close');
  }

  private teardown(): void {
    this.engine?.dispose();
    this.engine = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video?.pause();
    this.video?.remove();
    this.video = null;
    this.stopHud();
    this.mode = null;
    this.analysis = null;
    this.calibration = null;
    this.sheetShown = false;
    this.q('.dock').hidden = true;
    this.q('.guide').hidden = true;
    this.q('.hint').hidden = true;
    this.q('.sheet-wrap').hidden = true;
    this.setTopActions(false);
  }

  // ---------------------------------------------------------------- wiring

  private bind(): void {
    this.root.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest<HTMLElement>('[data-act]');
      if (!btn) return;
      switch (btn.dataset.act) {
        case 'close':
          return this.close();
        case 'camera':
          return void this.startCamera();
        case 'photo':
          return this.pickPhoto();
        case 'retry':
          return void (this.lastError === 'noface' ? this.pickPhoto() : this.startCamera());
        case 'copy':
          navigator.clipboard?.writeText(location.href).then(() => this.toast(RU.errors.copied));
          return;
        case 'recal':
          return this.recalibrate();
        case 'sheet':
          return this.showSheet();
        case 'sheet-ok':
          this.q('.sheet-wrap').hidden = true;
          return;
        case 'share-log':
          return void this.shareLog();
        case 'shot':
          return void this.screenshot();
        case 'cart':
          return void this.addToCart();
        case 'frame':
          return void this.selectProduct(btn.dataset.id!);
        case 'variant':
          return void this.selectVariant(btn.dataset.id!);
        case 'frame-pick':
          this.q('.sheet-wrap').hidden = true;
          return void this.selectProduct(btn.dataset.id!);
      }
    });
    this.q<HTMLInputElement>('.strip-search').addEventListener('input', (e) => {
      this.dockQuery = (e.target as HTMLInputElement).value;
      this.renderStrip(true);
    });
    const hold = this.q<HTMLButtonElement>('[data-act=hold]');
    const setHidden = (h: boolean) => {
      if (!this.engine) return;
      this.engine.visibleGlasses = !h;
      this.engine.renderer.glassesHolder.visible = !h && !!this.calibration;
      hold.setAttribute('aria-pressed', String(h));
      this.photoKick?.();
    };
    hold.addEventListener('pointerdown', () => setHidden(true));
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) hold.addEventListener(ev, () => setHidden(false));
    this.q('.sheet-wrap').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) this.q('.sheet-wrap').hidden = true;
    });
    this.root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!this.q('.sheet-wrap').hidden) this.q('.sheet-wrap').hidden = true;
        else this.close();
      }
    });
    this.q<HTMLInputElement>('.file').addEventListener('change', (e) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      (e.target as HTMLInputElement).value = '';
      if (f) void this.startPhoto(f);
    });
  }

  private showScreen(name: 'intro' | 'loading' | 'error' | null): void {
    this.root.querySelectorAll<HTMLElement>('.screen').forEach((s) => (s.hidden = s.dataset.screen !== name));
  }

  private setLoading(step: keyof typeof RU.loadingSteps, frac: number): void {
    this.showScreen('loading');
    this.q('.loading-step').textContent = RU.loadingSteps[step];
    this.q<HTMLElement>('.bar i').style.width = `${Math.round(frac * 100)}%`;
  }

  private showError(kind: ErrorKind, err?: unknown): void {
    this.lastError = kind;
    const e = RU.errors[kind];
    this.q('.err-title').textContent = e.title;
    this.q('.err-text').textContent = e.text;
    this.q('[data-act=copy]').hidden = kind !== 'inapp';
    this.q('[data-act=retry]').hidden = kind === 'webgl' || kind === 'insecure' || kind === 'inapp';
    this.showScreen('error');
    this.cfg.emit('error', { code: kind, message: err instanceof Error ? err.message : undefined });
  }

  private toast(text: string): void {
    const t = this.q('.toast');
    t.textContent = text;
    t.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (t.hidden = true), 2200);
  }

  private setTopActions(on: boolean): void {
    this.q('[data-act=hold]').hidden = !on;
    this.q('[data-act=recal]').hidden = !on;
  }

  // ---------------------------------------------------------------- engine lifecycle

  private async loadCore(): Promise<CoreModule> {
    if (!this.core) this.core = await import('./core');
    this.core.setTextureBase(this.cfg.assetsBase);
    return this.core;
  }

  private async makeEngine(mode: Mode): Promise<TryOnEngine> {
    const core = await this.loadCore();
    this.setLoading('face', 0.55);
    const detector = await core.createMediaPipeDetector({
      wasmBaseUrl: `${this.cfg.assetsBase}mediapipe/wasm`,
      modelUrl: `${this.cfg.assetsBase}mediapipe/face_landmarker.task`,
      mode: mode === 'camera' ? 'VIDEO' : 'IMAGE',
    });
    this.engine?.dispose();
    const engine = new core.TryOnEngine({
      canvas: this.q<HTMLCanvasElement>('canvas.gl'),
      detector,
      tier: this.cfg.tier ?? guessTier(),
      hair: { wasmBaseUrl: `${this.cfg.assetsBase}mediapipe/wasm`, modelUrl: `${this.cfg.assetsBase}mediapipe/hair_segmenter.tflite` },
    });
    engine.on('calibration', (p, hint) => this.onCalibrationProgress(p, hint));
    engine.on('calibrated', (r) => this.onCalibrated(r));
    engine.on('state', (s) => this.onState(s));
    engine.on('fit', () => this.renderFitNote());
    engine.on('error', (e) => console.error('[eyewear-tryon]', e));
    this.engine = engine;
    return engine;
  }

  private async startCamera(): Promise<void> {
    const pre = cameraPrecheck();
    if (pre) return this.showError(pre);
    this.teardown();
    this.mode = 'camera';
    this.setLoading('camera', 0.1);
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } },
        audio: false,
      });
    } catch (err) {
      return this.showError(cameraErrorKind(err), err);
    }
    const video = document.createElement('video');
    video.playsInline = true;
    video.muted = true;
    video.autoplay = true;
    video.setAttribute('playsinline', '');
    video.className = 'camera-feed';
    video.srcObject = this.stream;
    // iOS Safari throttles <video> elements that are not in the document
    this.root.appendChild(video);
    this.video = video;
    try {
      await video.play();
      this.setLoading('engine', 0.3);
      const engine = await this.makeEngine('camera');
      if (this.mode !== 'camera') return; // closed meanwhile
      this.q('.stage').classList.add('mirror');
      engine.start(video);
      this.setLoading('frame', 0.85);
      await this.loadFrame();
      this.showScreen(null);
      this.q('.guide').hidden = false;
      this.setHint(RU.hints.searching);
      this.setTopActions(true);
      this.renderDock();
      this.q('.dock').hidden = false;
      this.cfg.emit('ready', { mode: 'camera' });
      this.startHud();
    } catch (err) {
      console.error('[eyewear-tryon]', err);
      this.showError('load', err);
    }
  }

  private pickPhoto(): void {
    this.q<HTMLInputElement>('.file').click();
  }

  private async startPhoto(file: File): Promise<void> {
    if (cameraPrecheck() === 'webgl') return this.showError('webgl');
    this.teardown();
    this.mode = 'photo';
    this.setLoading('engine', 0.2);
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
      // MediaPipe and WebGL both prefer a canvas source of bounded size
      const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      const engine = await this.makeEngine('photo');
      this.setLoading('frame', 0.85);
      await this.loadFrame();
      this.q('.stage').classList.remove('mirror');
      const found = await engine.runOnImage(canvas, { width: canvas.width, height: canvas.height });
      if (!found) return this.showError('noface');
      this.showScreen(null);
      this.setTopActions(true);
      this.q('[data-act=recal]').hidden = true;
      this.renderDock();
      this.q('.dock').hidden = false;
      this.cfg.emit('ready', { mode: 'photo' });
      // photos are static: re-render on demand only
      this.photoLoop();
    } catch (err) {
      console.error('[eyewear-tryon]', err);
      this.showError('load', err);
    }
  }

  private photoLoop(): void {
    let pending = false;
    const draw = () => {
      pending = false;
      this.engine?.renderer.render();
    };
    // a few frames while textures/env finish loading, then on every change
    const kick = () => {
      if (!pending) {
        pending = true;
        requestAnimationFrame(draw);
      }
    };
    for (let i = 0; i < 30; i++) setTimeout(kick, i * 100);
    this.photoKick = kick;
  }

  private photoKick: (() => void) | null = null;

  // ---------------------------------------------------------------- debug HUD (?ewt-debug)

  private hudTimer = 0;

  private debugEnabled(): boolean {
    try {
      return /[?&]ewt-debug\b/.test(location.search) || localStorage.getItem('ewtDebug') === '1';
    } catch {
      return false;
    }
  }

  /** ?ewt-debug=nohair,rec: A/B switches for phone tests */
  private debugFlags(): Set<string> {
    try {
      const v = new URLSearchParams(location.search).get('ewt-debug') ?? '';
      return new Set(v.split(',').map((x) => x.trim()).filter(Boolean));
    } catch {
      return new Set();
    }
  }

  private startHud(): void {
    if (!this.debugEnabled() || !this.engine) return;
    const flags = this.debugFlags();
    if (flags.has('nohair')) this.engine.disableHair();
    const hud = this.q('.hud');
    hud.hidden = false;
    const pre = hud.querySelector('pre')!;
    let frames = 0;
    let lastObs: { matrix: Float32Array } | null = null;
    const off = this.engine.on('frame', (obs) => {
      frames++;
      lastObs = obs;
    });
    const t0 = performance.now();
    let lastFrames = 0;
    let lastT = t0;
    const settings = this.stream?.getVideoTracks()[0]?.getSettings() ?? {};
    this.hudTimer = window.setInterval(() => {
      const e = this.engine;
      if (!e) return;
      const now = performance.now();
      const fps = ((frames - lastFrames) * 1000) / (now - lastT);
      lastFrames = frames;
      lastT = now;
      const st = e.stats;
      const yaw = lastObs ? this.core?.poseYawPitch(lastObs.matrix) : null;
      const sn = e.statsSnapshot();
      pre.textContent = [
        `fps ${fps.toFixed(1)}  cam ${sn.camFps} fps (${settings.width}x${settings.height}@${settings.frameRate ?? '?'})`,
        `work p50 ${sn.procMsP50} p95 ${sn.procMsP95} ms of ${sn.cameraFrameMs}  detect ${sn.detectMsP50}`,
        `draw ${sn.drawMs} render ${sn.renderMs} ms  dropped ${st.droppedFrames}`,
        `hair ${sn.hairMode} seg ${sn.hairSegMs} main ${sn.hairMainMs} ms`,
        `${st.delegate} tier ${sn.tier} grain ${sn.grain255}`,
        `canvas ${sn.canvas[0]}x${sn.canvas[1]} dpr ${devicePixelRatio}`,
        yaw ? `yaw ${yaw[0].toFixed(0)}° pitch ${yaw[1].toFixed(0)}°` : 'no face',
      ].join('\n');
    }, 250);
    this.hudOff = off;
  }

  private hudOff: (() => void) | null = null;

  private stopHud(): void {
    clearInterval(this.hudTimer);
    this.hudOff?.();
    this.hudOff = null;
    this.q('.hud').hidden = true;
  }

  private async shareLog(): Promise<void> {
    if (!this.engine) return;
    const settings = this.stream?.getVideoTracks()[0]?.getSettings() ?? {};
    const json = this.engine.exportTelemetry({ camera: settings, product: this.product.id, flags: [...this.debugFlags()] });
    const file = new File([json], `eyewear-telemetry-${Date.now()}.json`, { type: 'application/json' });
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
    if (nav.canShare?.({ files: [file] })) {
      try {
        await nav.share({ files: [file] });
        return;
      } catch {
        /* cancelled */
      }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
  }

  private recalibrate(): void {
    if (!this.engine || this.mode !== 'camera') return;
    this.calibration = null;
    this.analysis = null;
    this.engine.recalibrate();
    this.q('.guide').hidden = false;
    this.setGuideProgress(0);
    this.setHint(RU.hints.searching);
    this.renderDock();
  }

  private setHint(text: string | null): void {
    const h = this.q('.hint');
    h.hidden = !text;
    if (text) h.textContent = text;
  }

  private setGuideProgress(p: number): void {
    this.q<SVGElement>('.guide .progress').style.strokeDasharray = `${Math.round(p * 100)} 100`;
  }

  private onCalibrationProgress(p: number, hint: GateFailure): void {
    this.setGuideProgress(p);
    this.setHint(RU.hints[hint === 'none' ? 'none' : hint]);
  }

  private onCalibrated(r: CalibrationResult): void {
    this.calibration = r;
    this.setGuideProgress(1);
    this.setHint(RU.hints.done);
    navigator.vibrate?.(12);
    window.setTimeout(() => {
      this.q('.guide').hidden = true;
      if (this.calibration) this.setHint(null);
    }, 450);
    void this.analyze(r);
  }

  private onState(s: string): void {
    clearTimeout(this.lostTimer);
    if (s === 'searching' && this.calibration) {
      this.lostTimer = window.setTimeout(() => this.setHint(RU.lost), 600);
    } else if (s === 'tracking' && this.calibration) {
      this.setHint(null);
    }
  }

  private async analyze(r: CalibrationResult): Promise<void> {
    const core = await this.loadCore();
    this.analysis = core.analyzeFace(r.headMm, r.cameraDistanceMm);
    this.cfg.emit('faceShape', {
      shape: this.analysis.shape.primary,
      secondary: this.analysis.shape.between ? this.analysis.shape.secondary : null,
      probabilities: this.analysis.shape.probabilities,
    });
    this.cfg.emit('sizeRecommendation', { ...this.analysis.size, approximate: r.usedFallbackScale });
    this.renderDock();
    if (!this.sheetShown) {
      this.sheetShown = true;
      window.setTimeout(() => this.showSheet(), 500);
    }
  }

  // ---------------------------------------------------------------- products

  private async loadFrame(): Promise<void> {
    if (!this.engine) return;
    const req = ++this.frameReq;
    const url = modelUrl(this.product, this.cfg.assetsBase);
    try {
      await this.engine.setFrame(url, variantLook(this.variant));
    } catch (err) {
      if (req === this.frameReq) throw err;
    }
    this.photoKick?.();
  }

  private async selectProduct(id: string): Promise<void> {
    const p = this.cfg.catalog.find((x) => x.id === id);
    if (!p || p === this.product) return;
    this.product = p;
    this.variant = p.variants[0];
    this.renderDock();
    this.cfg.emit('productChange', { productId: p.id, variantId: this.variant.id });
    await this.loadFrame();
  }

  private async selectVariant(id: string): Promise<void> {
    const v = this.product.variants.find((x) => x.id === id);
    if (!v || v === this.variant) return;
    this.variant = v;
    this.renderDock();
    this.cfg.emit('productChange', { productId: this.product.id, variantId: v.id });
    await this.loadFrame();
  }

  private ranked(): string[] {
    if (!this.analysis || !this.core) return [];
    return this.core
      .rankFrames(
        this.analysis.shape,
        this.calibration?.usedFallbackScale ? null : this.analysis.size,
        this.cfg.catalog.map((p) => ({
          id: p.id,
          shape: p.shape,
          totalWidth: p.size?.totalWidth,
          lensWidth: p.size?.lensWidth,
          bridge: p.size?.bridge,
        })),
      )
      .map((r) => r.frame.id);
  }

  private fitIds(): Set<string> {
    const n = Math.max(1, Math.min(3, Math.round(this.cfg.catalog.length / 3)));
    return new Set(this.ranked().slice(0, n));
  }

  /** "Shown in your size": the frame is scaled to the face, so name the product's real width. */
  private renderFitNote(): void {
    const note = this.q('.fit-note');
    const fit = this.engine?.sizeFit;
    const sz = this.product.size;
    const product = sz?.totalWidth ?? (sz && this.core ? this.core.estimateTotalWidth(sz.lensWidth, sz.bridge) : fit?.modelWidthMm);
    if (!fit || !product || this.calibration?.usedFallbackScale) {
      note.hidden = true;
      return;
    }
    const shown = Math.round(fit.shownWidthMm);
    const real = Math.round(product);
    note.hidden = Math.abs(real - shown) < 3;
    note.textContent = note.hidden ? '' : RU.fitNote(shown, real);
  }

  /** frames rendered in the strip so far; the rest are appended as the strip scrolls (big catalogues) */
  private dockShown = 0;
  private dockQuery = '';
  private dockObserver: IntersectionObserver | null = null;

  /** frames that suit the face first, then the catalogue order (stable: tapping a frame doesn't reorder); filtered by the search */
  private dockOrder(): Product[] {
    const fits = this.fitIds();
    const q = this.dockQuery.trim().toLowerCase();
    const all = q ? this.cfg.catalog.filter((p) => p.name.toLowerCase().includes(q)) : this.cfg.catalog;
    const rank = (p: Product) => (fits.has(p.id) ? 0 : 1);
    return all.map((p, i) => [p, i] as const).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([p]) => p);
  }

  private frameButton(p: Product, fits: Set<string>): string {
    return `<button class="frame" data-act="frame" data-id="${esc(p.id)}" aria-pressed="${p.id === this.product.id}">
          ${fits.has(p.id) ? `<span class="fit">${RU.fit}</span>` : ''}
          <img src="${esc(thumbUrl(p, this.cfg.assetsBase))}" alt="" loading="lazy" decoding="async" />
          <span class="name">${esc(p.name)}</span>
        </button>`;
  }

  /** Strip of frames, rendered in chunks: thousands of buttons with images at once are too heavy for a phone. */
  private renderStrip(reset = false): void {
    const CHUNK = 40;
    const strip = this.q('.strip');
    const search = this.q<HTMLInputElement>('.strip-search');
    search.hidden = this.cfg.catalog.length <= 24;
    const order = this.dockOrder();
    const fits = this.fitIds();
    // the selected frame must be in the rendered part, even when it sits deep in the catalogue
    const selected = order.findIndex((p) => p.id === this.product.id) + 1;
    this.dockShown = Math.min(order.length, Math.max(reset ? CHUNK : Math.max(CHUNK, this.dockShown), selected));
    strip.innerHTML =
      order.slice(0, this.dockShown).map((p) => this.frameButton(p, fits)).join('') +
      (this.dockShown < order.length ? '<span class="strip-more" aria-hidden="true"></span>' : '') +
      (order.length ? '' : `<span class="strip-empty">${RU.searchEmpty}</span>`);
    const more = strip.querySelector('.strip-more');
    this.dockObserver?.disconnect();
    if (more && 'IntersectionObserver' in window) {
      this.dockObserver = new IntersectionObserver((entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        this.dockObserver?.disconnect();
        const next = order.slice(this.dockShown, this.dockShown + CHUNK);
        this.dockShown += next.length;
        more.insertAdjacentHTML('beforebegin', next.map((p) => this.frameButton(p, fits)).join(''));
        if (this.dockShown >= order.length) more.remove();
        else this.dockObserver?.observe(more);
      }, { rootMargin: '0px 400px 400px 0px' });
      this.dockObserver.observe(more);
    }
  }

  private renderDock(): void {
    this.renderStrip();
    const v = this.q('.variants');
    v.innerHTML =
      this.product.variants
        .map(
          (x) =>
            `<button class="swatch" data-act="variant" data-id="${esc(x.id)}" aria-pressed="${x.id === this.variant.id}" aria-label="${esc(x.name)}" style="background:${esc(x.swatch)}"></button>`,
        )
        .join('') + `<span class="variant-name">${esc(this.variant.name)}</span>`;
    const price = formatPrice(this.product.price, this.product.currency);
    this.q('[data-act=cart]').textContent = price ? `${RU.addToCart} · ${price}` : RU.addToCart;
    // base shape: the shape is approximate; rebuilt from a 3/4 photo: close, said softly; exact: no note
    const note = this.q('.disclaimer:not(.fit-note)');
    const base = this.product.approximateModel ? RU.approxModel : this.product.modelSource === 'reconstructed' ? RU.approxPhoto : '';
    // see-through acetate renders worst of all: say so even when the outline is exact
    const text = this.product.difficulty === 'transparent' ? [base, RU.transparentNote].filter(Boolean).join(' ') : base;
    note.textContent = text;
    note.hidden = !text;
    this.renderFitNote();

    const chip = this.q('[data-act=sheet]');
    const sizeNote = this.q('.size-note');
    if (this.analysis && this.core) {
      const s = this.analysis.shape;
      const names = this.core.FACE_SHAPE_RU;
      chip.hidden = false;
      this.q('.face-label').textContent = `${RU.facePrefix}: ${names[s.primary].name}${s.between ? ' / ' + names[s.secondary].name : ''}`;
      sizeNote.textContent = this.calibration?.usedFallbackScale ? '' : RU.sizeNote(this.analysis.size.frameWidth, this.analysis.size.bucket);
    } else {
      chip.hidden = true;
      sizeNote.textContent = '';
    }
    // keep the selected frame visible in the strip
    this.q('.strip').querySelector<HTMLElement>('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  private showSheet(): void {
    if (!this.analysis || !this.core) return;
    const a = this.analysis;
    const names = this.core.FACE_SHAPE_RU;
    const s = a.shape;
    const top = Object.entries(s.probabilities)
      .sort((x, y) => y[1] - x[1])
      .slice(0, 3);
    const fallback = this.calibration?.usedFallbackScale;
    const best = this.ranked()
      .slice(0, 4)
      .map((id) => this.cfg.catalog.find((p) => p.id === id)!)
      .filter(Boolean);
    this.q('.sheet-body').innerHTML = `
      <section>
        <h3>${RU.sheet.faceTitle}</h3>
        <div class="big">${cap(names[s.primary].name)}</div>
        ${s.between ? `<p class="muted">${RU.sheet.between(names[s.primary].name, names[s.secondary].name)}</p>` : ''}
        <p>${names[s.primary].about} ${names[s.primary].advice}</p>
        <div class="dist">${top
          .map(([k, p]) => `<div><span>${cap(names[k as keyof typeof names].name)}</span><b><i style="width:${Math.round(p * 100)}%"></i></b><span>${Math.round(p * 100)}%</span></div>`)
          .join('')}</div>
        <p class="muted">${RU.sheet.honest}</p>
      </section>
      <section>
        <h3>${RU.sheet.sizeTitle}</h3>
        ${
          fallback
            ? `<p class="muted">${RU.sheet.scaleFallback}</p>`
            : `<dl class="facts">
          <div><dt>${RU.sheet.frameWidth}</dt><dd>≈ ${a.size.frameWidth} мм · ${a.size.bucket}</dd></div>
          <div><dt>${RU.sheet.lensWidth}</dt><dd>${a.size.lensWidthRange.join('–')} мм</dd></div>
          <div><dt>${RU.sheet.bridge}</dt><dd>${a.size.bridgeRange.join('–')} мм</dd></div>
          <div><dt>${RU.sheet.temple}</dt><dd>${a.size.templeLength} мм</dd></div>
          <div><dt>${RU.sheet.pd}</dt><dd>≈ ${a.size.pdFar} мм</dd></div>
        </dl>
        <p class="muted">${RU.sheet.pdNote}</p>`
        }
      </section>
      ${
        best.length
          ? `<section><h3>${RU.sheet.shapesTitle}</h3><div class="chips">${best
              .map((p) => `<button class="chip" data-act="frame-pick" data-id="${esc(p.id)}">${esc(p.name)}</button>`)
              .join('')}</div></section>`
          : ''
      }`;
    this.q('.sheet-wrap').hidden = false;
    this.q('.sheet').scrollTop = 0;
    requestAnimationFrame(() => this.q<HTMLButtonElement>('[data-act=sheet-ok]').focus({ preventScroll: true }));
  }

  // ---------------------------------------------------------------- actions

  private async screenshot(): Promise<void> {
    if (!this.engine) return;
    const blob = await this.engine.screenshot(this.mode === 'camera');
    const file = new File([blob], `primerka-${this.product.id}.jpg`, { type: 'image/jpeg' });
    this.cfg.emit('screenshot', { productId: this.product.id, variantId: this.variant.id });
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
    if (nav.canShare?.({ files: [file] })) {
      try {
        await nav.share({ files: [file], title: this.product.name });
        return;
      } catch {
        /* user cancelled: fall through to download */
      }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    this.toast(RU.saved);
  }

  private async addToCart(): Promise<void> {
    const detail = { productId: this.product.id, variantId: this.variant.id, product: this.product };
    this.cfg.emit('addToCart', { productId: detail.productId, variantId: detail.variantId });
    const btn = this.q<HTMLButtonElement>('[data-act=cart]');
    if (this.cfg.onAddToCart) {
      btn.disabled = true;
      try {
        await this.cfg.onAddToCart(detail);
        this.toast(RU.addedToCart);
      } catch (err) {
        console.error('[eyewear-tryon] addToCart failed', err);
      } finally {
        btn.disabled = false;
      }
    } else if (this.product.url) {
      window.location.href = this.product.url;
    }
  }
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
