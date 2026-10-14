"""Front views for products whose own photos have none (half of the Euro-optica catalogue: a single 3/4 shot).

In order of trust:
  1. sibling  another colour of the same model in the shop's own catalogue (same geometry, own photo);
  2. web      the same model on an optical retailer (scripts/retailer-search.mjs, Shopify shops), accepted
              only when the model code is in the title, the printed size matches and the photo is a front view.
Web photos are used for measurements only: they stay in assets-src/products/<id>/web/ with their source
and are never published. Products with no source end up in assets-src/sync/need_front.csv for the shop
to shoot a front view.
"""
import json
import os
import re
import subprocess
import time
import urllib.parse
import urllib.request

import cv2
import numpy as np

import auto
import catalog

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
SEARCH = os.path.join(ROOT, "scripts", "retailer-search.mjs")
UA = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128 Safari/537.36"}
# brands the retailers in scripts/retailer-search.mjs actually carry. Pilot 2026-10-12 on 40 random
# single-photo frames: only Götti was found (eurooptica.com); Prada, Oliver Peoples, Polaroid, Seiko and the
# distributor lines (WEST, Megapolis, Ballet, Look...) were not. Other brands are searched with web_all=True
WEB_BRANDS = {"gotti"}
RETRY_DAYS = 30  # a product with no web source is searched again after this


def _norm(s):
    return re.sub(r"[^a-z0-9]+", " ", (s or "").lower().replace("&#038;", "&")).strip()


def split_name(p):
    """'Ray-Ban RB 7235 5207' -> ('ray-ban', 'rb 7235', '5207'); 'Gotti DALTON BLKM' -> ('gotti', 'dalton', 'blkm')."""
    brand = (p.get("brand") or "").strip()
    name = p["name"].replace("&#038;", "&").strip()
    rest = name[len(brand):].strip() if brand and name.lower().startswith(brand.lower()) else name
    toks = rest.split()
    if len(toks) >= 2:
        return brand.lower(), " ".join(toks[:-1]).lower(), toks[-1].lower()
    return brand.lower(), rest.lower(), ""


def model_key(p):
    b, m, _ = split_name(p)
    return b, m


def model_tokens(model):
    """Tokens that must appear in a retailer's title/URL: codes with digits, or words of 4+ letters."""
    return [t for t in _norm(model).split() if re.search(r"\d", t) or len(t) >= 4]


# ---------------------------------------------------------------- 1. siblings in the shop's own catalogue

def sibling_front(p, cur, state):
    key = model_key(p)
    sibs = [q for k, q in cur.items() if k != str(p["id"]) and model_key(q) == key and len(q["images"]) >= 2]
    # a sibling that already built is a known good front view
    sibs.sort(key=lambda q: state.get(str(q["id"]), {}).get("status") != "built")
    for q in sibs[:4]:
        d = catalog.save(q)
        paths = [os.path.join(d, f"photo_{i}.jpg") for i in range(len(q["images"]))]
        i, score, _, _ = auto.pick_front(paths)
        if i is not None and score >= auto.FRONT_MIN and q.get("size") and p.get("size") \
                and q["size"].get("lensWidth") == p["size"].get("lensWidth") and q["size"].get("bridge") == p["size"].get("bridge"):
            return {"kind": "sibling", "path": paths[i], "product": q["id"], "name": q["name"], "front_score": score}
    return None


# ---------------------------------------------------------------- 2. optical retailers

def _size_in(text, size):
    a, dbl = size.get("lensWidth"), size.get("bridge")
    return bool(re.search(rf"\b{a}\s*[-□/x ]\s*{dbl}\b", text or ""))


