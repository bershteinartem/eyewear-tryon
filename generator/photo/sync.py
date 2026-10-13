"""Shop catalogue -> per-product 3D frames -> try-on catalogue, in one incremental run.

  generator/.venv/bin/python generator/photo/sync.py --limit 40          # crawl, build 40 new frames, publish
  generator/.venv/bin/python generator/photo/sync.py --no-crawl --ids 121404,76267
  generator/.venv/bin/python generator/photo/sync.py --publish-only
  generator/.venv/bin/python generator/photo/sync.py --publish-only --reject 58228     # after looking at the QA sheet
  generator/.venv/bin/python generator/photo/sync.py --no-crawl --ids 63587 --approve 63587  # build despite warnings
  generator/.venv/bin/python generator/photo/sync.py --single --limit 100   # also one-photo products (sources.py)

Steps:
  1. crawl   Store API, every in-stock frame (the API hides sold-out products) -> assets-src/sync/catalog.json;
             diff against the previous crawl: new, changed (photos/size/material), gone (sold out)
  2. markup  per product: download photos, pick the front view, extract the lens contour in mm,
             classify shape, construction and finish (auto.py); doubtful products go to review
  3. build   one Blender run for the batch (build.py --spec), meshopt compression, thumbnails
     + assets-src/sync/qa-<time>.jpg: shop photo next to the generated frame, for a quick human pass
  4. publish public/sku/catalog.json with in-stock products that have a model; sold-out ones drop out,
             their models stay cached so a restock doesn't rebuild them

State per product lives in assets-src/sync/state.json; a product is rebuilt only when its model_hash
(photos + size + material + colours) changes.
"""
import argparse
import html
import json
import os
import random
import subprocess
import sys
import time

import cv2
import numpy as np


HERE = os.path.dirname(os.path.abspath(__file__))
GEN = os.path.dirname(HERE)
ROOT = os.path.dirname(GEN)
sys.path.insert(0, HERE)
import auto  # noqa: E402
import catalog  # noqa: E402
import sources  # noqa: E402
from extract import draw_debug  # noqa: E402

SYNC = os.path.join(ROOT, "assets-src", "sync")
STATE = os.path.join(SYNC, "state.json")
CATALOG_RAW = os.path.join(SYNC, "catalog.json")
REVIEW = os.path.join(SYNC, "needs_review.json")
RAW_MODELS = os.path.join(SYNC, "models-raw")
PUBLIC = os.path.join(ROOT, "public", "sku")
BLENDER = os.environ.get("BLENDER", "/Applications/Blender.app/Contents/MacOS/Blender")

FINISH_RU = {
    "acetate_black": "Чёрный", "acetate_tortoise": "Черепаховый", "acetate_havana": "Гавана", "acetate_honey": "Медовый",
    "acetate_crystal": "Прозрачный", "acetate_burgundy": "Бордовый", "acetate_navy": "Тёмно-синий",
    "metal_gold": "Золото", "metal_silver": "Серебро", "metal_gunmetal": "Графит", "metal_rose": "Розовое золото",
    "metal_black": "Чёрный металл",
}
SWATCH = {**auto.PHOTO_FINISH["acetate"], **auto.PHOTO_FINISH["metal"]}


def log(*a):
    print("[sync]", *a, flush=True)


def load(path, default):
    return json.load(open(path)) if os.path.exists(path) else default


