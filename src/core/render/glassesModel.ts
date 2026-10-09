import { Box3, Vector3, type Group, type Object3D } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { FrameFitMeta, GlassesFit } from '../fitting/fit';
import { applyLook, type FrameLook, type QualityTier } from './materials';
import { attachTempleBend, setBend, type BendUniforms } from './templeBend';
import type { HairUniforms } from '../tracking/hairMask';

export interface GlassesModel {
  root: Group;
  meta: FrameFitMeta;
  hingeL: Object3D | null;
  hingeR: Object3D | null;
  url: string;
  bendL: BendUniforms[];
  bendR: BendUniforms[];
  /** total front width as built (end piece to end piece), mm */
  frontWidthMm: number;
}

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
const cache = new Map<string, Promise<{ scene: Group; meta: FrameFitMeta }>>();

function loadRaw(url: string) {
  let p = cache.get(url);
  if (!p) {
    p = loader.loadAsync(url).then((gltf) => {
      const root = gltf.scene.getObjectByName('eyewear') ?? gltf.scene;
      const raw = (root.userData?.fit_json as string) ?? '';
      if (!raw) throw new Error(`eyewear-tryon: ${url} has no fit metadata (fit_json extras)`);
      return { scene: gltf.scene, meta: JSON.parse(raw) as FrameFitMeta };
    });
    cache.set(url, p);
    p.catch(() => cache.delete(url));
  }
  return p;
}

export async function loadGlasses(url: string, look: Partial<FrameLook>, tier: QualityTier, hair?: HairUniforms): Promise<GlassesModel> {
  const { scene, meta } = await loadRaw(url);
  const root = scene.clone(true) as Group;
  // materials are shared by clone(); applyLook replaces them per instance
  root.traverse((o) => {
    const m = o as unknown as { isMesh?: boolean; material?: { clone(): unknown } };
    if (m.isMesh && m.material) m.material = m.material.clone() as never;
  });
  applyLook(root, look, tier);
  const hingeL = root.getObjectByName('hinge_L') ?? null;
  const hingeR = root.getObjectByName('hinge_R') ?? null;
  // straight temples from the generator are bent at the wearer's ear at fit time
  const straight = (meta as { templeStraight?: boolean }).templeStraight === true;
  root.updateMatrixWorld(true);
  const front = root.getObjectByName('frame_front');
  const box = new Box3().setFromObject(front ?? root);
  const frontWidthMm = (box.max.x - box.min.x) * 1000;
  return {
    root,
    meta,
    hingeL,
    hingeR,
    url,
    bendL: straight ? attachTempleBend(hingeL, hair) : [],
    bendR: straight ? attachTempleBend(hingeR, hair) : [],
    frontWidthMm,
  };
}

/**
 * Applies a solved fit: holder lives in head-local metres. `scale` shows the frame in the
 * wearer's size (front width and height; depth and temples keep their length); the fit must have
 * been solved with the same scale (see scaleMeta).
 */
export function applyFit(model: GlassesModel, holder: Object3D, fit: GlassesFit, scale = 1): void {
  holder.position.set(fit.position[0] / 1000, fit.position[1] / 1000, fit.position[2] / 1000);
  holder.rotation.set(fit.pitch, 0, 0);
  model.root.scale.set(scale, scale, 1);
  if (model.hingeL) model.hingeL.quaternion.set(...fit.hingeQuatL);
  if (model.hingeR) model.hingeR.quaternion.set(...fit.hingeQuatR);
  const p = (model.meta.pantoDeg * Math.PI) / 180;
  const axis = new Vector3(0, -Math.sin(p), -Math.cos(p));
  const angle = (38 * Math.PI) / 180;
  // temples run along depth, which the size scale leaves alone: hinge-space lengths stay in metres
  setBend(model.bendL, fit.bendL / 1000, angle, axis);
  setBend(model.bendR, fit.bendR / 1000, angle, axis);
}
