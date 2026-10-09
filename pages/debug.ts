import { Mesh, MeshBasicMaterial } from 'three';
import { TryOnEngine } from '../src/core/engine';
import { createMediaPipeDetector } from '../src/core/tracking/detector';
import { FINISHES, setTextureBase, type FinishPreset, type LensPreset } from '../src/core/render/materials';
import { analyzeFace, FACE_SHAPE_RU, FRAME_SHAPE_RU, FRAME_SHAPES } from '../src/core/faceShape';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const stage = $('stage');
const glCanvas = $<HTMLCanvasElement>('gl');
const overlay = $<HTMLCanvasElement>('overlay');
const statsEl = $('stats');
const faceEl = $('face');
const params = new URLSearchParams(location.search);
const base = import.meta.env.BASE_URL;
setTextureBase(base);

const shapeSel = $<HTMLSelectElement>('shape');
const finishSel = $<HTMLSelectElement>('finish');
const lensSel = $<HTMLSelectElement>('lens');
for (const s of FRAME_SHAPES) shapeSel.add(new Option(FRAME_SHAPE_RU[s], s));
finishSel.add(new Option('цвет из модели', ''));
for (const f of Object.keys(FINISHES)) finishSel.add(new Option(f, f));
for (const l of ['clear', 'blue_light', 'sun_gray_gradient', 'sun_brown_gradient']) lensSel.add(new Option(l, l));
shapeSel.value = params.get('shape') ?? 'rectangle';

let engine: TryOnEngine | null = null;
let lastObs: Parameters<Parameters<TryOnEngine['on']>[1]>[0] | null = null;

async function makeEngine(mode: 'VIDEO' | 'IMAGE') {
  engine?.dispose();
  const detector = await createMediaPipeDetector({
    wasmBaseUrl: `${base}mediapipe/wasm`,
    modelUrl: `${base}mediapipe/face_landmarker.task`,
    mode,
    preferGpu: params.get('cpu') === null,
  });
  const e = new TryOnEngine({ canvas: glCanvas, detector, tier: params.get('tier') === 'low' ? 'low' : 'high' });
  e.on('frame', (obs, st) => {
    lastObs = obs as never;
    const c = e.calibrationResult;
    const f = e.fit;
    statsEl.textContent = [
      `fps ${st.fps.toFixed(0)}  detect ${st.detectMs.toFixed(1)}ms  render ${st.renderMs.toFixed(1)}ms`,
      `delegate ${st.delegate}  face ${obs ? 'yes' : 'no'}`,
      c ? `k ${c.k.toFixed(3)}  conf ${c.confidence.toFixed(2)}  n ${c.samples}  spread ${(c.spread * 100).toFixed(1)}%` : 'калибровка…',
      c ? `distance ${c.cameraDistanceMm.toFixed(0)}mm${c.usedFallbackScale ? '  (fallback scale)' : ''}` : '',
      f ? `vertex ${f.vertexDistanceMm.toFixed(1)}mm  panto ${f.totalPantoDeg.toFixed(1)}°  splay L ${f.splayDegL.toFixed(1)}° R ${f.splayDegR.toFixed(1)}°  pads ${f.padsOnSkin ? 'on skin' : 'FLOATING'}` : '',
    ].join('\n');
    drawOverlay();
  });
  e.on('calibration', (p, hint) => (statsEl.textContent = `калибровка ${(p * 100).toFixed(0)}%  ${hint !== 'none' ? 'подсказка: ' + hint : ''}`));
  e.on('calibrated', (r) => {
    const a = analyzeFace(r.headMm, r.cameraDistanceMm);
    const m = a.measurements;
    const probs = Object.entries(a.shape.probabilities)
      .sort((x, y) => y[1] - x[1])
      .map(([s, p]) => `${FACE_SHAPE_RU[s as keyof typeof FACE_SHAPE_RU].name} ${(p * 100).toFixed(0)}%`)
      .join(', ');
    faceEl.textContent = [
      `форма: ${FACE_SHAPE_RU[a.shape.primary].name}${a.shape.between ? ' / ' + FACE_SHAPE_RU[a.shape.secondary].name : ''}  (уверенность ${(a.shape.confidence * 100).toFixed(0)}%)`,
      probs,
      `скулы ${m.cheekWidth.toFixed(0)}  лоб ${m.foreheadWidth.toFixed(0)}  челюсть ${m.jawWidth.toFixed(0)}  длина ${m.faceLength.toFixed(0)}  угол ${m.jawAngle.toFixed(0)}°`,
      `виски ${m.templeWidth.toFixed(0)} мм → оправа ~${a.size.frameWidth} мм (${a.size.bucket}), линза ${a.size.lensWidthRange.join('–')}, мост ${a.size.bridgeRange.join('–')}, заушник ${a.size.templeLength}`,
      `PD ≈ ${a.size.pdFar} мм (ориентир)`,
      `формы: ${a.topShapes.slice(0, 4).map((x) => FRAME_SHAPE_RU[x.shape]).join(', ')}`,
    ].join('\n');
  });
  e.on('error', (err) => console.error(err));
  engine = e;
  await loadFrame();
  return e;
}

