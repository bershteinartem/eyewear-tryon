// Colour calibration for the generator: renders a grid of front colours with the widget's own materials
// (pages/thumbs.html) and stores what each one looks like on screen. generator/photo/colour.py inverts it:
// photo colour -> the material colour that renders the same.
//   node scripts/colour-calib.mjs [acetate model id] [metal model id]
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

const [acetate = '36453', metal = '63587'] = process.argv.slice(2);
const levels = [0, 12, 24, 36, 48, 64, 80, 100, 120, 145, 165, 190, 210, 235, 255];
const grid = [];
for (const r of levels) for (const g of levels) for (const b of levels) grid.push('#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join(''));
const runs = { acetate_black: acetate, acetate_crystal: acetate, acetate_tint: acetate, metal_silver: metal };

const server = await createServer({ server: { port: 5197, host: '127.0.0.1' }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu'] });
const page = await browser.newPage({ viewport: { width: 760, height: 320 } });
page.on('pageerror', (e) => console.error('page error:', e.message));
await page.goto('http://127.0.0.1:5197/pages/thumbs.html');
await page.waitForFunction(() => window.thumbsReady === true, null, { timeout: 60000 });
const out = { levels, models: runs, presets: {} };
for (const [preset, id] of Object.entries(runs)) {
  const rendered = await page.evaluate(([u, f, cs]) => window.swatches(u, f, cs), [`/sku/${id}.glb`, preset, grid]);
  out.presets[preset] = grid.map((c, i) => [c, rendered[i]]);
  console.log(preset, 'black ->', rendered[0], 'white ->', rendered[rendered.length - 1]);
}
writeFileSync('generator/photo/colour-calib.json', JSON.stringify(out));
await browser.close();
await server.close();
