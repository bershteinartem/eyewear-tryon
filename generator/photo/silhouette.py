"""Automatic check of a built frame against its product photo: does the model look like the product?

The model is rendered (generator/silhouette_render.py) from the angle of the product's 3/4 photo, the
yaw estimated from the temple as in threequarter.py, and its filled silhouette (frame + lens openings)
is compared with the frame's silhouette on the photo, front part only (temples are bent at fit time).
Score = best IoU over a small search of scale and offset after matching the near lens width.
PENALTY_MAX was fitted on 13.10.2026: 84 good models (exact ones against their own 3/4 photo, plus 4
accepted by hand) and 19 measurable models Artem rejected by eye. At 1.0 all 19 rejected fail and 64 of
84 good pass. A reconstructed model that fails goes to the base model (good ones included, about one in
four): the price of never shipping one that looks unlike the product.
"""
import json
import math
import os
import subprocess
import tempfile

import cv2
import numpy as np

import auto
import threequarter
from extract import background_mask, fill_islands, foreground_mask

HERE = os.path.dirname(os.path.abspath(__file__))
GEN = os.path.dirname(HERE)
BLENDER = os.environ.get("BLENDER", "/Applications/Blender.app/Contents/MacOS/Blender")
ELEVATIONS = (10, 20)
PENALTY_MAX = 1.0  # above this (or not measurable) a reconstructed model is not trusted
WORK = 600  # px: both silhouettes are compared at this width of the front region


def _measure(img, size):
    """threequarter.measure() with the mask settings that work for this image; None if none does."""
    for thresh, close in auto.mask_settings():
        close_px = int(round(close / 600 * img.shape[1])) | 1 if close else 0
        with auto.mask_params(thresh, close_px):
            try:
                m = threequarter.measure(img, size, squeeze=1.0)
                fg = foreground_mask(img)
            except ValueError:
                continue
        m["_fg"] = fg
        return m
    return None


def _profile(m):
    """What the check compares: near lens opening (unit width, apparent aspect) and the rim above and
    below it, as fractions of the opening height, measured on the same image the same way."""
    d = m["_debug"]
    lens = np.asarray(m["lens_contour"], float)
    lens = lens - (lens.min(0) + lens.max(0)) / 2
    w, h = np.ptp(lens[:, 0]), np.ptp(lens[:, 1])
    fg = m["_fg"] > 0
    xs = d["cx"] + d["r_in"] * np.cos(d["theta"])
    ys = d["cy"] - d["r_in"] * np.sin(d["theta"])
    x0, x1 = int(xs.min() + 0.25 * np.ptp(xs)), int(xs.max() - 0.25 * np.ptp(xs))  # middle half of the lens
    top_hole, bot_hole, hole_h = ys.min(), ys.max(), np.ptp(ys)
    cols = fg[:, max(0, x0): max(x0 + 1, x1)]
    rows = np.nonzero(cols.any(1))[0]
    if len(rows) == 0:
        return None
    top_rim = max(0.0, (top_hole - rows.min()) / hole_h)
    bot_rim = max(0.0, (rows.max() - bot_hole) / hole_h)
    return {"lens": lens / w, "aspect": h / w, "top": top_rim, "bottom": bot_rim}


def _chamfer(a, b):
    d = np.linalg.norm(a[:, None, :] - b[None, :, :], axis=2)
    return float(0.5 * (d.min(1).mean() + d.min(0).mean()))


def compare(p, r, rim="full"):
    """Penalty (0 = identical) of the render's near-lens profile against the photo's (both from _profile).
    Semi-rimless / rimless: below the lens the photo shows only a faint edge, so the opening measured there
    is not the lens; only the upper half of the opening and the top rim are compared."""
    if not p or not r:
        return None
    if rim != "full":
        top = lambda q: q[q[:, 1] > 0]  # noqa: E731  (y up, opening centred)
        shape = _chamfer(top(p["lens"]), top(r["lens"]))
        rims = abs(r["top"] - p["top"])
        return {"shape": round(shape, 4), "aspect": None, "rims": round(rims, 3), "penalty": round(shape * 10 + rims, 3)}
    shape = _chamfer(p["lens"], r["lens"])  # in lens widths
    aspect = abs(r["aspect"] - p["aspect"]) / p["aspect"]
    rims = max(abs(r["top"] - p["top"]), abs(r["bottom"] - p["bottom"]))
    return {"shape": round(shape, 4), "aspect": round(aspect, 3), "rims": round(rims, 3),
            "penalty": round(shape * 10 + aspect + rims, 3)}