def _download(url, path):
    req = urllib.request.Request(catalog.quote_url(url), headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r, open(path, "wb") as f:
        f.write(r.read())


def retailer_candidates(query):
    r = subprocess.run(["node", SEARCH, json.dumps([{"key": "q", "query": query}])], capture_output=True, text=True, cwd=ROOT, timeout=600)
    for line in r.stdout.splitlines():
        try:
            return json.loads(line)["candidates"]
        except (ValueError, KeyError):
            continue
    return []


def web_front(p, log=print, web_all=False):
    brand, model, colour = split_name(p)
    if (brand not in WEB_BRANDS and not web_all) or not p.get("size"):
        return None, "brand not carried by the known retailers"
    d = os.path.join(catalog.CACHE, str(p["id"]), "web")
    os.makedirs(d, exist_ok=True)
    src_file = os.path.join(d, "source.json")
    if os.path.exists(src_file):
        src = json.load(open(src_file))
        if src.get("path") and os.path.exists(src["path"]):
            return src, None
        if src.get("none") and time.time() - src.get("checked", 0) < RETRY_DAYS * 86400:
            return None, src.get("reason", "searched before, nothing found")
    toks = model_tokens(model)
    if not toks:
        return None, "no model code to search for"
    query = f"{brand} {' '.join(toks)}"
    log(f"{p['id']} web search: {query!r}")
    reason = "no retailer lists this model"
    colour_n = _norm(colour).replace(" ", "")
    for c in retailer_candidates(query):
        if c.get("error"):
            continue
        hay = _norm(c["title"] + " " + c["url"])
        if not all(t in hay.split() or t in hay.replace(" ", "") for t in toks):
            continue
        if not any(_size_in(v, p["size"]) for v in c["variants"]) and not _size_in(c["title"], p["size"]):
            reason = f"model found ({c['shop']}) but the size differs"
            continue
        # photos of the matching colour first (the colour code is usually in the file name)
        imgs = sorted(c["images"], key=lambda u: colour_n not in _norm(u.rsplit("/", 1)[-1]).replace(" ", "") if colour_n else 0)
        for j, url in enumerate(imgs[:8]):
            path = os.path.join(d, f"cand_{j}.jpg")
            try:
                _download(url + ("&" if "?" in url else "?") + "width=1600", path)
            except Exception:  # noqa: BLE001
                continue
            img = cv2.imread(path)
            if img is None:
                continue
            score = auto.front_view(img)[0]
            if score >= auto.FRONT_MIN:
                front = os.path.join(d, "front.jpg")
                os.replace(path, front)
                src = {"kind": "web", "path": front, "shop": c["shop"], "page": c["url"], "image": url, "title": c["title"],
                       "front_score": score, "colour_match": bool(colour_n and colour_n in _norm(url).replace(" ", "")),
                       "checked": time.time(), "note": "measurements only, never published"}
                json.dump(src, open(src_file, "w"), ensure_ascii=False, indent=1)
                for f in os.listdir(d):
                    if f.startswith("cand_"):
                        os.remove(os.path.join(d, f))
                return src, None
        reason = f"model found ({c['shop']}) but no front view among its photos"
    json.dump({"none": True, "reason": reason, "query": query, "checked": time.time()}, open(src_file, "w"), ensure_ascii=False)
    return None, reason


def own_colour(photo_dir, metal=False):
    """Frame colour on the product's own (3/4) photo, for a front view borrowed from another colour or shop."""
    img = cv2.imread(os.path.join(photo_dir, "photo_0.jpg"))
    if img is None:
        return None
    img = auto.whiten(cv2.resize(img, (800, int(img.shape[0] * 800 / img.shape[1]))))
    from extract import foreground_mask
    try:
        fg = foreground_mask(img).astype(bool)
    except ValueError:
        return None
    return dark_median(img[fg], whole=metal)


def dark_median(px, whole=False):
    """Median colour of the darker half of frame pixels (#rrggbb), or None: edge pixels blend with the
    white background and glints are white, both only lighten (see extract.rim_colour)."""
    if len(px) < 50:
        return None
    lum = cv2.cvtColor(px.reshape(-1, 1, 3).astype(np.uint8), cv2.COLOR_BGR2LAB)[:, 0, 0]
    rgb = np.median((px if whole else px[lum <= np.median(lum)]).astype(float), 0)[::-1]
    return "#%02x%02x%02x" % tuple(int(v) for v in rgb)


def find_front(p, cur, state, web=True, web_all=False, log=print):
    """Best external front view for a product without one, or (None, reason)."""
    s = sibling_front(p, cur, state)
    if s:
        return s, None
    if not web:
        return None, "no sibling with a front view"
    return web_front(p, log=log, web_all=web_all)
