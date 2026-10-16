import {
  Color,
  RepeatWrapping,
  SRGBColorSpace,
  TextureLoader,
  CustomBlending,
  MeshPhysicalMaterial,
  OneFactor,
  OneMinusSrcAlphaFactor,
  type Material,
  type Mesh,
  type Object3D,
  type Texture,
} from 'three';

export type QualityTier = 'high' | 'low';

export type FinishPreset =
  | 'acetate_black'
  | 'acetate_tortoise'
  | 'acetate_havana'
  | 'acetate_honey'
  | 'acetate_crystal'
  | 'acetate_tint'
  | 'acetate_burgundy'
  | 'acetate_navy'
  | 'metal_gold'
  | 'metal_silver'
  | 'metal_gunmetal'
  | 'metal_rose'
  | 'metal_black';

export type LensPreset = 'clear' | 'sun_gray_gradient' | 'sun_brown_gradient' | 'sun_green' | 'blue_light';

interface FinishDef {
  color: string;
  metal?: boolean;
  roughness: number;
  transmission?: number;
  attenuation?: string;
  /** shared photo texture from textures/<name>.jpg */
  texture?: 'tortoise' | 'havana';
  /** matte finish: no clear coat */
  matte?: boolean;
}

export const FINISHES: Record<FinishPreset, FinishDef> = {
  acetate_black: { color: '#0a0a0b', roughness: 0.1 },
  acetate_tortoise: { color: '#e2d8cf', roughness: 0.1, texture: 'tortoise' },
  acetate_havana: { color: '#e6ddd4', roughness: 0.1, texture: 'havana' },
  acetate_honey: { color: '#c9792c', roughness: 0.07, transmission: 0.55, attenuation: '#b8641c' },
  acetate_crystal: { color: '#f2f0ea', roughness: 0.04, transmission: 0.92, attenuation: '#e8e2d2' },
  // coloured see-through acetate: the variant colour is both the surface and the attenuation tint
  acetate_tint: { color: '#9fb2c4', roughness: 0.05, transmission: 0.6, attenuation: '#9fb2c4' },
  acetate_burgundy: { color: '#4a0d14', roughness: 0.1, transmission: 0.25, attenuation: '#5a0b14' },
  // matte navy injected acetate (Ray-Ban RB 7235 class): rough, almost no clear coat
  acetate_navy: { color: '#232a3e', roughness: 0.45, matte: true },
  metal_gold: { color: '#ffe39e', metal: true, roughness: 0.22 },
  metal_silver: { color: '#f5f4f1', metal: true, roughness: 0.2 },
  metal_gunmetal: { color: '#4a4b4f', metal: true, roughness: 0.24 },
  metal_rose: { color: '#f5d4c2', metal: true, roughness: 0.22 },
  metal_black: { color: '#1c1c1f', metal: true, roughness: 0.32 },
};

/**
 * Camera grain shared by every glasses material. The engine measures the sensor/compression noise
 * on the cheeks and sets uGrain (std-dev in display sRGB units); without it the frame looks cleaner
 * than the video around it, which reads as "pasted on". uGrainSeed changes every frame.
 */
export const GRAIN = { uGrain: { value: 0 }, uGrainSeed: { value: 0 } };

const GRAIN_HEADER = /* glsl */ `
uniform float uGrain;
uniform float uGrainSeed;
float ewtHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
`;

// triangular noise (sum of two uniforms, std 0.408) scaled to std = uGrain, weighted by coverage so
// a clear lens adds no grain over the video that already has its own
const GRAIN_APPLY = /* glsl */ `
  {
    vec2 gp = gl_FragCoord.xy + uGrainSeed * vec2(97.13, 61.71);
    float gn = ewtHash(gp) + ewtHash(gp.yx * 1.37 + 11.0) - 1.0;
    gl_FragColor.rgb += gn * 2.449 * uGrain * gl_FragColor.a;
  }
`;

function addGrain(m: Material): void {
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = (shader, renderer) => {
    prev?.call(m, shader, renderer);
    Object.assign(shader.uniforms, GRAIN);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${GRAIN_HEADER}`)
      .replace('#include <dithering_fragment>', `#include <dithering_fragment>\n${GRAIN_APPLY}`);
  };
  const key = m.customProgramCacheKey?.bind(m);
  m.customProgramCacheKey = () => `${key ? key() : ''}|grain`;
}

let textureBase = '';
const textureCache = new Map<string, Texture>();

/** Where runtime textures live (…/textures/tortoise.jpg). Set once by the widget. */
export function setTextureBase(url: string): void {
  textureBase = url.endsWith('/') ? url : url + '/';
}

