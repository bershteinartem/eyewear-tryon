import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  ShadowMaterial,
  SphereGeometry,
  CircleGeometry,
  Vector3,
  DoubleSide,
} from 'three';
import { CANONICAL_TRIANGLES, CANONICAL_VERTEX_COUNT } from '../data/canonicalFace';
import { LM } from '../tracking/landmarks';
import type { GlassesFit } from '../fitting/fit';

/** Writes depth only: hides the virtual frame behind the real head without drawing anything. */
export function occluderMaterial(): MeshBasicMaterial {
  const m = new MeshBasicMaterial({ colorWrite: false, side: DoubleSide });
  m.name = 'occluder';
  return m;
}

/** Personal face mesh in metres (head-local), optionally pushed inward along vertex normals. */
export function faceGeometry(headMm: ArrayLike<number>, insetMm = 0): BufferGeometry {
  const pos = new Float32Array(CANONICAL_VERTEX_COUNT * 3);
  for (let i = 0; i < CANONICAL_VERTEX_COUNT * 3; i++) pos[i] = headMm[i] / 1000;
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setIndex(new BufferAttribute(new Uint16Array(CANONICAL_TRIANGLES), 1));
  g.computeVertexNormals();
  if (insetMm) {
    const n = g.getAttribute('normal');
    for (let i = 0; i < CANONICAL_VERTEX_COUNT; i++) {
      pos[i * 3] -= (n.getX(i) * insetMm) / 1000;
      pos[i * 3 + 1] -= (n.getY(i) * insetMm) / 1000;
      pos[i * 3 + 2] -= (n.getZ(i) * insetMm) / 1000;
    }
    g.getAttribute('position').needsUpdate = true;
    g.computeVertexNormals();
  }
  g.computeBoundingSphere();
  return g;
}

function v(headMm: ArrayLike<number>, i: number): Vector3 {
  return new Vector3(headMm[i * 3], headMm[i * 3 + 1], headMm[i * 3 + 2]).multiplyScalar(0.001);
}

/**
 * Occluders for one personal head: face surface, a skull proxy behind the face (hides the far
 * temple when the head turns) and ear discs (hide the earpiece behind the auricle).
 * Also returns a shadow catcher on the face so the frame can cast soft shadows on the skin.
 */
export function buildOccluders(headMm: ArrayLike<number>, fit: GlassesFit | null): { occluders: Group; shadowCatcher: Mesh } {
  const group = new Group();
  group.name = 'occluders';
  const mat = occluderMaterial();

  const face = new Mesh(faceGeometry(headMm, 2), mat);
  face.name = 'occluder_face';
  face.renderOrder = -2;
  group.add(face);

  // skull: ellipsoid centred between the ears, its front stays behind the cheeks
  const zygL = v(headMm, LM.leftZygion);
  const zygR = v(headMm, LM.rightZygion);
  const tL = v(headMm, LM.leftTemple);
  const tR = v(headMm, LM.rightTemple);
  const earL = fit ? new Vector3(...fit.earL).multiplyScalar(0.001) : tL.clone().add(new Vector3(0, -0.01, -0.06));
  const earR = fit ? new Vector3(...fit.earR).multiplyScalar(0.001) : tR.clone().add(new Vector3(0, -0.01, -0.06));
  const halfWidth = Math.max(Math.abs(earL.x - earR.x) / 2 - 0.004, 0.05);
  const centerZ = (earL.z + earR.z) / 2 + 0.012;
  const frontReach = Math.max((zygL.z + zygR.z) / 2 - 0.006 - centerZ, 0.02);
  const forehead = v(headMm, LM.foreheadMid);
  const chin = v(headMm, LM.chin);
  const centerY = (earL.y + earR.y) / 2 + 0.01;
  const skullGeo = new SphereGeometry(1, 32, 20);
  const p = skullGeo.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const up = y > 0 ? forehead.y + 0.03 - centerY : centerY - chin.y - 0.01;
    p.setXYZ(i, x * halfWidth, y * up, z * (z > 0 ? frontReach : 0.11));
  }
  skullGeo.computeVertexNormals();
  const skull = new Mesh(skullGeo, mat);
  skull.position.set(0, centerY, centerZ);
  skull.name = 'occluder_skull';
  skull.renderOrder = -2;
  group.add(skull);

  // ears: the auricle. Its helix rises ~8 mm above the ear root where the temple rests, the shell
  // hangs ~55 mm down and ~30 mm back and stands off the skull, wider at the back. The earpiece
  // bends down between auricle and skull, so from the side it disappears behind this shape.
  for (const [ear, side] of [
    [earL, 1],
    [earR, -1],
  ] as const) {
    const disc = new Mesh(new CircleGeometry(1, 28), mat);
    disc.scale.set(0.017, 0.031, 1); // local x -> depth (after rotation), local y -> height
    disc.rotation.order = 'YXZ';
    disc.rotation.y = (side * Math.PI) / 2 - side * 0.35; // facing outwards, back edge further out
    disc.position.set(ear.x + side * 0.007, ear.y - 0.023, ear.z - 0.011);
    disc.name = side > 0 ? 'occluder_ear_L' : 'occluder_ear_R';
    disc.renderOrder = -2;
    group.add(disc);
  }

  const catcherMat = new ShadowMaterial({ opacity: 0.22, transparent: true, depthWrite: false });
  catcherMat.polygonOffset = true;
  catcherMat.polygonOffsetFactor = -1;
  catcherMat.polygonOffsetUnits = -1;
  const shadowCatcher = new Mesh(faceGeometry(headMm, 0), catcherMat);
  shadowCatcher.name = 'shadow_catcher';
  shadowCatcher.receiveShadow = true;
  shadowCatcher.renderOrder = -1;
  return { occluders: group, shadowCatcher };
}