def dump(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


# ---------------------------------------------------------------- 1. crawl

def crawl(base):
    prods = {}
    for raw in catalog.iter_products(base, log=log):
        n = catalog.normalise(raw)
        if n["in_stock"]:
            prods[str(n["id"])] = n
    return prods


def diff(prev, cur):
    new = [k for k in cur if k not in prev]
    gone = [k for k in prev if k not in cur]
    changed = [k for k in cur if k in prev and prev[k]["model_hash"] != cur[k]["model_hash"]]
    return new, changed, gone


# ---------------------------------------------------------------- 2. markup

def select(cur, state, limit, ids, seed, single=False):
    if ids:
        # a rejected product stays off until the shop changes it (or --approve)
        return [i for i in ids if i in cur and not (state.get(i, {}).get("status") == "rejected"
                                                     and state[i].get("model_hash") == cur[i]["model_hash"])]
    todo = [k for k, p in cur.items()
            if state.get(k, {}).get("model_hash") != p["model_hash"]  # never tried, or the product changed
            and p.get("size") and p["size"].get("bridge") and (len(p["images"]) >= 2 or single)
            # sunglasses too: SAM (segment.py) separates tinted lenses from the frame
            and set(p.get("categories", [])) & {"Оправы", "Солнцезащитные очки"}]
    # spread the first batches over brands and materials instead of 40 frames of one collection
    rnd = random.Random(seed)
    rnd.shuffle(todo)
    by_brand = {}
    for k in todo:
        by_brand.setdefault(cur[k].get("brand") or "", []).append(k)
    out = []
    while len(out) < limit and any(by_brand.values()):
        for b in list(by_brand):
            if by_brand[b] and len(out) < limit:
                out.append(by_brand[b].pop())
    # products with two photos first: their front views grow the library the 3/4 reconstructions snap to
    return sorted(out, key=lambda k: len(cur[k]["images"]) < 2)


def spec_for(ref_path, res, specs):
    a = res["auto"]
    cons = a["construction"]
    bases = auto.CONSTRUCTION_BASES[cons]
    base = a["shape"] if a["shape"] in bases else min(bases, key=lambda k: a["shape_distances"][k])
    spec = json.loads(json.dumps(specs[base]))
    size = res["_size"]
    spec.update({
        "name_ru": res["product"]["name"],
        "construction": cons,
        "ref": ref_path,
        "A": size["lensWidth"],
        "DBL": size["bridge"],
        "temple": size.get("templeLength") or spec["temple"],
    })
    spec.pop("B", None)  # the photo gives the lens height
    spec["material"] = {k2: v for k2, v in a["finish"].items() if k2 != "color"}
    if cons == "metal":
        spec["material"]["tips"] = "acetate_black"
    return spec, base


def base_model(p, d):
    """State for a product without measured geometry: the widget's base model of a shape class, scaled to
    the printed size (approximateModel in the catalogue). Shape class from the material, colour from the
    product's own photo and colour words."""
    cons = "metal" if "металл" in (p.get("material") or "").lower() else "acetate"
    colour = sources.own_colour(d) or "#222222"
    return {"status": "base", "tier": "base", "construction": cons, "shape": "oval" if cons == "metal" else "rectangle",
            "finish": auto.finishes_of(cons, (p.get("colors") or []) + (p.get("main_colors") or []), colour)}


def product_extras(p, d, res, debug, work, src=None):
    """Front texture from the product's own front photo (acetate fronts) and the temple colour from its
    3/4 photo when it differs from the front (two-tone frames)."""
    import texture
    import threequarter
    out = {}
    a = res["auto"]
    # never from a retailer's photo: those are for measurements only and are not published
    own_photo = not src or src.get("kind") == "sibling"
    if own_photo and a.get("source") == "front" and "L" in debug and a["construction"] != "metal" and a["finish"]["front"] != "acetate_crystal":
        tex, box = texture.make(work, debug, res)
        os.makedirs(os.path.join(PUBLIC, "tex"), exist_ok=True)
        cv2.imwrite(os.path.join(PUBLIC, "tex", f"{p['id']}.jpg"), tex, [cv2.IMWRITE_JPEG_QUALITY, 82])
        out["texture_box"] = box
    others = [i for i in range(len(p["images"])) if i != a.get("photo")] if a.get("source") == "front" else [a.get("photo", 0)]
    for i in others:
        img = cv2.imread(os.path.join(d, f"photo_{i}.jpg"))
        if img is None:
            continue
        tc = threequarter.temple_colour(auto.whiten(img) if auto.background_level(img) < 245 else img)
        front_c = a["finish"].get("color") or res["rim_colour"]
        if tc and float(np.linalg.norm(auto._lab(tc) - auto._lab(front_c))) > 25:
            out["temples_colour"] = tc
        break
    return out


def update_library(state):
    """Real front contours (unit width) of every exact model: the shape prior for 3/4 reconstructions."""
    import threequarter
    lib = []
    for k, st in state.items():
        if st.get("status") == "built" and st.get("tier", "exact") == "exact":
            try:
                ref = json.load(open(os.path.join(catalog.CACHE, k, "ref.json")))
            except (FileNotFoundError, ValueError):
                continue
            u = threequarter._unit(np.asarray(ref["lens_contour"], float))
            lib.append({"id": k, "lens": np.round(u[::2], 4).tolist()})
    dump(threequarter.LIBRARY, lib)
    return len(lib)


_W = {}  # per-worker context for _mark_one (set by _init_worker)


def _init_worker(cur, state, approve, web, web_all):
    import threequarter
    _W.update(cur=cur, state=state, approve=approve, web=web, web_all=web_all,
              specs=json.load(open(os.path.join(GEN, "specs.json"))), library=threequarter.load_library())


def _mark_one(k):
    """Markup of one product -> (id, state entry, generator spec or None, log lines). Pure apart from the
    product's own cache folder, so it runs in worker processes."""
    cur, state, approve, web, web_all = _W["cur"], _W["state"], _W["approve"], _W["web"], _W["web_all"]
    specs, library = _W["specs"], _W["library"]
    out = []
    try:
        return _mark_one_inner(k, cur, state, approve, web, web_all, specs, library, out)
    except Exception as e:  # noqa: BLE001  never lose a whole batch to one product
        return k, {"model_hash": cur[k]["model_hash"], "name": cur[k]["name"], "status": "skipped",
                   "reason": f"crash: {type(e).__name__}: {e}"[:200]}, None, out + [f"{k} crash: {e}"]


def _mark_one_inner(k, cur, state, approve, web, web_all, specs, library, out):
    p = cur[k]
    d = catalog.save(p)
    st = {"model_hash": p["model_hash"], "name": p["name"], "tried": time.strftime("%Y-%m-%d %H:%M")}
    src = None
    try:
        try:
            res, debug, work = auto.markup(p, d)
        except ValueError as e:
            if not str(e).startswith("no front view"):
                raise
            # no front view of its own: another colour of the model, or the model on a retailer
            src, why = sources.find_front(p, cur, state, web=web, web_all=web_all, log=out.append)
            if src:
                res, debug, work = auto.markup(p, d, front=src["path"], colour_hex=sources.own_colour(d))
            else:
                # last geometric resort: the product's own 3/4 photo
                res, debug, work = auto.markup_34(p, d, library)
                src = {"kind": "3/4", "path": os.path.join(d, f"photo_{res['auto']['photo']}.jpg")}
                st["need_front"] = True  # a real front view would still be better
                if res["warnings"] and k not in approve:
                    raise ValueError(f"{e}; elsewhere: {why}; 3/4: {'; '.join(res['warnings'])}") from None
    except Exception as e:  # noqa: BLE001  no measured geometry: the base model of the shape, honestly flagged
        st.update(base_model(p, d), reason=str(e)[:200], need_front=st.get("need_front") or str(e).startswith("no front view"))
        out.append(f"{k} base model ({st['shape']}): {st['reason'][:120]}")
        return k, st, None, out
    if res["warnings"] and k not in approve:
        # a doubtful measurement never ships as exact: the 3/4 reconstruction if it is clean, else the
        # base model; the product stays in the review queue so a person can --approve the measurement
        doubt = "; ".join(res["warnings"])
        st["review_reason"] = doubt
        alt = None
        if res["auto"].get("source") != "3/4":
            try:
                alt = auto.markup_34(p, d, library)
            except Exception:  # noqa: BLE001
                alt = None
        if alt and not alt[0]["warnings"]:
            res, debug, work = alt
            src = {"kind": "3/4", "path": os.path.join(d, f"photo_{res['auto']['photo']}.jpg")}
            res["notes"].append(f"front measurement doubtful ({doubt}), 3/4 used instead")
        else:
            st.update(base_model(p, d), reason=doubt[:200])
            out.append(f"{k} base model ({st['shape']}), doubtful measurement: {doubt[:120]}")
            return k, st, None, out
    res["_size"] = p["size"]
    ref_path = os.path.join(d, "ref.json")
    if "L" in debug:
        draw_debug(work, {"_debug": debug}, os.path.join(d, "debug.png"))
    extras = product_extras(p, d, res, debug, work, src)
    spec, base = spec_for(ref_path, res, specs)
    res.pop("_size")
    json.dump(res, open(ref_path, "w"), ensure_ascii=False, indent=1)
    a = res["auto"]
    blocking = res["warnings"] and k not in approve
    st.update(status="review" if blocking else "marked", shape=a["shape"], base=base,
              construction=a["construction"], finish=a["finish"], photo=a["photo"], front_score=a.get("front_score"),
              tier="reconstructed" if a.get("source") == "3/4" else "exact",
              warnings=res["warnings"], notes=res["notes"], dbl=[res["DBL_listed"], res["DBL_measured"]], B=res["B"],
              photo_source={k2: v for k2, v in src.items() if k2 != "checked"} if src else {"kind": "own"},
              photo_path=src["path"] if src else os.path.join(d, f"photo_{a['photo']}.jpg"), **extras)
    out.append(f"{k} {st['status']} [{st['photo_source']['kind']}]: {a['shape']} ({a['shape_confidence']}) {a['construction']} {a['finish']} "
               f"B={res['B']} DBL {res['DBL_listed']}/{res['DBL_measured']} {'; '.join(res['warnings'])}")
    return k, st, (None if blocking else spec), out


def do_markup(keys, cur, state, approve=(), web=True, web_all=False, workers=4):
    """Markup of a batch, in parallel worker processes (SAM and the photo maths are CPU-bound)."""
    batch = {}
    args = (cur, state, set(approve), web, web_all)
    if workers > 1 and len(keys) > 1:
        from concurrent.futures import ProcessPoolExecutor
        with ProcessPoolExecutor(max_workers=workers, initializer=_init_worker, initargs=args) as ex:
            results = list(ex.map(_mark_one, keys, chunksize=4))
    else:
        _init_worker(*args)
        results = [_mark_one(k) for k in keys]
    for k, st, spec, lines in results:
        state[k] = st
        if spec is not None:
            batch[k] = spec
        for ln in lines:
            log(ln)
    return batch


# ---------------------------------------------------------------- 3. build

def build(batch, state, workers=4):
    """Blender in `workers` parallel processes, each on its own part of the batch and its own folder."""
    if not batch:
        return
    os.makedirs(RAW_MODELS, exist_ok=True)
    thumbs = os.path.join(PUBLIC, "thumbs")
    keys = list(batch)
    n = max(1, min(workers, len(keys)))
    parts = [keys[i::n] for i in range(n)]
    procs = []
    log(f"blender: {len(batch)} frame(s) in {n} process(es)")
    for i, part in enumerate(parts):
        out_dir = os.path.join(RAW_MODELS, f"part{i}")
        os.makedirs(out_dir, exist_ok=True)
        spec_file = os.path.join(out_dir, "specs.json")
        dump(spec_file, {k: batch[k] for k in part})
        cmd = [BLENDER, "-b", "--factory-startup", "--python-exit-code", "1", "-P", os.path.join(GEN, "build.py"), "--",
               "--spec", spec_file, "--shape", ",".join(part), "--out", out_dir, "--thumbs", thumbs]
        logf = open(os.path.join(out_dir, "blender.log"), "w")
        procs.append((subprocess.Popen(cmd, stdout=logf, stderr=subprocess.STDOUT), logf, out_dir))
    report = {}
    for proc, logf, out_dir in procs:
        code = proc.wait()
        logf.close()
        if code != 0:
            log(open(os.path.join(out_dir, "blender.log")).read()[-3000:])
            raise SystemExit("blender failed")
        report.update(load(os.path.join(out_dir, "generator-report.json"), {}))
        for f in os.listdir(out_dir):
            if f.endswith(".glb"):
                os.replace(os.path.join(out_dir, f), os.path.join(RAW_MODELS, f))
    made = [k for k in batch if report.get(k, {}).get("ok") is not None and os.path.exists(os.path.join(RAW_MODELS, f"{k}.glb"))
            and "error" not in report.get(k, {})]
    if made:
        subprocess.run(["node", os.path.join(ROOT, "scripts", "optimize-models.mjs"), RAW_MODELS, PUBLIC, *[f"{k}.glb" for k in made]],
                       check=True, cwd=ROOT, capture_output=True)
    for k in batch:
        rep = report.get(k, {})
        ok = rep.get("ok", False) and os.path.exists(os.path.join(PUBLIC, f"{k}.glb"))
        state[k].update(status="built" if ok else "review", built=time.strftime("%Y-%m-%d %H:%M"),
                        checks={c: v for c, v in rep.get("checks", {}).items()} if not ok else None,
                        bytes=os.path.getsize(os.path.join(PUBLIC, f"{k}.glb")) if ok else None)
        if not ok:
            state[k].setdefault("warnings", []).append(rep.get("error") or "generator self-check failed")


def qa_sheet(keys, state, path):
    """Shop photo (front view) | generated frame, one row per product, true aspect ratios."""
    rows = []
    for k in keys:
        st = state[k]
        if st.get("status") != "built":
            continue
        photo = cv2.imread(st.get("photo_path") or os.path.join(catalog.CACHE, k, f"photo_{st['photo']}.jpg"))
        thumb = cv2.imread(os.path.join(PUBLIC, "thumbs", f"{k}.png"), cv2.IMREAD_UNCHANGED)
        if photo is None or thumb is None:
            continue
        a = thumb[..., 3:4] / 255.0
        thumb = (thumb[..., :3] * a + 255 * (1 - a)).astype(np.uint8)
        H = 170
        fit = lambda im: cv2.resize(im, (int(im.shape[1] * H / im.shape[0]), H), interpolation=cv2.INTER_AREA)  # noqa: E731
        ph, th = fit(photo), fit(thumb)
        ph, th = ph[:, : min(ph.shape[1], 420)], th[:, : min(th.shape[1], 420)]
        row = np.full((H + 22, 860, 3), 255, np.uint8)
        row[22:, : ph.shape[1]] = ph
        row[22:, 440: 440 + th.shape[1]] = th
        src = (st.get("photo_source") or {}).get("kind", "own")
        label = f"{k}  [{src}]  {st['shape']}  {st['construction']}  {st['finish']['front']}  {st['name'][:34]}"
        cv2.putText(row, label.encode("ascii", "replace").decode(), (4, 15), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 0, 200), 1)
        rows.append(row)
    if rows:
        cv2.imwrite(path, np.vstack(rows), [cv2.IMWRITE_JPEG_QUALITY, 85])
        log(f"QA sheet: {os.path.relpath(path, ROOT)} ({len(rows)} frame(s))")