function sharedTexture(name: string): Texture {
  let t = textureCache.get(name);
  if (!t) {
    t = new TextureLoader().load(`${textureBase}textures/${name}.jpg`);
    t.colorSpace = SRGBColorSpace;
    t.wrapS = t.wrapT = RepeatWrapping;
    t.flipY = false;
    t.anisotropy = 4;
    // generator UVs: 1 unit = 50 mm; 0.6 makes one tile ~83 mm so spots read at real acetate scale
    t.repeat.set(0.6, 0.6);
    textureCache.set(name, t);
  }
  return t;
}

/**
 * Physical material of a finish. `color` (CSS hex) keeps the preset's physics (metal, acetate gloss,
 * translucency) but takes a product's own colour, e.g. a grey acetate or a red metal that has no
 * preset. Textured finishes (tortoise, havana) ignore it: their colour is in the texture.
 */
/** A product's own front texture, cut from its photo: url + the box it covers in frame millimetres. */
export interface ProductTexture {
  url: string;
  /** [x0, x1, z0, z1] in mm; x right, z up, origin halfway between the lens centres */
  box: [number, number, number, number];
}

const productTextures = new Map<string, Texture>();

/**
 * The generator's front UVs are planar, u = x / 50 mm and v = z / 50 mm (glTF stores 1 - v). A product
 * texture covers `box`, so uv' = repeat * uv + offset maps the box onto [0, 1].
 */
function productTexture(t: ProductTexture): Texture {
  const key = `${t.url}|${t.box.join(',')}`;
  let tex = productTextures.get(key);
  if (!tex) {
    const [x0, x1, z0, z1] = t.box;
    tex = new TextureLoader().load(t.url);
    tex.colorSpace = SRGBColorSpace;
    tex.anisotropy = 4;
    tex.repeat.set(50 / (x1 - x0), -50 / (z1 - z0));
    tex.offset.set(-x0 / (x1 - x0), (50 - z0) / (z1 - z0));
    productTextures.set(key, tex);
  }
  return tex;
}

export function finishMaterial(
  preset: FinishPreset,
  tier: QualityTier,
  _existingMap?: Texture | null,
  color?: string,
  texture?: ProductTexture,
): MeshPhysicalMaterial {
  const d0 = FINISHES[preset];
  const d = texture
    ? { ...d0, color: '#ffffff', texture: undefined }
    : color && !d0.texture
      ? { ...d0, color, attenuation: d0.transmission ? color : d0.attenuation }
      : d0;
  const m = new MeshPhysicalMaterial({
    color: new Color(d.color),
    metalness: d.metal ? 1 : 0,
    roughness: d.roughness,
    envMapIntensity: d.metal ? 1.1 : 1.0,
  });
  if (!d.metal) {
    m.clearcoat = d.matte ? 0.08 : 1;
    m.clearcoatRoughness = d.matte ? 0.5 : 0.03;
    m.ior = 1.49; // cellulose acetate
    m.specularIntensity = 0.6;
  }
  // the product's own photo texture, else the shared one (textures/tortoise.jpg), wins over whatever the
  // generator embedded
  if (texture) m.map = productTexture(texture);
  else if (d.texture) m.map = sharedTexture(d.texture);
  if (d.transmission) {
    if (tier === 'high') {
      m.transmission = d.transmission;
      m.thickness = 0.004;
      m.attenuationColor = new Color(d.attenuation ?? d.color);
      m.attenuationDistance = 0.006;
    } else {
      // cheap stand-in: translucent but no refraction pass
      m.transparent = true;
      m.opacity = 1 - d.transmission * 0.45;
    }
  }
  m.name = preset;
  addGrain(m);
  return m;
}

const LENS: Record<LensPreset, { tint: string; opacity: number; gradient?: boolean; iridescence: number; env?: number; roughness?: number }> = {
  clear: { tint: '#000000', opacity: 0.03, iridescence: 0.75 },
  blue_light: { tint: '#000000', opacity: 0.04, iridescence: 1.0 },
  sun_gray_gradient: { tint: '#15171a', opacity: 0.78, gradient: true, iridescence: 0.2, env: 0.3, roughness: 0.16 },
  sun_brown_gradient: { tint: '#2a1608', opacity: 0.74, gradient: true, iridescence: 0.2, env: 0.3, roughness: 0.16 },
  // Ray-Ban G-15 style solid green
  sun_green: { tint: '#1d2a1b', opacity: 0.82, iridescence: 0.15, env: 0.3, roughness: 0.14 },
};

/**
 * Lens: reflections are added on top of the camera image while the image behind is only
 * attenuated by (1 - opacity). Premultiplied blending (ONE, ONE_MINUS_SRC_ALPHA) does exactly that,
 * so anti-reflective coating glints stay visible on a clear lens instead of being multiplied away.
 */
