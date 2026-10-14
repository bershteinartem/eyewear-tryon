// Compresses generator output (assets-src/models-raw/*.glb) into public/models with meshopt.
//   node scripts/optimize-models.mjs [src dst [file.glb ...]]   (per-product frames: sync.py)
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { dedup, prune, quantize, reorder, meshopt } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
import { readdirSync, mkdirSync, statSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const [src = 'assets-src/models-raw', dst = 'public/models', ...only] = process.argv.slice(2);
mkdirSync(dst, { recursive: true });
const TEXTURED = new Set(['frame_front', 'frame_temple', 'temple_tip']);
await MeshoptEncoder.ready;
await MeshoptDecoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });

for (const file of (only.length ? only : readdirSync(src).filter((f) => f.endsWith('.glb')))) {
  const doc = await io.read(join(src, file));
  // UVs only where the runtime puts a texture (photo / tortoise on acetate parts); prune keeps the rest
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      if (!TEXTURED.has(prim.getMaterial()?.getName() ?? '')) prim.setAttribute('TEXCOORD_0', null);
    }
  }
  await doc.transform(
    dedup(),
    prune({ keepExtras: true, keepAttributes: true }),  // front UVs: the runtime photo / tortoise textures need them
    reorder({ encoder: MeshoptEncoder }),
    quantize({ quantizePosition: 14, quantizeNormal: 10, quantizeTexcoord: 12 }),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  doc.createExtension(EXTMeshoptCompression).setRequired(true);
  const out = join(dst, file);
  await io.write(out, doc);
  console.log(`${file}: ${(statSync(join(src, file)).size / 1024).toFixed(0)} KB -> ${(statSync(out).size / 1024).toFixed(0)} KB`);
}
const report = join(src, 'generator-report.json');
if (existsSync(report)) copyFileSync(report, join(dst, 'generator-report.json'));
