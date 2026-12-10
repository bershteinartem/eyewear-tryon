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
import colour  # noqa: E402
import sources  # noqa: E402
from extract import draw_debug  # noqa: E402

SYNC = os.path.join(ROOT, "assets-src", "sync")
STATE = os.path.join(SYNC, "state.json")
CATALOG_RAW = os.path.join(SYNC, "catalog.json")
SEE_THROUGH = ("acetate_crystal", "acetate_tint")
REVIEW = os.path.join(SYNC, "needs_review.json")
RAW_MODELS = os.path.join(SYNC, "models-raw")
PUBLIC = os.path.join(ROOT, "public", "sku")
BLENDER = os.environ.get("BLENDER", "/Applications/Blender.app/Contents/MacOS/Blender")

FINISH_RU = {
    "acetate_black": "Чёрный", "acetate_tortoise": "Черепаховый", "acetate_havana": "Гавана", "acetate_honey": "Медовый",
    "acetate_crystal": "Прозрачный", "acetate_burgundy": "Бордовый", "acetate_navy": "Тёмно-синий",
    "acetate_tint": "Полупрозрачный",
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


def thinnest_rim(res):
    """5th percentile of the rim width (mm) around the lens, from the measured outer and lens contours."""
    lens = np.asarray(res.get("lens_contour") or [], float)
    outer = np.asarray(res.get("outer_contour") or [], float)
    if len(lens) < 8 or len(outer) < 8:
        return None
    def polar(q):
        ang = np.arctan2(q[:, 1], q[:, 0])
        o = np.argsort(ang)
        return ang[o], np.hypot(q[:, 0], q[:, 1])[o]
    a = np.linspace(-np.pi, np.pi, 180, endpoint=False)
    al, rl = polar(lens)
    ao, ro = polar(outer)
    rim = np.interp(a, ao, ro, period=2 * np.pi) - np.interp(a, al, rl, period=2 * np.pi)
    return float(np.percentile(rim, 5))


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
    # the edge rounding eats `bevel` from both sides of the rim; on a thin rim (kids' frames, 1.5 mm at
    # the bottom) the base shape's bevel would leave nothing and the front breaks into islands
    thin = thinnest_rim(res)
    if thin is not None:
        spec["bevel"] = round(float(min(spec.get("bevel", 1.0), max(0.2, 0.3 * thin))), 2)
    spec["material"] = {k2: v for k2, v in a["finish"].items() if k2 not in ("color", "photo")}
    if cons == "acetate":
        # front plate thickness follows the rim: thin kids' / slim fronts, ordinary ones, chunky slabs
        med = res["rim_mm"]["median"]
        spec["depth"] = 3.6 if med < 3.0 else (6.0 if med > 6.0 else max(spec.get("depth", 4.6), 4.4))
    topo = res.get("topology") or {}
    if topo.get("rim") in ("semi", "none"):
        spec["rim_type"] = topo["rim"]
        if cons == "acetate":  # an acetate bar over a semi-rimless lens: the browline brow without its wire
            spec["construction"] = "browline"
            spec.setdefault("brow_cut", 0.0)
            spec.setdefault("pads", {"y": -3.0})  # browline fronts sit on pad arms; acetate bases have none
            b = spec.get("bridge", {})
            spec["bridge"] = {**b, "y": b.get("y", b.get("cy", 6.0)), "rise": b.get("rise", 1.8)}
    if topo.get("top_bar"):
        spec["bridge"] = {**spec.get("bridge", {}), "type": "double", "top_y": topo["top_bar"]["y_mm"]}
        spec["bridge"].setdefault("y", 6.0)
        spec["bridge"].setdefault("rise", 1.8)
    if cons == "metal":
        spec["material"]["tips"] = "acetate_black"
    return spec, base


def base_model(p, d):
    """State for a product without measured geometry: the widget's base model of a shape class, scaled to
    the printed size (approximateModel in the catalogue). Shape class from the material, colour from the
    product's own photo and colour words."""
    m = (p.get("material") or "").lower()
    # "Комби" (combined) without a measurement: most are metal fronts with plastic temples (hand labels:
    # 36 of 52; for base models 12 of 16, colour words don't tell)
    cons = "metal" if "металл" in m or "комби" in m else "acetate"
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
    if own_photo and a.get("source") == "front" and "L" in debug and a["construction"] != "metal" \
            and a["finish"]["front"] not in ("acetate_crystal", "acetate_tint"):  # see-through: one tint, no baked photo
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
        if tc and float(np.linalg.norm(auto._lab(tc) - auto._lab(res["rim_colour"]))) > 25:
            # both are photo colours; the temples get the material colour that renders like the photo
            out["temples_colour"] = colour.material_colour(tc, "metal" if a["construction"] == "metal" else "glossy")
        break
    return out


def update_library(state):
    """Real fronts of every exact model (unit lens width): lens contour, outer edge and bridge, the shape
    prior for 3/4 reconstructions (threequarter.snap / fit_plate)."""
    import threequarter
    lib = []
    for k, st in state.items():
        if st.get("status") == "built" and st.get("tier", "exact") == "exact":
            try:
                ref = json.load(open(os.path.join(catalog.CACHE, k, "ref.json")))
            except (FileNotFoundError, ValueError):
                continue
            lib.append(threequarter.plate_entry(k, ref, st.get("construction")))
    dump(threequarter.LIBRARY, lib)
    return len(lib)


_W = {}  # per-worker context for _mark_one (set by _init_worker)


def _init_worker(cur, state, approve, web, web_all):
    import threequarter
    _W.update(cur=cur, state=state, approve=approve, web=web, web_all=web_all,
              specs=json.load(open(os.path.join(GEN, "specs.json"))), library=threequarter.load_plates())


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
              photo_path=src["path"] if src else os.path.join(d, f"photo_{a['photo']}.jpg"),
              rim=(res.get("topology") or {}).get("rim", "full"), double_bridge=bool((res.get("topology") or {}).get("top_bar")), **extras)
    out.append(f"{k} {st['status']} [{st['photo_source']['kind']}]: {a['shape']} ({a['shape_confidence']}) {a['construction']} {a['finish']} "
               f"B={res['B']} DBL {res['DBL_listed']}/{res['DBL_measured']} {'; '.join(res['warnings'])}")
    return k, st, (None if blocking else spec), out