export function lensMaterial(preset: LensPreset, yRange: [number, number] = [-1, 1]): MeshPhysicalMaterial {
  const d = LENS[preset];
  const m = new MeshPhysicalMaterial({
    color: new Color(d.tint),
    metalness: 0,
    roughness: d.roughness ?? 0.02,
    ior: 1.6,
    transparent: true,
    opacity: d.opacity,
    depthWrite: false,
    envMapIntensity: d.env ?? 0.9,
    iridescence: d.iridescence,
    iridescenceIOR: 1.38,
    iridescenceThicknessRange: [250, 450],
  });
  m.blending = CustomBlending;
  m.blendSrc = OneFactor;
  m.blendDst = OneMinusSrcAlphaFactor;
  m.premultipliedAlpha = true;
  if (d.gradient) {
    m.customProgramCacheKey = () => `lens-gradient:${yRange[0].toFixed(5)}:${yRange[1].toFixed(5)}`;
    m.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying float vLensY;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLensY = position.y;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vLensY;')
        .replace(
          '#include <alphamap_fragment>',
          `#include <alphamap_fragment>
          float lensT = clamp((vLensY - ${yRange[0].toFixed(6)}) / ${(yRange[1] - yRange[0]).toFixed(6)}, 0.0, 1.0);
          diffuseColor.a *= mix(0.5, 1.0, smoothstep(0.25, 0.8, lensT));`,
        );
    };
  }
  m.name = `lens_${preset}`;
  addGrain(m);
  return m;
}

export interface FrameLook {
  front: FinishPreset;
  temples?: FinishPreset;
  metal?: FinishPreset;
  tips?: FinishPreset;
  lens?: LensPreset;
  /** product colour over the front / temple finish (CSS hex) */
  frontColor?: string;
  templesColor?: string;
  /** the product's own front texture (from its photo) */
  frontTexture?: ProductTexture;
}

/** Default look per generator material preset (stored on the GLB materials by Blender). */
function presetFromGltf(mat: Material): FinishPreset | null {
  const p = (mat.userData?.preset as string) ?? '';
  return p in FINISHES ? (p as FinishPreset) : null;
}

/** Swaps every GLB material for a runtime physical material according to its slot name. */
export function applyLook(root: Object3D, look: Partial<FrameLook>, tier: QualityTier): void {
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const old = mesh.material as MeshPhysicalMaterial;
    const slot = old.name;
    const map = (old as MeshPhysicalMaterial).map ?? null;
    let next: Material;
    const fallback = presetFromGltf(old) ?? 'acetate_black';
    switch (slot) {
      case 'lens': {
        mesh.geometry.computeBoundingBox();
        const bb = mesh.geometry.boundingBox!;
        next = lensMaterial(look.lens ?? 'clear', [bb.min.y, bb.max.y]);
        mesh.renderOrder = 10;
        break;
      }
      case 'frame_front':
        next = finishMaterial(look.front ?? fallback, tier, map, look.frontColor, look.frontTexture);
        break;
      case 'frame_temple':
        next = finishMaterial(look.temples ?? look.front ?? fallback, tier, map, look.templesColor ?? (look.temples ? undefined : look.frontColor));
        break;
      case 'metal':
        next = finishMaterial(look.metal ?? (look.front?.startsWith('metal') ? look.front : 'metal_silver'), tier, map);
        break;
      case 'temple_tip':
        next = finishMaterial(look.tips ?? (look.temples?.startsWith('acetate') ? look.temples : 'acetate_black'), tier, map);
        break;
      case 'lens_edge':
        // semi-rimless / rimless: the polished lens edge is what outlines the lens below the bar
        next = lensEdgeMaterial();
        mesh.renderOrder = 11;
        break;
      case 'nylon':
        next = nylonMaterial();
        break;
      case 'pad':
        // metal frames: clear silicone pads; acetate frames: pads are part of the front
        next = old.userData?.preset === 'pad' ? padMaterial() : finishMaterial(look.front ?? fallback, tier, map, look.frontColor);
        break;
      default:
        next = finishMaterial(fallback, tier, map);
    }
    mesh.material = next;
    old.dispose();
  });
}

function lensEdgeMaterial(): MeshPhysicalMaterial {
  const m = new MeshPhysicalMaterial({ color: '#f6f7f8', roughness: 0.3, transparent: true, opacity: 0.55, clearcoat: 1, clearcoatRoughness: 0.05, depthWrite: false });
  m.name = 'lens_edge';
  addGrain(m);
  return m;
}

function nylonMaterial(): MeshPhysicalMaterial {
  const m = new MeshPhysicalMaterial({ color: '#8a8c90', roughness: 0.35, transparent: true, opacity: 0.7, depthWrite: false });
  m.name = 'nylon';
  addGrain(m);
  return m;
}

function padMaterial(): MeshPhysicalMaterial {
  const m = new MeshPhysicalMaterial({ color: '#f4f3ee', roughness: 0.3, transparent: true, opacity: 0.35, clearcoat: 0.6, depthWrite: false });
  m.name = 'pad_silicone';
  addGrain(m);
  return m;
}