# ---------------------------------------------------------------- 4. publish

def product_entry(k, p, st, models_url):
    fin = st["finish"]
    f = fin["front"]
    size = {k2: v for k2, v in p["size"].items() if v}
    name = ", ".join(p.get("colors") or []) or FINISH_RU.get(f, f)
    variant = {"id": "default", "name": name[:1].upper() + name[1:], "swatch": fin.get("color") or SWATCH.get(f, "#222"),
               "front": f, "temples": fin.get("temples", f)}
    if fin.get("color"):
        variant["color"] = fin["color"]
    if fin.get("metal"):
        variant["metal"] = fin["metal"]
    if st.get("temples_colour"):
        variant["templesColor"] = st["temples_colour"]
    if st.get("texture_box") and st.get("tier") == "exact":
        variant["texture"] = {"url": f"{models_url}tex/{k}.jpg", "box": st["texture_box"]}
    lens = "sun_gray_gradient" if "Солнцезащитные очки" in p.get("categories", []) else "clear"
    variant["lens"] = lens
    out = {
        "id": k, "name": html.unescape(p["name"]), "shape": st["shape"], "price": p.get("price"), "currency": "₽",
        "url": p.get("url"), "size": size, "approximateModel": st.get("tier") == "base",
        "modelSource": st.get("tier", "exact"), "variants": [variant],
    }
    if st.get("tier") != "base":
        out["model"] = f"{models_url}{k}.glb"
    if p["images"]:
        out["image"] = p["images"][0]
    return out