def _photo_job(item):
    """Worker: (id, near-lens profile of the photo, signed yaw) or (id, None, None)."""
    k, photo_path, size = item
    img = cv2.imread(photo_path)
    if img is None:
        return k, None, None
    img = auto.whiten(img) if auto.background_level(img) < 245 else img
    img = cv2.resize(img, (1200, int(img.shape[0] * 1200 / img.shape[1])), interpolation=cv2.INTER_AREA)
    m = _measure(img, size)
    if m is None:
        return k, None, None
    sq = threequarter.squeeze_from(m["temple_cue"])
    yaw = math.degrees(math.acos(min(1.0, 1 / max(sq, 1.0))))
    return k, _profile(m), m["near_side"] * yaw


def _render_job(job):
    """Worker: (id, {elevation: near-lens profile of the render})."""
    k, paths, size = job
    out = {}
    for e, path in paths.items():
        r = cv2.imread(path, cv2.IMREAD_UNCHANGED)
        if r is None:
            continue
        img = np.full(r.shape[:2] + (3,), 255, np.uint8)
        img[r[..., 3] > 0] = (40, 40, 40)
        m = _measure(img, size)
        out[e] = _profile(m) if m else None
    return k, out


def _pool_map(fn, items, workers):
    if workers <= 1 or len(items) <= 1:
        return [fn(x) for x in items]
    from concurrent.futures import ProcessPoolExecutor
    with ProcessPoolExecutor(max_workers=workers) as ex:
        return list(ex.map(fn, items, chunksize=4))


def check(items, glb_dir, work_dir=None, workers=4, rims=None):
    """items: [(id, photo path, size)] -> {id: {"penalty", "shape", "aspect", "rims", "yaw", "elev"}};
    penalty None when the photo or the render can't be measured. One Blender run renders every model at
    its photo's angle; photos and renders are measured in `workers` processes. rims: {id: rim type}."""
    work_dir = work_dir or tempfile.mkdtemp(prefix="ewt-sil-")
    sizes = {k: size for k, _, size in items}
    out = {k: {"penalty": None} for k, _, _ in items}
    views = {}
    for k, prof, yaw in _pool_map(_photo_job, list(items), workers):
        glb = os.path.join(glb_dir, f"{k}.glb")
        if prof is not None and os.path.exists(glb):
            views[k] = (prof, yaw)
    if not views:
        return out
    jobs = [{"glb": os.path.join(glb_dir, f"{k}.glb"), "out": os.path.join(work_dir, f"{k}_e{e}.png"), "yaw": yaw, "elev": e}
            for k, (_, yaw) in views.items() for e in ELEVATIONS]
    jf = os.path.join(work_dir, "jobs.json")
    json.dump(jobs, open(jf, "w"))
    subprocess.run([BLENDER, "-b", "--factory-startup", "--python-exit-code", "1", "-P", os.path.join(GEN, "silhouette_render.py"), "--", jf],
                   check=True, capture_output=True)
    rjobs = [(k, {e: os.path.join(work_dir, f"{k}_e{e}.png") for e in ELEVATIONS}, sizes[k]) for k in views]
    for k, profs in _pool_map(_render_job, rjobs, workers):
        best = None
        for e, rp in profs.items():
            c = compare(views[k][0], rp, (rims or {}).get(k) or "full")
            if c and (best is None or c["penalty"] < best["penalty"]):
                best = dict(c, elev=e)
        out[k] = dict(best or {"penalty": None}, yaw=round(views[k][1], 1))
    return out