def do_markup(keys, cur, state, approve=(), web=True, web_all=False, workers=4, quiet=False):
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
        for ln in lines if not quiet else ():
            log(ln)
    return batch


def refinish(keys, cur, state, workers=4):
    """New colours and finishes without touching geometry: the markup runs again (photo colour, temple
    colour, front texture), and only those results replace the old ones. A product whose markup now
    lands on a different tier or construction keeps its old finish: that change needs a rebuild."""
    keys = [k for k in keys if k in cur and state.get(k, {}).get("status") in ("built", "base")]
    base = [k for k in keys if state[k]["status"] == "base"]
    for k in base:
        state[k]["finish"] = base_model(cur[k], os.path.join(catalog.CACHE, k))["finish"]
    rest = [k for k in keys if k not in set(base)]
    snap = {k: dict(state[k]) for k in rest}
    fresh = dict(state)  # the other products stay as context (front views borrowed from siblings)
    do_markup(rest, cur, fresh, web=False, workers=workers, quiet=True)
    same = 0
    for k in rest:
        old, new = snap[k], fresh.get(k, {})
        if new.get("finish") and new.get("tier") == old.get("tier") and new.get("construction") == old.get("construction"):
            old["finish"] = new["finish"]
            for f in ("temples_colour", "texture_box"):
                if f in new:
                    old[f] = new[f]
                else:
                    old.pop(f, None)
            same += 1
        state[k] = old
    log(f"refinish: {len(base)} base model(s), {same}/{len(rest)} built model(s) with new colours")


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
    log(f"blender: {len(batch)} frame(s) in {n} process(es)")
    def launch(i, part):
        out_dir = os.path.join(RAW_MODELS, f"part{i}")
        os.makedirs(out_dir, exist_ok=True)
        for f in ("current.txt", "generator-report.json"):
            if os.path.exists(os.path.join(out_dir, f)):
                os.remove(os.path.join(out_dir, f))
        spec_file = os.path.join(out_dir, "specs.json")
        dump(spec_file, {k: batch[k] for k in part})
        cmd = [BLENDER, "-b", "--factory-startup", "--python-exit-code", "1", "-P", os.path.join(GEN, "build.py"), "--",
               "--spec", spec_file, "--shape", ",".join(part), "--out", out_dir, "--thumbs", thumbs]
        logf = open(os.path.join(out_dir, "blender.log"), "a")
        return subprocess.Popen(cmd, stdout=logf, stderr=subprocess.STDOUT), logf, out_dir

    report = {}
    pending = {i: part for i, part in enumerate(parts)}
    running = {i: launch(i, part) for i, part in pending.items()}
    while running:
        for i, (proc, logf, out_dir) in list(running.items()):
            if proc.poll() is None:
                continue
            logf.close()
            del running[i]
            done = load(os.path.join(out_dir, "generator-report.json"), {})
            report.update(done)
            for f in os.listdir(out_dir):
                if f.endswith(".glb"):
                    os.replace(os.path.join(out_dir, f), os.path.join(RAW_MODELS, f))
            if proc.returncode == 0:
                continue
            # Blender itself crashed: the product in work goes without a model, the rest of the part resumes
            cur = open(os.path.join(out_dir, "current.txt")).read().strip() if os.path.exists(os.path.join(out_dir, "current.txt")) else None
            if cur:
                report[cur] = {"ok": False, "error": "Blender crashed on this frame", "checks": {}}
                log(f"blender crashed on {cur}, resuming the rest of part {i}")
            rest = [k for k in pending[i] if k not in report]
            if rest and cur:
                pending[i] = rest
                running[i] = launch(i, rest)
            elif rest:
                log(open(os.path.join(out_dir, "blender.log")).read()[-3000:])
                raise SystemExit("blender failed")
        time.sleep(1)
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