def publish(cur, state, models_url):
    items = [product_entry(k, cur[k], st, models_url) for k, st in state.items()
             if st.get("status") in ("built", "base") and k in cur]
    dump(os.path.join(PUBLIC, "catalog.json"), {"products": items, "generated": time.strftime("%Y-%m-%d %H:%M")})
    review = {k: st for k, st in state.items() if st.get("status") == "review" or (st.get("review_reason") and st.get("status") != "rejected")}
    dump(REVIEW, review)
    # products only a new front-view photo can fix: a list for the shop's photographer
    import csv
    with open(os.path.join(SYNC, "need_front.csv"), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["id", "name", "url", "reason"])
        for k, st in state.items():
            if st.get("need_front") and k in cur:
                w.writerow([k, html.unescape(cur[k]["name"]), cur[k].get("url"), st.get("reason", "")[:120]])
    return items, review


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="https://euro-optica.ru")
    ap.add_argument("--limit", type=int, default=40)
    ap.add_argument("--ids", help="comma-separated product ids (rebuilds them even if unchanged)")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--no-crawl", action="store_true", help="reuse assets-src/sync/catalog.json")
    ap.add_argument("--publish-only", action="store_true")
    ap.add_argument("--reject", help="comma-separated ids to take off the try-on catalogue (until the product changes)")
    ap.add_argument("--approve", help="comma-separated ids to build despite markup warnings")
    ap.add_argument("--no-web", action="store_true", help="don't look for front views on retailer sites")
    ap.add_argument("--web-all", action="store_true", help="search retailers for every brand, not only sources.WEB_BRANDS")
    ap.add_argument("--single", action="store_true", help="also try products with one (3/4) photo: front from siblings / retailers")
    ap.add_argument("--models-url", default="/sku/", help="URL prefix of the GLBs in the published catalogue")
    a = ap.parse_args()

    prev = load(CATALOG_RAW, {})
    state = load(STATE, {})
    if a.no_crawl or a.publish_only:
        cur = prev
    else:
        cur = crawl(a.base)
        new, changed, gone = diff(prev, cur)
        log(f"in stock: {len(cur)}, new {len(new)}, changed {len(changed)}, sold out/removed {len(gone)}")
        dump(CATALOG_RAW, cur)
    for k in (a.reject or "").split(","):
        if k in state:
            state[k].update(status="rejected", rejected=time.strftime("%Y-%m-%d %H:%M"))
            log(f"{k} rejected")
    if not a.publish_only:
        ids = a.ids.split(",") if a.ids else None
        keys = select(cur, state, a.limit, ids, a.seed, single=a.single)
        log(f"markup: {len(keys)} product(s)")
        batch = do_markup(keys, cur, state, approve=set((a.approve or "").split(",")) - {""}, web=not a.no_web, web_all=a.web_all)
        dump(STATE, state)
        build(batch, state)
        log(f"lens library: {update_library(state)} real front contour(s)")
        qa_sheet(list(batch), state, os.path.join(SYNC, f"qa-{time.strftime('%Y%m%d-%H%M')}.jpg"))
    dump(STATE, state)
    items, review = publish(cur, state, a.models_url)
    counts = {}
    for st in state.values():
        counts[st.get("status")] = counts.get(st.get("status"), 0) + 1
    log(f"published {len(items)} frame(s); state {counts}; review queue {len(review)} -> {os.path.relpath(REVIEW, ROOT)}")


if __name__ == "__main__":
    sys.exit(main())
