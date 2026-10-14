// Renders catalogue frames with the widget's runtime materials (pages/thumbs.html) into PNGs.
//   node scripts/render-thumbs.mjs <out dir> [id,id,...] [--catalog file] [--measure]
// (default: every product with a model). --measure writes <out dir>/rendered.json {id: frame colour as
// rendered} instead of PNGs, for the colour bench.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(n); return i < 0 ? null : args.splice(i, n === '--measure' ? 1 : 2).slice(1)[0] ?? true; };
const catalogPath = flag('--catalog') ?? 'public/sku/catalog.json';
const measure = flag('--measure');
const [out = 'assets-src/sync/bench/thumbs', idsArg] = args;
const catalog = JSON.parse(readFileSync(catalogPath, 'utf8')).products;
const ids = idsArg ? new Set(idsArg.split(',')) : null;
const items = catalog.filter((p) => p.model && (!ids || ids.has(String(p.id))));
mkdirSync(out, { recursive: true });

const server = await createServer({ server: { port: 5199, host: '127.0.0.1' }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu'] });
const page = await browser.newPage({ viewport: { width: 760, height: 320 } });
page.on('pageerror', (e) => console.error('page error:', e.message));
await page.goto('http://127.0.0.1:5199/pages/thumbs.html');
await page.waitForFunction(() => window.thumbsReady === true, null, { timeout: 60000 });
let done = 0;
const measured = {};
for (const p of items) {
  try {
    if (measure) {
      measured[p.id] = await page.evaluate((prod) => window.measureProduct(prod), p);
    } else {
      const url = await page.evaluate((prod) => window.renderThumb(prod), p);
      writeFileSync(join(out, `${p.id}.png`), Buffer.from(url.split(',')[1], 'base64'));
    }
  } catch (e) {
    console.error(`${p.id}: ${e.message.split('\n')[0]}`);
  }
  if (++done % 200 === 0) console.log(`${done}/${items.length}`);
}
if (measure) writeFileSync(join(out, 'rendered.json'), JSON.stringify(measured, null, 1));
await browser.close();
await server.close();
console.log(`rendered ${done} -> ${out}`);