def accept(ids, state):
    """Publish models a person checked although the generator's self-check flagged them (e.g. a few
    thousand triangles over the budget): compress the existing raw GLB, no rebuild. A built model listed only
    for its silhouette is already published: it just leaves the review queue."""
    for k in ids:
        st = state.get(k, {})
        if st.get("status") in ("built", "base") and st.get("review_reason"):
            st.setdefault("notes", []).append(f"accepted by a person despite: {st.pop('review_reason')}")
            st["accepted"] = time.strftime("%Y-%m-%d %H:%M")
            log(f"{k} accepted")
    ids = [k for k in ids if state.get(k, {}).get("status") == "review" and os.path.exists(os.path.join(RAW_MODELS, f"{k}.glb"))]
    if not ids:
        return
    subprocess.run(["node", os.path.join(ROOT, "scripts", "optimize-models.mjs"), RAW_MODELS, PUBLIC, *[f"{k}.glb" for k in ids]],
                   check=True, cwd=ROOT, capture_output=True)
    for k in ids:
        st = state[k]
        st.update(status="built", accepted=time.strftime("%Y-%m-%d %H:%M"), bytes=os.path.getsize(os.path.join(PUBLIC, f"{k}.glb")))
        st.setdefault("notes", []).append(f"accepted by a person despite: {'; '.join(st.get('warnings') or [])}")
        st["warnings"] = []
        log(f"{k} accepted")


def review_page(state, ids=None):
    """Local HTML page for the review queue (or the given ids): product photo, generated model, reason, choice."""
    rows = []
    for k, st in state.items():
        if (ids and k not in ids) or (not ids and st.get("status") != "review"):
            continue
        d = os.path.join(catalog.CACHE, k)
        try:
            prod = json.load(open(os.path.join(d, "product.json")))
        except FileNotFoundError:
            continue
        photos = [os.path.join(d, f"photo_{i}.jpg") for i in range(len(prod.get("images", [])))]
        reason = "; ".join(st.get("warnings") or []) or st.get("reason", "")
        checks = st.get("checks") or {}
        if reason == "generator self-check failed" and checks:
            failed = [c for c, ok in checks.items() if ok is False]
            reason = "не прошла самопроверку: " + ", ".join(failed)
            if failed == ["triangles"]:
                reason = ("в модели больше 40 000 треугольников. Обычно это значит рваный контур (шипы, лишние куски): "
                          "сравните форму модели с фото")
        if st.get("status") == "built" and not st.get("warnings"):
            reason = "пересобрана после исправлений, самопроверку прошла: сравните форму с фото"
        rows.append({
            "id": k, "name": html.unescape(st.get("name", "")), "url": prod.get("url"), "size": prod.get("size_raw"),
            "tier": {"exact": "по фронту", "reconstructed": "по фото 3/4"}.get(st.get("tier"), st.get("tier") or ""),
            "reason": reason, "photos": ["file://" + p for p in photos if os.path.exists(p)],
            "model": "file://" + os.path.join(PUBLIC, "thumbs", f"{k}.png"),
        })
    # a new set of models = a new round of choices (the page keeps them in the browser per round)
    page = REVIEW_HTML.replace("__ROWS__", json.dumps(rows, ensure_ascii=False)).replace("__ROUND__", json.dumps(time.strftime("%Y%m%d-%H%M%S")))
    path = os.path.join(SYNC, "review.html")
    with open(path, "w") as f:
        f.write(page)
    return path


