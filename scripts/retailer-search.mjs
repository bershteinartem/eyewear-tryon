// Looks a frame up on Shopify optical retailers and lists every product photo with its variants.
// Used by generator/photo/sources.py; plain HTTP to these shops gets rate-limited, a real browser doesn't.
//   node scripts/retailer-search.mjs '[{"key":"104389","query":"gotti dalton"}]' [shop.com ...]
// stdout: one JSON line per query: { key, candidates: [{ shop, url, title, images: [...], variants: [...] }] }
import { chromium } from 'playwright';

const queries = JSON.parse(process.argv[2] ?? '[]');
const shops = process.argv.slice(3).length ? process.argv.slice(3) : ['www.eurooptica.com', 'www.eyeons.com', 'www.fashioneyewear.com'];
const PER_SHOP = 4; // product pages opened per query and shop
const PAUSE_MS = 1200; // be gentle: one request at a time with a pause

const browser = await chromium.launch();
const page = await browser.newPage({
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128 Safari/537.36',
  locale: 'en-US',
});
const pause = () => page.waitForTimeout(PAUSE_MS);

async function searchShop(shop, query) {
  await page.goto(`https://${shop}/search?q=${encodeURIComponent(query)}&type=product`, { waitUntil: 'domcontentloaded', timeout: 25000 });
  await pause();
  const links = await page.$$eval('a[href*="/products/"]', (els) => [...new Set(els.map((e) => e.href.split('?')[0].split('#')[0]))]);
  const out = [];
  for (const url of links.slice(0, PER_SHOP)) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
      const js = await page.evaluate(async () => {
        const r = await fetch(location.pathname.replace(/\/$/, '') + '.js');
        return r.ok ? r.json() : null;
      });
      if (js) {
        out.push({
          shop,
          url,
          title: js.title,
          images: (js.images ?? []).map((s) => (s.startsWith('//') ? 'https:' + s : s)),
          variants: (js.variants ?? []).map((v) => v.title),
        });
      }
    } catch {
      // a broken product page is just not a candidate
    }
    await pause();
  }
  return out;
}

for (const q of queries) {
  const candidates = [];
  for (const shop of shops) {
    try {
      candidates.push(...(await searchShop(shop, q.query)));
    } catch (e) {
      candidates.push({ shop, error: String(e.message ?? e).slice(0, 120) });
    }
  }
  process.stdout.write(JSON.stringify({ key: q.key, candidates }) + '\n');
}
await browser.close();
