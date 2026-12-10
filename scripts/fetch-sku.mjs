// Downloads a published 3D catalogue (catalog.json, every GLB and front texture) into public/sku,
// so the widget works without running the generator first.
//   node scripts/fetch-sku.mjs                                  # from the demo deployment
//   node scripts/fetch-sku.mjs https://euro-optica.ru/sku/      # from any place the catalogue is published
//   node scripts/fetch-sku.mjs --limit 20                       # only the first 20 products (a quick check)
// Files that already exist are skipped, so an interrupted run continues where it stopped.
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const limitAt = args.indexOf('--limit');
const limit = limitAt >= 0 ? Number(args.splice(limitAt, 2)[1]) : Infinity;
const out = process.env.EWT_SKU_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'sku');
let base = args[0] ?? 'https://eyewear-tryon-beryl.vercel.app/sku/';
if (!base.endsWith('/')) base += '/';

const res = await fetch(base + 'catalog.json');
if (!res.ok) throw new Error(`catalog.json: HTTP ${res.status} at ${base}`);
const catalog = await res.json();
const products = (catalog.products ?? catalog).slice(0, limit);

// paths in the catalogue look like /sku/<id>.glb or a full URL: keep the part after "sku/"
const rel = (u) => (u ? decodeURI(new URL(u, base).pathname).split('/sku/').pop() : null);
const files = new Set();
for (const p of products) {
  if (p.model) files.add(rel(p.model));
  for (const v of p.variants ?? []) if (v.texture?.url) files.add(rel(v.texture.url));
}

const exists = (f) => stat(f).then((s) => s.size > 0, () => false);
let done = 0, skipped = 0, failed = 0;
const queue = [...files];
async function worker() {
  for (let f = queue.shift(); f; f = queue.shift()) {
    const dest = join(out, f);
    if (await exists(dest)) { skipped++; continue; }
    try {
      const r = await fetch(base + f);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, Buffer.from(await r.arrayBuffer()));
      done++;
    } catch (e) {
      failed++;
      console.warn(`${f}: ${e.message}`);
    }
    if ((done + skipped + failed) % 200 === 0) console.log(`${done + skipped + failed}/${files.size}`);
  }
}
await Promise.all(Array.from({ length: 8 }, worker));

// the catalogue goes last, so it never points at a model that isn't on disk yet
await mkdir(out, { recursive: true });
await writeFile(join(out, 'catalog.json'), JSON.stringify(limit === Infinity ? catalog : { ...catalog, products }));
console.log(`${products.length} products: ${done} downloaded, ${skipped} already here, ${failed} failed -> ${out}`);
if (failed) process.exitCode = 1;