REVIEW_HTML = """<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Проверка оправ</title>
<style>
  :root { --ink: #1d1f24; --muted: #6b6f78; --line: #e4e6ea; --bg: #ffffff; --panel: #f5f6f8; --ok: #1f7a4d; --no: #b3261e; color-scheme: light;
          font: 15px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--ink); background: var(--bg); }
  body { margin: 0; padding-bottom: 120px; }
  header { padding: 20px 24px 8px; }
  h1 { font-size: 22px; margin: 0 0 4px; letter-spacing: -0.01em; }
  header p { margin: 0; color: var(--muted); max-width: 70ch; }
  .tools { display: flex; gap: 8px; padding: 12px 24px; flex-wrap: wrap; }
  button { min-height: 40px; padding: 0 14px; border-radius: 10px; border: 1px solid var(--line); background: var(--bg); font: inherit; cursor: pointer; }
  button:active { transform: scale(0.97); }
  main { display: grid; gap: 12px; padding: 0 24px; }
  .card { border: 1px solid var(--line); border-radius: 14px; padding: 14px; display: grid; gap: 10px; }
  .card[data-choice="accept"] { border-color: var(--ok); box-shadow: inset 4px 0 0 var(--ok); }
  .card[data-choice="reject"] { border-color: var(--no); box-shadow: inset 4px 0 0 var(--no); }
  .head { display: flex; justify-content: space-between; gap: 12px; align-items: baseline; flex-wrap: wrap; }
  .head b { font-size: 16px; }
  .head a { color: var(--muted); font-size: 13px; }
  .meta { color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
  .reason { font-size: 14px; }
  .imgs { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 8px; }
  figure { margin: 0; background: var(--panel); border-radius: 10px; padding: 6px; }
  figure img { width: 100%; height: 150px; object-fit: contain; display: block; }
  figcaption { font-size: 12px; color: var(--muted); padding: 4px 2px 0; }
  .act { display: flex; gap: 8px; }
  .act button[aria-pressed="true"].a { background: var(--ok); color: #fff; border-color: var(--ok); }
  .act button[aria-pressed="true"].r { background: var(--no); color: #fff; border-color: var(--no); }
  .act button[aria-pressed="true"].b { background: var(--ink); color: #fff; border-color: var(--ink); }
  .card[data-choice="base"] { border-color: var(--ink); box-shadow: inset 4px 0 0 var(--ink); }
  .act { flex-wrap: wrap; }
  footer { position: fixed; left: 0; right: 0; bottom: 0; background: var(--bg); border-top: 1px solid var(--line); padding: 12px 24px; display: grid; gap: 8px; }
  footer .count { font-size: 14px; }
  code { display: block; background: var(--panel); border-radius: 8px; padding: 8px 10px; font: 13px/1.4 ui-monospace, Menlo, monospace; overflow-wrap: anywhere; }
</style>
</head>
<body>
<header>
  <h1>Проверка оправ</h1>
  <p>Оправы, которые конвейер не выпустил в примерку сам. Сравните форму модели справа с фото товара. Если модель похожа, примите её; если сломана, замените примерной (базовая форма по размеру, в примерке с оговоркой) или уберите оправу из примерки. Внизу появится команда для терминала.</p>
</header>
<div class="tools"><button type="button" id="all-base">Все неотмеченные: примерная</button><button type="button" id="clear">Сбросить отметки</button></div>
<main id="list"></main>
<footer><div class="count" id="count"></div><code id="cmd"></code><div><button type="button" id="copy">Скопировать команду</button></div></footer>
<script>
const rows = __ROWS__;
const KEY = 'ewt-review-' + __ROUND__;
let choice = {};
try { choice = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) {}
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(choice)); } catch (e) {} };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const list = document.getElementById('list');
list.innerHTML = rows.map((r) => `<article class="card" data-id="${r.id}">
  <div class="head"><b>${esc(r.name)}</b><span class="meta">id ${r.id} · ${esc(r.size)} · модель ${esc(r.tier)} · <a href="${esc(r.url)}" target="_blank" rel="noopener">на сайте</a></span></div>
  <div class="reason">${esc(r.reason)}</div>
  <div class="imgs">${r.photos.map((p, i) => `<figure><img src="${p}" alt="" loading="lazy"><figcaption>фото товара ${i + 1}</figcaption></figure>`).join('')}
    <figure><img src="${r.model}" alt="" loading="lazy"><figcaption>наша модель спереди (цвет на миниатюре условный)</figcaption></figure></div>
  <div class="act"><button type="button" class="a" data-v="accept">Принять модель</button><button type="button" class="b" data-v="base">Заменить примерной</button><button type="button" class="r" data-v="reject">Убрать из примерки</button></div>
</article>`).join('');
function render() {
  document.querySelectorAll('.card').forEach((c) => {
    const v = choice[c.dataset.id] || '';
    c.dataset.choice = v;
    c.querySelectorAll('.act button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
  });
  const acc = rows.filter((r) => choice[r.id] === 'accept').map((r) => r.id);
  const rej = rows.filter((r) => choice[r.id] === 'reject').map((r) => r.id);
  const base = rows.filter((r) => choice[r.id] === 'base').map((r) => r.id);
  document.getElementById('count').textContent = `Модель принята ${acc.length}, примерная ${base.length}, убрано ${rej.length}, не отмечено ${rows.length - acc.length - rej.length - base.length} из ${rows.length}`;
  const parts = ['npm run sync -- --publish-only'];
  if (acc.length) parts.push('--accept ' + acc.join(','));
  if (base.length) parts.push('--use-base ' + base.join(','));
  if (rej.length) parts.push('--reject ' + rej.join(','));
  document.getElementById('cmd').textContent = acc.length || rej.length || base.length ? parts.join(' ') : 'Отметьте оправы, здесь появится команда';
}
list.addEventListener('click', (e) => {
  const b = e.target.closest('.act button');
  if (!b) return;
  const id = b.closest('.card').dataset.id;
  choice[id] = choice[id] === b.dataset.v ? '' : b.dataset.v;
  save(); render();
});
document.getElementById('all-base').onclick = () => { rows.forEach((r) => { if (!choice[r.id]) choice[r.id] = 'base'; }); save(); render(); };
document.getElementById('clear').onclick = () => { choice = {}; save(); render(); };
document.getElementById('copy').onclick = async () => {
  const t = document.getElementById('cmd').textContent;
  try { await navigator.clipboard.writeText(t); document.getElementById('copy').textContent = 'Скопировано'; setTimeout(() => (document.getElementById('copy').textContent = 'Скопировать команду'), 1500); } catch (e) {}
};
render();
</script>
</body>
</html>
"""


