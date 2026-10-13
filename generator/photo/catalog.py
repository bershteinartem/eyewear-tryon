"""Client for a WooCommerce Store API catalogue (e.g. euro-optica.ru): products with size, material, photos.

  generator/.venv/bin/python generator/photo/catalog.py --search "ray-ban rb 3447" --limit 3
  generator/.venv/bin/python generator/photo/catalog.py --ids 25581,7200
The Store API lists only products that are in stock and published, so a product missing from a full
crawl has been sold out or removed. Results are cached in assets-src/products/<id>/ (product.json + photo_*.jpg).
"""
import argparse
import hashlib
import html
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CACHE = os.path.join(ROOT, "assets-src", "products")
UA = {"User-Agent": "eyewear-tryon-catalog/0.1 (+3D try-on reference builder)"}


FRAME_CATEGORIES = ("Оправы", "Солнцезащитные очки")


def quote_url(url):
    """Photo file names on the shop are Cyrillic; urllib needs them percent-encoded."""
    return urllib.parse.quote(url, safe=":/%?=&#+,;@")


def get_json(url, with_headers=False):
    req = urllib.request.Request(quote_url(url), headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        data = json.loads(r.read().decode("utf-8"))
        return (data, r.headers) if with_headers else data


def category_ids(base, names=FRAME_CATEGORIES):
    cats = get_json(f"{base}/wp-json/wc/store/v1/products/categories?per_page=100")
    return {c["name"]: c["id"] for c in cats if c["name"] in names}


def iter_products(base, names=FRAME_CATEGORIES, pause=0.4, log=None):
    """Every published, in-stock product in the frame categories (raw Store API objects)."""
    api = f"{base}/wp-json/wc/store/v1/products"
    for name, cid in category_ids(base, names).items():
        page, pages = 1, 1
        while page <= pages:
            data, headers = get_json(f"{api}?category={cid}&per_page=100&page={page}", with_headers=True)
            pages = int(headers.get("X-WP-TotalPages") or 1)
            if log:
                log(f"{name}: page {page}/{pages}")
            yield from data
            page += 1
            time.sleep(pause)


def parse_size(s):
    """'52-18-140', '52□18 140', '47,5-18,5-136' -> {lensWidth, bridge, templeLength} (mm, decimals kept)."""
    num = r"(\d{2}(?:[.,]\d)?)"
    m = re.search(num + r"\s*[-□/xх ]\s*" + num + r"(?:\s*[-□/xх ]\s*(\d{3}))?", s or "")
    if not m:
        return None
    f = lambda v: float(v.replace(",", ".")) if v else None  # noqa: E731
    a, b = f(m.group(1)), f(m.group(2))
    if not a or not b:  # '00-00-140': size unknown
        return None
    norm = lambda v: int(v) if v and v == int(v) else v  # noqa: E731
    return {"lensWidth": norm(a), "bridge": norm(b), "templeLength": int(m.group(3)) if m.group(3) else None}


def normalise(p):
    attrs = {a["name"]: [t["name"] for t in a.get("terms", [])] for a in p.get("attributes", [])}
    size_raw = (attrs.get("Размер оправы") or [""])[0]
    out = {
        "id": p["id"],
        "sku": p.get("sku") or None,
        "name": html.unescape(p["name"]),  # the Store API sends names HTML-escaped (Max&#038;Co)
        "url": p.get("permalink"),
        "in_stock": bool(p.get("is_in_stock")) and bool(p.get("is_purchasable", True)),
        "price": int(p["prices"]["price"]) / (10 ** p["prices"].get("currency_minor_unit", 2)) if p.get("prices") else None,
        "size": parse_size(size_raw),
        "size_raw": size_raw,
        "material": (attrs.get("Материал") or [None])[0],
        "colors": attrs.get("Цвет", []),
        "main_colors": attrs.get("Главный цвет", []),
        "brand": (attrs.get("Бренд") or [None])[0],
        "categories": [c["name"] for c in p.get("categories", [])],
        "images": [i["src"] for i in p.get("images", [])],
    }
    # anything that changes the 3D model: new photos, size or material
    key = json.dumps([out["images"], out["size_raw"], out["material"], out["colors"]], ensure_ascii=False)
    out["model_hash"] = hashlib.sha1(key.encode("utf-8")).hexdigest()[:12]
    return out


def save(prod):
    d = os.path.join(CACHE, str(prod["id"]))
    os.makedirs(d, exist_ok=True)
    old = os.path.join(d, "product.json")
    if os.path.exists(old) and json.load(open(old)).get("images") != prod["images"]:
        for f in os.listdir(d):  # the shop replaced the photos: drop the stale ones
            if f.startswith("photo_"):
                os.remove(os.path.join(d, f))
    for i, src in enumerate(prod["images"]):
        path = os.path.join(d, f"photo_{i}.jpg")
        if not os.path.exists(path):
            req = urllib.request.Request(quote_url(src), headers=UA)
            with urllib.request.urlopen(req, timeout=60) as r, open(path, "wb") as f:
                f.write(r.read())
            time.sleep(0.3)  # be gentle with the shop
    with open(os.path.join(d, "product.json"), "w") as f:
        json.dump(prod, f, ensure_ascii=False, indent=2)
    return d


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="https://euro-optica.ru")
    ap.add_argument("--search")
    ap.add_argument("--ids")
    ap.add_argument("--limit", type=int, default=5)
    a = ap.parse_args()
    api = f"{a.base}/wp-json/wc/store/v1/products"
    products = []
    if a.ids:
        for pid in a.ids.split(","):
            products.append(get_json(f"{api}/{pid.strip()}"))
    elif a.search:
        products = get_json(f"{api}?per_page={a.limit}&search={urllib.parse.quote(a.search)}")
    for p in products:
        n = normalise(p)
        if not set(FRAME_CATEGORIES) & set(n["categories"]):
            continue
        d = save(n)
        print(f"{n['id']}\t{n['name']}\t{n['size_raw']}\t{n['material']}\t{len(n['images'])} photo(s)\t{d}")


if __name__ == "__main__":
    sys.exit(main())
