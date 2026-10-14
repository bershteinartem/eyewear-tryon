// Renders catalogue frames the way the try-on shows them (runtime materials, photo colour and texture),
// front view on a transparent background. Driven by scripts/render-thumbs.mjs:
//   window.renderThumb(product) -> PNG data URL
import {
  Box3,
  type Object3D,
  DirectionalLight,
  HemisphereLight,
  NeutralToneMapping,
  OrthographicCamera,
  PMREMGenerator,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { loadGlasses } from '../src/core/render/glassesModel';
import { setTextureBase } from '../src/core/render/materials';
import { variantLook } from '../src/widget/catalog';
import type { Product } from '../src/widget/catalog';

const canvas = document.getElementById('c') as HTMLCanvasElement;
const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.outputColorSpace = SRGBColorSpace;
renderer.toneMapping = NeutralToneMapping;
renderer.setClearColor(0xffffff, 0);
const scene = new Scene();
scene.environment = new PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.03).texture;
scene.environmentIntensity = 0.9;
scene.add(new HemisphereLight(0xffffff, 0x8a7a6a, 0.35));
const key = new DirectionalLight(0xffffff, 1.6);
key.position.copy(new Vector3(-0.2, 0.45, 0.87).multiplyScalar(0.3));
scene.add(key);
setTextureBase('/');

// front view, 3 degrees from above, like the generator's thumbnails
const cam = new OrthographicCamera(-0.079, 0.079, 0.0307, -0.0307, 0.01, 2);
cam.position.set(0, 0.5 * Math.sin((3 * Math.PI) / 180), 0.5 * Math.cos((3 * Math.PI) / 180));
cam.lookAt(0, 0, 0);

/** shared and photo textures load asynchronously: wait until every map has its image */
async function texturesLoaded(root: Object3D): Promise<void> {
  for (let i = 0; i < 100; i++) {
    let pending = false;
    root.traverse((o) => {
      const mat = (o as unknown as { material?: { map?: { image?: { complete?: boolean; width?: number } } | null } }).material;
      const img = mat?.map?.image;
      if (mat?.map && (!img || img.complete === false || !img.width)) pending = true;
    });
    if (!pending) return;
    await new Promise((r) => setTimeout(r, 30));
  }
}

async function renderThumb(p: Product): Promise<string> {
  const v = p.variants[0];
  const model = await loadGlasses(p.model!, variantLook(v), 'high');
  // fold the temples back so the front reads clearly
  const box = new Box3().setFromObject(model.root.getObjectByName('frame_front') ?? model.root);
  const c = box.getCenter(new Vector3());
  model.root.position.set(-c.x, -c.y, 0);
  scene.add(model.root);
  await texturesLoaded(model.root);
  renderer.render(scene, cam);
  const url = canvas.toDataURL('image/png');
  scene.remove(model.root);
  model.root.traverse((o) => {
    const m = o as unknown as { isMesh?: boolean; geometry?: { dispose(): void }; material?: { dispose(): void } };
    if (m.isMesh) m.material?.dispose();
  });
  return url;
}

/**
 * Frame colour as rendered, measured like generator/photo/extract.rim_colour measures a photo: lenses
 * hidden, opaque frame pixels, median of the darker half (edges and glints only ever lighten).
 */
function measureRendered(): string {
  const gl = renderer.getContext();
  const w = canvas.width;
  const h = canvas.height;
  const px = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const rows: [number, number, number, number][] = [];
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    if (a < 250) continue;
    rows.push([0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2], px[i], px[i + 1], px[i + 2]]);
  }
  if (!rows.length) return '#000000';
  rows.sort((p, q) => p[0] - q[0]);
  const dark = rows.slice(0, Math.max(1, rows.length >> 1));
  const med = (j: number) => dark.map((r) => r[j]).sort((p, q) => p - q)[dark.length >> 1];
  return '#' + [1, 2, 3].map((j) => med(j).toString(16).padStart(2, '0')).join('');
}

/** Rendered frame colour for each front colour on one model and finish preset (colour calibration). */
async function swatches(modelUrl: string, front: string, colours: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const c of colours) {
    const look = { front, temples: front, frontColor: c, metal: front.startsWith('metal') ? front : undefined } as never;
    const model = await loadGlasses(modelUrl, look, 'high');
    model.root.traverse((o) => {
      if (/^lens|^temple|^pads|^pad_arms/.test(o.name)) o.visible = false;
    });
    const box = new Box3().setFromObject(model.root.getObjectByName('frame_front') ?? model.root);
    const ctr = box.getCenter(new Vector3());
    model.root.position.set(-ctr.x, -ctr.y, 0);
    scene.add(model.root);
    renderer.render(scene, cam);
    out.push(measureRendered());
    scene.remove(model.root);
  }
  return out;
}

/** Rendered colour of a catalogue product (lenses and temples hidden). */
async function measureProduct(p: Product): Promise<string> {
  const model = await loadGlasses(p.model!, variantLook(p.variants[0]), 'high');
  model.root.traverse((o) => {
    if (/^lens|^temple|^pads|^pad_arms/.test(o.name)) o.visible = false;
  });
  const box = new Box3().setFromObject(model.root.getObjectByName('frame_front') ?? model.root);
  const ctr = box.getCenter(new Vector3());
  model.root.position.set(-ctr.x, -ctr.y, 0);
  scene.add(model.root);
  await texturesLoaded(model.root);
  renderer.render(scene, cam);
  const c = measureRendered();
  scene.remove(model.root);
  return c;
}

Object.assign(window, { renderThumb, swatches, measureProduct });
(window as unknown as { thumbsReady: boolean }).thumbsReady = true;
