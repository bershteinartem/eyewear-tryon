import type { FinishPreset, FrameLook, LensPreset, ProductTexture } from '../core/render/materials';
import { FRAME_SHAPE_RU, FRAME_SHAPES, type FrameShape } from '../core/faceShape/recommend';

const FINISHES: FinishPreset[] = [
  'acetate_black',
  'acetate_tortoise',
  'acetate_havana',
  'acetate_honey',
  'acetate_crystal',
  'acetate_tint',
  'acetate_burgundy',
  'acetate_navy',
  'metal_gold',
  'metal_silver',
  'metal_gunmetal',
  'metal_rose',
  'metal_black',
];
const LENSES: LensPreset[] = ['clear', 'sun_gray_gradient', 'sun_brown_gradient', 'sun_green', 'blue_light'];

export interface Variant {
  id: string;
  name: string;
  /** swatch for the picker, any CSS background */
  swatch: string;
  front: FinishPreset;
  temples?: FinishPreset;
  metal?: FinishPreset;
  lens?: LensPreset;
  /** the product's own colour over the front / temple finish, #rrggbb */
  color?: string;
  templesColor?: string;
  /** the product's own front texture, cut from its photo by generator/photo/texture.py */
  texture?: ProductTexture;
}

export interface Product {
  id: string;
  name: string;
  shape: FrameShape;
  price?: number | string;
  currency: string;
  url?: string;
  image?: string;
  /** frame size as printed on the temple, e.g. 52-18-140 */
  size?: { lensWidth: number; bridge: number; templeLength?: number; lensHeight?: number; totalWidth?: number };
  /** GLB url; defaults to the base model of the shape */
  model?: string;
  /** true when the 3D model is the generic shape model, not a scan of this exact product */
  approximateModel: boolean;
  /** how the model was made: from a front photo, rebuilt from a 3/4 photo, or the base shape */
  modelSource?: 'exact' | 'reconstructed' | 'base';
  /** hard for photo-to-3D: see-through acetate or a semi-/rimless frame; the widget adds a note */
  difficulty?: 'transparent' | 'rimless';
  variants: Variant[];
}

type Raw = Record<string, unknown>;
const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const hex = (v: unknown): string | undefined => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v) ? +v : undefined);

function parseVariant(v: Raw, i: number, errors: string[]): Variant | null {
  if (!str(v.id) || !str(v.name)) return errors.push(`variants.${i}: id and name are required`), null;
  if (!FINISHES.includes(v.front as FinishPreset)) return errors.push(`variants.${i}.front: unknown finish "${String(v.front)}"`), null;
  const opt = <T extends string>(x: unknown, list: T[], key: string): T | undefined => {
    if (x === undefined || x === null || x === '') return undefined;
    if (list.includes(x as T)) return x as T;
    errors.push(`variants.${i}.${key}: unknown value "${String(x)}" ignored`);
    return undefined;
  };
  return {
    id: v.id,
    name: v.name,
    swatch: str(v.swatch) ? v.swatch : '#222',
    front: v.front as FinishPreset,
    temples: opt(v.temples, FINISHES, 'temples'),
    metal: opt(v.metal, FINISHES, 'metal'),
    lens: opt(v.lens, LENSES, 'lens'),
    color: hex(v.color),
    templesColor: hex(v.templesColor),
    texture: parseTexture(v.texture),
  };
}

function parseTexture(t: unknown): ProductTexture | undefined {
  const r = t as { url?: unknown; box?: unknown } | undefined;
  if (!r || !str(r.url) || !Array.isArray(r.box) || r.box.length !== 4) return undefined;
  const box = r.box.map(num);
  if (box.some((v) => v === undefined) || box[0]! >= box[1]! || box[2]! >= box[3]!) return undefined;
  return { url: r.url, box: box as [number, number, number, number] };
}