EXACT_FLAG = 2.0  # silhouette penalty above which an exact model is listed for a person to look at


def silhouette_qa(keys, state, cur):
    """Render each new model from its product's 3/4 photo angle and compare (silhouette.py). A reconstructed
    model that doesn't match goes to the base model; an exact one is only listed for review."""
    import silhouette
    items = []
    for k in keys:
        st = state.get(k, {})
        if st.get("status") != "built" or k not in cur:
            continue
        d = os.path.join(catalog.CACHE, k)
        if st.get("tier") == "reconstructed":
            photo = st.get("photo_path")
        else:  # exact: check against the other photo (the 3/4 one), if the product has one
            others = [i for i in range(len(cur[k]["images"])) if i != st.get("photo")]
            photo = os.path.join(d, f"photo_{others[0]}.jpg") if others and (st.get("photo_source") or {}).get("kind", "own") == "own" else None
        if photo and os.path.exists(photo):
            items.append((k, photo, cur[k]["size"]))
    if not items:
        return
    res = silhouette.check(items, RAW_MODELS, rims={k: state[k].get("rim") for k, _, _ in items})
    down = flagged = 0
    for k, r in res.items():
        st = state[k]
        st["silhouette"] = r
        pen = r.get("penalty")
        if st.get("tier") == "reconstructed" and (pen is None or pen > silhouette.PENALTY_MAX):
            why = f"silhouette check failed (penalty {pen})" if pen is not None else "silhouette check: not measurable"
            st.update(base_model(cur[k], os.path.join(catalog.CACHE, k)), review_reason=why)
            down += 1
        elif st.get("tier") == "exact" and pen is not None and pen > EXACT_FLAG:
            st["review_reason"] = f"silhouette differs from the 3/4 photo (penalty {pen})"
            flagged += 1
    log(f"silhouette check: {len(res)} model(s), {down} reconstructed -> base model, {flagged} exact flagged for review")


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
    name = ", ".join(p.get("colors") or [])
    if not name:
        name = FINISH_RU[f] if f in ("acetate_tortoise", "acetate_havana", "acetate_crystal") or not fin.get("photo") \
            else colour.FAMILY_RU.get(colour.family(fin["photo"], f.startswith("metal")), FINISH_RU.get(f, f))
    variant = {"id": "default", "name": name[:1].upper() + name[1:], "swatch": fin.get("photo") or fin.get("color") or SWATCH.get(f, "#222"),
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
    # hard frames for photo-to-3D: see-through acetate (the background shows through the rim, so the
    # outline and the colour are rough) and semi-/rimless frames (no closed rim, always the base model)
    if f in SEE_THROUGH or variant["temples"] in SEE_THROUGH:
        out["difficulty"] = "transparent"
    elif st.get("rim") in ("semi", "none"):
        out["difficulty"] = "rimless"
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
    ap.add_argument("--refinish", action="store_true", help="new colours / finishes from the photos (--ids or every model), no rebuild, then publish")
    ap.add_argument("--reject", help="comma-separated ids to take off the try-on catalogue (until the product changes)")
    ap.add_argument("--approve", help="comma-separated ids to build despite markup warnings")
    ap.add_argument("--accept", help="comma-separated ids in review whose built model a person checked: publish it as is")
    ap.add_argument("--use-base", help="comma-separated ids to publish with the base model of their shape (a broken model)")
    ap.add_argument("--review-page", action="store_true", help="write assets-src/sync/review.html for the review queue")
    ap.add_argument("--no-web", action="store_true", help="don't look for front views on retailer sites")
    ap.add_argument("--web-all", action="store_true", help="search retailers for every brand, not only sources.WEB_BRANDS")
    ap.add_argument("--single", action="store_true", help="also try products with one (3/4) photo: front from siblings / retailers")
    ap.add_argument("--models-url", default="/sku/", help="URL prefix of the GLBs in the published catalogue")
    ap.add_argument("--workers", type=int, default=int(os.environ.get("EWT_WORKERS", 4)), help="parallel markup / Blender processes")
    a = ap.parse_args()

    # one sync at a time (a rebuild, the change trigger, a manual run): the others wait for the lock
    import fcntl
    os.makedirs(SYNC, exist_ok=True)
    lock = open(os.path.join(SYNC, ".sync.lock"), "w")
    fcntl.flock(lock, fcntl.LOCK_EX)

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
    accept(set((a.accept or "").split(",")) - {""}, state)
    for k in set((a.use_base or "").split(",")) - {""}:
        if k in state and k in cur:
            reason = "; ".join(state[k].get("warnings") or []) or state[k].get("reason", "")
            state[k].update(base_model(cur[k], os.path.join(catalog.CACHE, k)), reason=f"model replaced by a person: {reason}"[:200])
            log(f"{k} -> base model")
    if a.review_page:
        log(f"review page: {os.path.relpath(review_page(state, set(a.ids.split(',')) if a.ids else None), ROOT)}")
    if a.refinish:
        refinish(a.ids.split(",") if a.ids else list(state), cur, state, workers=a.workers)
    elif not a.publish_only:
        ids = a.ids.split(",") if a.ids else None
        keys = select(cur, state, a.limit, ids, a.seed, single=a.single)
        log(f"markup: {len(keys)} product(s)")
        batch = do_markup(keys, cur, state, approve=set((a.approve or "").split(",")) - {""}, web=not a.no_web, web_all=a.web_all, workers=a.workers)
        dump(STATE, state)
        build(batch, state, workers=a.workers)
        silhouette_qa(list(batch), state, cur)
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
