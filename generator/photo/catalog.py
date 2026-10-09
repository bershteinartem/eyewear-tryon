"""Client for a WooCommerce Store API catalogue (e.g. euro-optica.ru): products with size, material, photos.

  generator/.venv/bin/python generator/photo/catalog.py --search "ray-ban rb 3447" --limit 3
  generator/.venv/bin/python generator/photo/catalog.py --ids 25581,7200
Results are cached in assets-src/products/<id>/ (product.json + photo_*.jpg).
"""
import argparse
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


def get_json(url):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def parse_size(s):
    m = re.search(r"(\d{2})\s*[-□/xх ]\s*(\d{2})(?:\s*[-□/xх ]\s*(\d{3}))?", s or "")
    if not m:
        return None
    return {"lensWidth": int(m.group(1)), "bridge": int(m.group(2)), "templeLength": int(m.group(3)) if m.group(3) else None}


def normalise(p):
    attrs = {a["name"]: [t["name"] for t in a.get("terms", [])] for a in p.get("attributes", [])}
    size_raw = (attrs.get("Размер оправы") or [""])[0]
    return {
        "id": p["id"],
        "name": p["name"],
        "url": p.get("permalink"),
        "price": int(p["prices"]["price"]) / (10 ** p["prices"].get("currency_minor_unit", 2)) if p.get("prices") else None,
        "size": parse_size(size_raw),
        "size_raw": size_raw,
        "material": (attrs.get("Материал") or [None])[0],
        "colors": attrs.get("Цвет", []),
        "brand": (attrs.get("Бренд") or [None])[0],
        "categories": [c["name"] for c in p.get("categories", [])],
        "images": [i["src"] for i in p.get("images", [])],
    }


def save(prod):
    d = os.path.join(CACHE, str(prod["id"]))
    os.makedirs(d, exist_ok=True)
    for i, src in enumerate(prod["images"]):
        path = os.path.join(d, f"photo_{i}.jpg")
        if not os.path.exists(path):
            req = urllib.request.Request(src, headers=UA)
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
        if "Оправы" not in n["categories"] and "Солнцезащитные очки" not in n["categories"]:
            continue
        d = save(n)
        print(f"{n['id']}\t{n['name']}\t{n['size_raw']}\t{n['material']}\t{len(n['images'])} photo(s)\t{d}")


if __name__ == "__main__":
    sys.exit(main())