export function parseProduct(raw: unknown): { product: Product | null; errors: string[] } {
  const errors: string[] = [];
  const p = (raw ?? {}) as Raw;
  if (!str(p.id) && typeof p.id !== 'number') errors.push('id is required');
  if (!str(p.name)) errors.push('name is required');
  if (!FRAME_SHAPES.includes(p.shape as FrameShape)) errors.push(`shape must be one of ${FRAME_SHAPES.join(', ')}`);
  const variants = (Array.isArray(p.variants) ? p.variants : [])
    .map((v, i) => parseVariant((v ?? {}) as Raw, i, errors))
    .filter((v): v is Variant => !!v);
  if (!variants.length) errors.push('at least one valid variant is required');
  if (errors.length && (!variants.length || !p.name || !FRAME_SHAPES.includes(p.shape as FrameShape))) return { product: null, errors };
  let size: Product['size'];
  const s = p.size as Raw | string | undefined;
  if (typeof s === 'string') size = parseSizeString(s);
  else if (s && num(s.lensWidth) && num(s.bridge)) {
    size = { lensWidth: num(s.lensWidth)!, bridge: num(s.bridge)!, templeLength: num(s.templeLength), lensHeight: num(s.lensHeight), totalWidth: num(s.totalWidth) };
  }
  return {
    product: {
      id: String(p.id),
      name: p.name as string,
      shape: p.shape as FrameShape,
      price: typeof p.price === 'number' || str(p.price) ? (p.price as number | string) : undefined,
      currency: str(p.currency) ? p.currency : '₽',
      url: str(p.url) ? p.url : undefined,
      image: str(p.image) ? p.image : undefined,
      size,
      model: str(p.model) ? p.model : undefined,
      approximateModel: p.approximateModel === false ? false : true,
      modelSource: p.modelSource === 'exact' || p.modelSource === 'reconstructed' || p.modelSource === 'base' ? p.modelSource : undefined,
      difficulty: p.difficulty === 'transparent' || p.difficulty === 'rimless' ? p.difficulty : undefined,
      variants,
    },
    errors,
  };
}

export function parseCatalog(input: unknown): Product[] {
  const arr = Array.isArray(input) ? input : (input as { products?: unknown[] })?.products;
  if (!Array.isArray(arr)) throw new Error('eyewear-tryon: catalog must be an array of products or { products: [...] }');
  const out: Product[] = [];
  arr.forEach((raw, i) => {
    const { product, errors } = parseProduct(raw);
    if (errors.length) console.warn(`[eyewear-tryon] product #${i}${product ? '' : ' skipped'}:`, errors.join('; '));
    if (product) out.push(product);
  });
  return out;
}

/** Parses "52-18-140", "52□18 140", "52/18/140". */
export function parseSizeString(s: string): Product['size'] | undefined {
  const m = s.match(/(\d{2})\s*[-□/xх ]\s*(\d{2})(?:\s*[-□/xх ]\s*(\d{3}))?/i);
  if (!m) return undefined;
  return { lensWidth: +m[1], bridge: +m[2], templeLength: m[3] ? +m[3] : undefined };
}

export function modelUrl(p: Product, assetsBase: string): string {
  return p.model ?? `${assetsBase}models/${p.shape}.glb`;
}

export function thumbUrl(p: Product, assetsBase: string): string {
  return p.image ?? `${assetsBase}models/thumbs/${p.shape}.png`;
}

export function variantLook(v: Variant): FrameLook {
  return { front: v.front, temples: v.temples, metal: v.metal, lens: v.lens, frontColor: v.color, templesColor: v.templesColor, frontTexture: v.texture };
}

/**
 * Demo catalogue: eight real frames from the Euro-optica catalogue (sizes as listed by the shop).
 * The 3D models are built from each product's front photo + printed size (generator/photo).
 */
