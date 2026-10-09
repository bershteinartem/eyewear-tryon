import { Matrix4, Vector3, type Material, type Mesh, type Object3D } from 'three';
import type { HairUniforms } from '../tracking/hairMask';

/**
 * Bends a straight temple down behind the ear, per wearer (like an optician adjusting the frame).
 * Works in hinge space: the temple runs from the hinge along `axis`; vertices past `start`
 * are wrapped around an arc of `radius` through `angle`, then continue straight.
 */
export interface BendUniforms {
  uBendStart: { value: number };
  uBendAngle: { value: number };
  uBendRadius: { value: number };
  uBendAxis: { value: Vector3 };
  uToHinge: { value: Matrix4 };
  uFromHinge: { value: Matrix4 };
}

const VERTEX_HEADER = /* glsl */ `
uniform float uBendStart;
uniform float uBendAngle;
uniform float uBendRadius;
uniform vec3 uBendAxis;
uniform mat4 uToHinge;
uniform mat4 uFromHinge;
varying float vTempleDist;
void bendTemple(inout vec3 pos, inout vec3 nrm) {
  vec3 A = uBendAxis;
  vec3 N = vec3(0.0, -A.z, A.y);           // perpendicular to the temple, pointing down
  if (N.y > 0.0) N = -N;
  vec3 ph = (uToHinge * vec4(pos, 1.0)).xyz;
  vec3 nh = normalize(mat3(uToHinge) * nrm);
  float s = dot(ph, A);
  vTempleDist = s;
  if (s <= uBendStart || uBendAngle <= 0.0) return;
  float u = s - uBendStart;
  float qn = dot(ph, N);
  float L = uBendRadius * uBendAngle;
  float phi = min(u, L) / uBendRadius;
  vec3 C = A * uBendStart + N * uBendRadius;
  vec3 dirR = -N * cos(phi) + A * sin(phi);
  vec3 tang = A * cos(phi) + N * sin(phi);
  vec3 Nr = -A * sin(phi) + N * cos(phi);
  vec3 p2 = C + dirR * (uBendRadius - qn) + tang * max(u - L, 0.0);
  p2.x = ph.x;
  float na = dot(nh, A);
  float nn = dot(nh, N);
  vec3 n2 = tang * na + Nr * nn + vec3(nh.x, 0.0, 0.0);
  pos = (uFromHinge * vec4(p2, 1.0)).xyz;
  nrm = normalize(mat3(uFromHinge) * n2);
}
`;

export function makeBendUniforms(): BendUniforms {
  return {
    uBendStart: { value: 1e3 },
    uBendAngle: { value: 0 },
    uBendRadius: { value: 0.02 },
    uBendAxis: { value: new Vector3(0, 0, -1) },
    uToHinge: { value: new Matrix4() },
    uFromHinge: { value: new Matrix4() },
  };
}

const FRAGMENT_HEADER = /* glsl */ `
uniform float uBendStart;
varying float vTempleDist;
`;

const FRAGMENT_HAIR_HEADER = /* glsl */ `
uniform sampler2D uHairMask;
uniform float uHairOn;
uniform vec2 uViewport;
uniform vec2 uHairAnchorNow;
uniform vec2 uHairAnchorMask;
uniform float uHairScale;
`;

/** Earpiece behind the ear root: starts fading 2 mm past the bend and is gone 4 mm later. */
export const CULL_FROM = 0.002;
export const CULL_TO = 0.006;

/** CPU twin of the GLSL fade below (for tests): 0 = visible, 1 = hidden. */
export function behindEarFade(distM: number, bendStartM: number): number {
  const t = Math.min(1, Math.max(0, (distM - bendStartM - CULL_FROM) / (CULL_TO - CULL_FROM)));
  return t * t * (3 - 2 * t);
}

/**
 * The earpiece behind the ear is never visible on a real wearer: the auricle covers it from the
 * side and the head from the front. Our head proxy is coarser than that (a narrow ellipsoid and a
 * thin ear disc), so the bent tip would poke out below the ear lobe; hide it instead.
 */
const FRAGMENT_CULL = /* glsl */ `
  diffuseColor.a *= 1.0 - smoothstep(uBendStart + ${CULL_FROM.toFixed(4)}, uBendStart + ${CULL_TO.toFixed(4)}, vTempleDist);
`;

/**
 * Hair over the temple: past ~2-3 cm from the hinge the temple runs under the hair at the sides of
 * the head, so it fades where the hair mask (aligned with the camera frame) is confident.
 * alphaToCoverage turns that alpha into MSAA coverage, so the temple stays an opaque, sorted mesh.
 */
const FRAGMENT_HAIR = /* glsl */ `
  {
    vec2 suv = gl_FragCoord.xy / uViewport;
    // frame uv (y down), moved into the frame the mask was computed from: the mask can be a few
    // frames old (worker), so it follows the face by its anchor point and size
    vec2 q = vec2(suv.x, 1.0 - suv.y);
    vec2 mq = uHairAnchorMask + (q - uHairAnchorNow) * uHairScale;
    float hm = texture2D(uHairMask, mq).r;
    float k = smoothstep(0.018, 0.03, vTempleDist) * smoothstep(0.35, 0.7, hm) * uHairOn;
    diffuseColor.a *= 1.0 - k;
  }
`;

/** Patches a material so its vertices bend (and optionally fade under hair). */
export function patchBend(material: Material, uniforms: BendUniforms, hair?: HairUniforms): void {
  const prev = material.onBeforeCompile;
  // fades (behind the ear, under hair) become MSAA coverage: the temple stays an opaque, sorted mesh
  material.alphaToCoverage = true;
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    if (hair) Object.assign(shader.uniforms, hair);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_HEADER}${hair ? FRAGMENT_HAIR_HEADER : ''}`)
      .replace(
        '#include <alphamap_fragment>',
        `#include <alphamap_fragment>\n${FRAGMENT_CULL}${hair ? FRAGMENT_HAIR : ''}\n  if (diffuseColor.a < 0.01) discard;`,
      );
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_HEADER}`)
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
         vec3 bendPos = position;
         bendTemple(bendPos, objectNormal);`,
      )
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n transformed = bendPos;`);
  };
  const key = material.customProgramCacheKey?.bind(material);
  material.customProgramCacheKey = () => `${key ? key() : ''}|temple-bend${hair ? '-hair' : ''}`;
  material.needsUpdate = true;
}

/** All meshes under a hinge node get bend uniforms; returns them keyed by mesh. */
export function attachTempleBend(hinge: Object3D | null, hair?: HairUniforms): BendUniforms[] {
  if (!hinge) return [];
  const out: BendUniforms[] = [];
  hinge.updateMatrixWorld(true);
  hinge.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh || mesh === (hinge as unknown)) return;
    const u = makeBendUniforms();
    // mesh local -> hinge local (meshes may carry quantization transforms)
    const toHinge = new Matrix4().copy(hinge.matrixWorld).invert().multiply(mesh.matrixWorld);
    u.uToHinge.value.copy(toHinge);
    u.uFromHinge.value.copy(toHinge).invert();
    patchBend(mesh.material as Material, u, hair);
    out.push(u);
  });
  return out;
}

export function setBend(uniforms: BendUniforms[], startM: number, angleRad: number, axis: Vector3, radiusM = 0.02): void {
  for (const u of uniforms) {
    u.uBendStart.value = startM;
    u.uBendAngle.value = angleRad;
    u.uBendRadius.value = radiusM;
    u.uBendAxis.value.copy(axis).normalize();
  }
}