async function loadFrame() {
  if (!engine) return;
  const finish = finishSel.value as FinishPreset | '';
  await engine.setFrame(`${base}models/${shapeSel.value}.glb`, {
    ...(finish ? { front: finish, temples: finish } : {}),
    lens: lensSel.value as LensPreset,
  });
  applyDebug();
}

function applyDebug() {
  if (!engine) return;
  engine.visibleGlasses = $<HTMLInputElement>('dbgGlasses').checked;
  const show = $<HTMLInputElement>('dbgOcc').checked;
  engine.occluderGroup?.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    const mat = m.material as MeshBasicMaterial;
    mat.colorWrite = true;
    mat.wireframe = show;
    mat.color?.set(0x33ccff);
    mat.colorWrite = show;
  });
}

function drawOverlay() {
  const show = $<HTMLInputElement>('dbgLm').checked;
  const r = stage.getBoundingClientRect();
  overlay.width = r.width * devicePixelRatio;
  overlay.height = r.height * devicePixelRatio;
  const ctx = overlay.getContext('2d')!;
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  if (!show || !lastObs || !engine) return;
  const obs = lastObs as unknown as { landmarks: Float32Array; frame: { width: number; height: number } };
  const scale = Math.max(r.width / obs.frame.width, r.height / obs.frame.height);
  const w = obs.frame.width * scale;
  const h = obs.frame.height * scale;
  const ox = (r.width - w) / 2;
  const oy = (r.height - h) / 2;
  ctx.scale(devicePixelRatio, devicePixelRatio);
  ctx.fillStyle = '#7f7';
  for (let i = 0; i < obs.landmarks.length / 3; i++) {
    const x = ox + obs.landmarks[i * 3] * w;
    const y = oy + obs.landmarks[i * 3 + 1] * h;
    ctx.fillRect(x - 0.8, y - 0.8, 1.6, 1.6);
  }
}

$('cam').onclick = async () => {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    audio: false,
  });
  const video = Object.assign(document.createElement('video'), { srcObject: stream, playsInline: true, muted: true });
  await video.play();
  const e = await makeEngine('VIDEO');
  e.start(video);
};

async function runImage(url: string) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = url;
  await img.decode();
  const e = await makeEngine('IMAGE');
  stage.classList.remove('mirror');
  $<HTMLInputElement>('mirror').checked = false;
  const ok = await e.runOnImage(img, { width: img.naturalWidth, height: img.naturalHeight });
  statsEl.textContent = ok ? statsEl.textContent : 'Лицо не найдено';
  (window as unknown as { __tryon: unknown }).__tryon = { engine: e, ok };
  const rerender = () => {
    e.renderer.render();
    requestAnimationFrame(rerender);
  };
  rerender();
}

$<HTMLInputElement>('file').onchange = (ev) => {
  const f = (ev.target as HTMLInputElement).files?.[0];
  if (f) runImage(URL.createObjectURL(f));
};
$<HTMLInputElement>('mirror').onchange = (ev) => stage.classList.toggle('mirror', (ev.target as HTMLInputElement).checked);
shapeSel.onchange = finishSel.onchange = lensSel.onchange = () => loadFrame();
$('dbgOcc').onchange = $('dbgGlasses').onchange = () => applyDebug();
$('recal').onclick = () => engine?.recalibrate();
$('shot').onclick = async () => {
  if (!engine) return;
  const blob = await engine.screenshot($<HTMLInputElement>('mirror').checked);
  window.open(URL.createObjectURL(blob));
};

if (params.get('img')) runImage(params.get('img')!);