export const DEMO_CATALOG: Product[] = parseCatalog([
  { id: 'persol-3297-24', name: 'Persol 3297', shape: 'rectangle', price: 19500, url: 'https://euro-optica.ru/product/persol-3297-24/',
    size: { lensWidth: 52, bridge: 21, templeLength: 145 },
    variants: [
      { id: 'havana', name: 'Тёмная черепаха', swatch: '#4a2213', front: 'acetate_tortoise' },
      { id: 'black', name: 'Чёрный', swatch: '#111', front: 'acetate_black' },
    ] },
  { id: 'ray-ban-rb-7235-5207', name: 'Ray-Ban RB 7235', shape: 'square', price: 23900, url: 'https://euro-optica.ru/product/ray-ban-rb-7235-5207/',
    size: { lensWidth: 53, bridge: 19, templeLength: 145 },
    variants: [
      { id: 'navy', name: 'Матовый синий', swatch: '#232a3e', front: 'acetate_navy' },
      { id: 'black', name: 'Чёрный', swatch: '#111', front: 'acetate_black' },
    ] },
  { id: 'ray-ban-rb-3637-3086', name: 'Ray-Ban RB 3637', shape: 'round', price: 17900, url: 'https://euro-optica.ru/product/ray-ban-rb-3637-3086/',
    size: { lensWidth: 53, bridge: 21, templeLength: 140 },
    variants: [
      { id: 'gold', name: 'Золото', swatch: '#e2b866', front: 'metal_gold', metal: 'metal_gold' },
      { id: 'silver', name: 'Серебро', swatch: '#cfd0d2', front: 'metal_silver', metal: 'metal_silver' },
    ] },
  { id: 'tom-ford-tf-5749-030', name: 'Tom Ford TF 5749', shape: 'oval', price: 35900, url: 'https://euro-optica.ru/product/tom-ford-tf-5749-030/',
    size: { lensWidth: 52, bridge: 17, templeLength: 145 },
    variants: [
      { id: 'gold', name: 'Золото', swatch: '#e2b866', front: 'metal_gold', metal: 'metal_gold' },
      { id: 'rose', name: 'Розовое золото', swatch: '#e7b39a', front: 'metal_rose', metal: 'metal_rose' },
    ] },
  { id: 'prada-pr-a20-17n-101', name: 'Prada PR A20', shape: 'cat_eye', price: 49900, url: 'https://euro-optica.ru/product/prada-pr-a20-17n-101/',
    size: { lensWidth: 54, bridge: 18, templeLength: 135 },
    variants: [
      { id: 'havana', name: 'Черепаха', swatch: '#4a2213', front: 'acetate_tortoise' },
      { id: 'black', name: 'Чёрный', swatch: '#111', front: 'acetate_black' },
      { id: 'light-havana', name: 'Светлая черепаха', swatch: '#c9853a', front: 'acetate_havana' },
    ] },
  { id: 'ray-ban-rb-3025p-002-58', name: 'Ray-Ban RB 3025 Aviator', shape: 'aviator', price: 13230, url: 'https://euro-optica.ru/product/ray-ban-rb-3025p-002-58/',
    size: { lensWidth: 55, bridge: 14, templeLength: 135 },
    variants: [
      { id: 'black-g15', name: 'Чёрный, зелёные линзы', swatch: 'linear-gradient(135deg, #1c1c1f 50%, #2f4430 50%)', front: 'metal_black', metal: 'metal_black', lens: 'sun_green' },
      { id: 'gold-brown', name: 'Золото, коричневый градиент', swatch: 'linear-gradient(135deg, #e2b866 50%, #5a3d22 50%)', front: 'metal_gold', metal: 'metal_gold', lens: 'sun_brown_gradient' },
      { id: 'gold-clear', name: 'Золото, прозрачные', swatch: '#e2b866', front: 'metal_gold', metal: 'metal_gold' },
    ] },
  { id: 'ray-ban-rb-6518-2890', name: 'Ray-Ban RB 6518', shape: 'browline', price: 23900, url: 'https://euro-optica.ru/product/ray-ban-rb-6518-2890/',
    size: { lensWidth: 55, bridge: 19, templeLength: 145 },
    variants: [
      { id: 'black-gold', name: 'Чёрный / золото', swatch: 'linear-gradient(135deg, #111 50%, #e2b866 50%)', front: 'acetate_black', metal: 'metal_gold' },
      { id: 'havana-silver', name: 'Черепаха / серебро', swatch: 'linear-gradient(135deg, #4a2213 50%, #cfd0d2 50%)', front: 'acetate_tortoise', metal: 'metal_silver' },
    ] },
  { id: 'prada-pr-a18v-16k-101', name: 'Prada PR A18V', shape: 'wayfarer', price: 49900, url: 'https://euro-optica.ru/product/prada-pr-a18v-16k-101/',
    size: { lensWidth: 52, bridge: 19, templeLength: 145 },
    variants: [
      { id: 'black', name: 'Чёрный', swatch: '#111', front: 'acetate_black' },
      { id: 'havana', name: 'Черепаха', swatch: '#4a2213', front: 'acetate_tortoise' },
    ] },
]);

export { FRAME_SHAPE_RU };
