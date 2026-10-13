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
await MeshoptEncoder.ready;
await MeshoptDecoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });

for (const file of (only.length ? only : readdirSync(src).filter((f) => f.endsWith('.glb')))) {
  const doc = await io.read(join(src, file));
  await doc.transform(
    dedup(),
    prune({ keepExtras: true }),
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
