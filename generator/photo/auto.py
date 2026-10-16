"""Automatic product markup for the 3D generator: which photo is the front view, frame shape class,
construction, finish. Replaces the hand-picked --photo/--shape/--construction of extract.py.

Euro-optica photo sets (checked on the full catalogue, 2026-10-12): two photos = 3/4 view + front
view (sometimes shot slightly from above), one photo = almost always a 3/4 view only. White studio
backgrounds (Luxottica packs) and grey gradient backgrounds (in-house shots) both occur.
"""
import json
import math
import os
import sys

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
GEN = os.path.dirname(HERE)
sys.path.insert(0, GEN)
from contour import lens_contour  # noqa: E402
from extract import background_mask, extract, fill_islands, foreground_mask  # noqa: E402

FRONT_MIN = 0.55  # front_score below this: not a usable front view

# base spec per construction: the photo supplies the contour, the base supplies depth, bevels,
# hinge and temple build; the closest shape of the same construction is used
CONSTRUCTION_BASES = {
    "acetate": ("rectangle", "square", "cat_eye", "wayfarer"),
    "metal": ("round", "oval", "aviator"),
    "browline": ("browline",),
}

# finish presets the generator and the widget both know, with their look on a product photo
PHOTO_FINISH = {
    "acetate": {
        "acetate_black": "#16161a", "acetate_tortoise": "#5a3a26", "acetate_havana": "#7a5236",
        "acetate_honey": "#b8782f", "acetate_crystal": "#d9d7d2", "acetate_burgundy": "#5a1a22",
        "acetate_navy": "#252c44", "acetate_tint": "#9fb2c4",
    },
    "metal": {
        "metal_gold": "#c9a25a", "metal_silver": "#b9babd", "metal_gunmetal": "#4a4b4f",
        "metal_rose": "#d0a08c", "metal_black": "#1c1c1f",
    },
}


def whiten(img):
    """Divide out a smooth background (grey gradient studio shots) so it becomes pure white, which is
    what foreground_mask() expects. Background = quadratic surface fitted to a band along the border."""
    h, w = img.shape[:2]
    band = max(4, int(0.04 * min(h, w)))
    yy, xx = np.mgrid[0:h, 0:w]
    m = np.zeros((h, w), bool)
    m[:band], m[-band:], m[:, :band], m[:, -band:] = True, True, True, True
    x = xx[m] / w - 0.5
    y = yy[m] / h - 0.5
    A = np.stack([np.ones_like(x), x, y, x * x, y * y, x * y], 1)
    X = np.stack([np.ones(h * w), (xx / w - 0.5).ravel(), (yy / h - 0.5).ravel(), ((xx / w - 0.5) ** 2).ravel(),
                  ((yy / h - 0.5) ** 2).ravel(), ((xx / w - 0.5) * (yy / h - 0.5)).ravel()], 1)
    out = np.empty_like(img, dtype=np.float32)
    for c in range(3):
        v = img[..., c][m].astype(np.float32)
        coef = None
        keep = np.ones(len(v), bool)
        for _ in range(3):  # a frame touching the border would bias the fit: drop dark outliers
            coef, *_ = np.linalg.lstsq(A[keep], v[keep], rcond=None)
            res = v - A @ coef
            keep = res > -3 * (1.4826 * np.median(np.abs(res[keep])) + 1)
        bgc = (X @ coef).reshape(h, w)
        out[..., c] = img[..., c] / np.maximum(bgc, 1) * 255
    return np.clip(out, 0, 255).astype(np.uint8)


def background_level(img):
    """Median brightness of the border: 255 = white studio, lower = grey."""
    b = np.concatenate([img[:6].reshape(-1, 3), img[-6:].reshape(-1, 3)])
    return float(np.median(b.mean(1)))


def _masks(img):
    fg = foreground_mask(img)
    bg = background_mask(fg)
    return fill_islands(fg, bg), bg


class mask_params:
    """Temporarily set the extractor's foreground threshold / gap closing (extract.py reads env)."""

    def __init__(self, thresh, close_px):
        if thresh == "sam":
            self.p = {"EWT_SEGMENTER": "sam", "EWT_FG_CLOSE": str(close_px)}
        elif str(thresh).endswith("t"):  # thin-edge mode: no speckle opening, it would erase a 1 px lens edge
            self.p = {"EWT_FG_THRESH": str(thresh)[:-1], "EWT_FG_CLOSE": str(close_px), "EWT_FG_OPEN": "0"}
        else:
            self.p = {"EWT_FG_THRESH": str(thresh), "EWT_FG_CLOSE": str(close_px)}

    def __enter__(self):
        os.environ.update(self.p)

    def __exit__(self, *exc):
        for k in self.p:
            os.environ.pop(k, None)


# tried in this order; thin gold or steel rims in highlights only separate from a white background
# at low thresholds, and their gaps need closing before the lens openings are enclosed
MASK_PARAMS = [(26, 0), (16, 0), (10, 0), (7, 0), (16, 9), (10, 15), (7, 21),
               # semi-rimless and rimless frames: below the lens there is only its polished edge or a nylon
               # line, 1 px on a 600 px photo, which closes the opening only without the speckle filter
               ("12t", 0), ("8t", 0)]
# last resort: SAM 2 segmentation (segment.py) for crystal acetate, sunglasses, coloured backgrounds.
# ~1-2 s per photo; EWT_USE_SAM=0 switches it off
SAM_PARAM = ("sam", 0)


def mask_settings():
    return MASK_PARAMS + ([SAM_PARAM] if os.environ.get("EWT_USE_SAM", "1") != "0" else [])


def front_view(img):
    """(score, thresh, close relative to image width) of the best mask setting for this photo."""
    best = (0.0, 26, 0.0)
    for thresh, close in mask_settings():
        if thresh == "sam" and best[0] >= FRONT_MIN:
            break  # the colour mask already found the front view; SAM is only for what it can't see
        with mask_params(thresh, 0):
            s = _front_score(img, close)
        if s > best[0]:
            best = (s, thresh, close / 600)
        if s > 0.9:
            break
    return best


def front_score(img):
    return front_view(img)[0]


def _front_score(img, close):
    """1.0 = perfect front view. Two lens openings of equal size whose shapes mirror each other about
    the frame's vertical axis. A 3/4 view has a foreshortened far lens, usually split by the far temple."""
    h, w = img.shape[:2]
    s = 600 / w
    small = cv2.resize(img, (600, int(h * s)), interpolation=cv2.INTER_AREA)
    try:
        fg = foreground_mask(whiten(small))
    except ValueError:
        return 0.0
    if close:  # px at 600 px width
        fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (close, close)))
    bg = background_mask(fg)
    fg = fill_islands(fg, bg)
    ys, xs = np.nonzero(fg)
    if len(xs) < 100:
        return 0.0
    mid = (xs.min() + xs.max()) / 2
    holes = ((fg == 0) & ~bg).astype(np.uint8)
    n, lab, stats, cents = cv2.connectedComponentsWithStats(holes, 8)
    big = [i for i in range(1, n) if stats[i, cv2.CC_STAT_AREA] > 0.004 * fg.size]
    left = [i for i in big if cents[i][0] < mid]
    right = [i for i in big if cents[i][0] > mid]
    if not left or not right:
        return 0.0
    li = max(left, key=lambda i: stats[i, cv2.CC_STAT_AREA])
    ri = max(right, key=lambda i: stats[i, cv2.CC_STAT_AREA])
    a_l, a_r = stats[li, cv2.CC_STAT_AREA], stats[ri, cv2.CC_STAT_AREA]
    area_ratio = min(a_l, a_r) / max(a_l, a_r)
    # mirror the right opening onto the left one, aligned on centroids, and compare shapes
    L = (lab == li).astype(np.uint8)
    R = (lab == ri).astype(np.uint8)[:, ::-1]
    def offsets(m):
        yy, xx = np.nonzero(m)
        return yy - int(round(yy.mean())), xx - int(round(xx.mean()))
    (ly, lx), (ry, rx) = offsets(L), offsets(R)
    H = int(max(np.abs(ly).max(), np.abs(ry).max())) + 1
    W = int(max(np.abs(lx).max(), np.abs(rx).max())) + 1
    Lc = np.zeros((2 * H + 1, 2 * W + 1), bool)
    Rc = np.zeros_like(Lc)
    Lc[ly + H, lx + W] = True
    Rc[ry + H, rx + W] = True
    iou = float((Lc & Rc).sum() / max((Lc | Rc).sum(), 1))
    level = abs(cents[li][1] - cents[ri][1]) / max(stats[li, cv2.CC_STAT_HEIGHT], 1)
    return round(float(area_ratio * iou * max(0.0, 1 - 2 * level)), 3)


def pick_front(paths):
    """(index, score, all scores, mask setting) of the best front view among the product photos."""
    views = []
    for p in paths:
        img = cv2.imread(p)
        views.append(front_view(img) if img is not None else (0.0, 26, 0.0))
    if not views:
        return None, 0.0, [], None
    i = int(np.argmax([v[0] for v in views]))
    return i, views[i][0], [v[0] for v in views], views[i][1:]


def construction_of(material, rim_mm, from_34=False):
    """Shop material + rim measured on the photo -> generator construction. On a 3/4 view rim widths are
    too rough to call a browline or to overrule the shop's material, so the material decides, except for
    "Комби" (combined), where only the rim tells metal from acetate."""
    m = (material or "").lower()
    if from_34:
        if "комби" in m:
            # metal front + plastic temples or the other way round: the lower rim decides. On 3/4 views
            # (192 hand-labelled frames) metal fronts measure 0.8..1.06 mm there, acetate ones 1.3 and up
            return "metal" if rim_mm["bottom"] < 1.2 else "acetate"
        return "metal" if ("металл" in m or "титан" in m) else "acetate"
    top, bottom, med = rim_mm["top"], rim_mm["bottom"], rim_mm["median"]
    if top > 2.6 and top > 2.2 * max(bottom, 0.5):
        return "browline"  # thick upper rim, thin lower wire
    if "комби" in m and top > 2.4 and top > 1.4 * max(bottom, 0.5):
        return "browline"  # plastic brow over a metal lower rim
    if "металл" in m or "титан" in m:
        return "metal" if med < 2.6 else "acetate"
    if "пластик" in m or "ацетат" in m:
        return "acetate"
    return "acetate" if med >= 2.2 else "metal"


def _unit(contour):
    """Lens contour scaled to unit width, kept aspect, centred on the boxing centre."""
    p = np.asarray(contour, float)
    mn, mx = p.min(0), p.max(0)
    return (p - (mn + mx) / 2) / (mx[0] - mn[0])


def _chamfer(a, b):
    d = np.linalg.norm(a[:, None, :] - b[None, :, :], axis=2)
    return 0.5 * (d.min(1).mean() + d.min(0).mean())


_REFS = None


def shape_references():
    """Unit lens contour of each of the 8 base shapes (from their photo refs where they have one)."""
    global _REFS
    if _REFS is None:
        specs = json.load(open(os.path.join(GEN, "specs.json")))
        _REFS = {}
        for k, s in specs.items():
            if s.get("ref"):
                r = json.load(open(os.path.join(GEN, s["ref"])))
                _REFS[k] = _unit(r["lens_contour"])
            else:
                _REFS[k] = _unit(lens_contour(s))
    return _REFS


def shape_features(lens_mm):
    """Optician's descriptors of a lens contour (x>0 temporal, y up, any scale)."""
    p = _unit(lens_mm)  # width 1
    x, y = p[:, 0], p[:, 1]
    B = float(np.ptp(y))
    area = 0.5 * abs(float(np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y)))

    def width_at(frac):  # chord width at height frac of B above the boxing centre
        yy = frac * B
        xs = []
        for i in range(len(p)):
            (x0, y0), (x1, y1) = p[i], p[(i + 1) % len(p)]
            if (y0 - yy) * (y1 - yy) <= 0 and y0 != y1:
                xs.append(x0 + (yy - y0) * (x1 - x0) / (y1 - y0))
        return (max(xs) - min(xs)) if len(xs) >= 2 else 0.0

    top_t = float(y[x > 0.25].max()) if (x > 0.25).any() else 0.0  # highest point on the temporal side
    top_n = float(y[x < -0.25].max()) if (x < -0.25).any() else 0.0
    return {
        "aspect": B,  # lens height / width
        "rect": area / B,  # area / boxing area: 0.785 ellipse .. 1 rectangle
        "taper": (width_at(0.3) - width_at(-0.3)),  # > 0: wider at the top
        "upsweep": (top_t - top_n) / B,  # > 0: temporal top corner higher than the nasal one
    }


def classify_shape(lens_mm, construction=None):
    """Frame shape class for face-shape advice. Returns (shape, confidence 0..1, features).
    The 3D model never depends on it: the contour itself comes from the photo."""
    f = shape_features(lens_mm)
    if construction == "browline":
        return "browline", 0.9, f
    asp, rect, taper, up = f["aspect"], f["rect"], f["taper"], f["upsweep"]
    # thresholds fitted on 25 hand-labelled catalogue frames (2026-10-12); rounded vs angular and
    # tall vs narrow are what the face-shape advice needs, and they are the stable features
    if up >= 0.09:
        return "cat_eye", min(1.0, (up - 0.06) / 0.06), f
    if taper >= 0.27 and asp >= 0.8 and rect < 0.805:
        return "aviator", min(1.0, (taper - 0.22) / 0.1), f
    if rect < 0.805:
        conf = min(1.0, (0.805 - rect) / 0.02 + 0.2)
        return ("round" if asp >= 0.86 else "oval"), conf, f
    if construction == "acetate" and taper >= 0.17 and asp < 0.8:
        return "wayfarer", min(1.0, (taper - 0.14) / 0.06), f
    conf = min(1.0, (rect - 0.805) / 0.02 + 0.2)
    return ("square" if asp >= 0.76 else "rectangle"), conf, f


METAL_WORDS = {"золото": "metal_gold", "серебро": "metal_silver", "стальной": "metal_silver", "белый": "metal_silver",
               "графит": "metal_gunmetal", "серый": "metal_gunmetal", "темно-серый": "metal_gunmetal", "бронза": "metal_rose",
               "розовое золото": "metal_rose", "розовый": "metal_rose", "медь": "metal_rose", "черный": "metal_black"}
ACETATE_WORDS = {"черный": "acetate_black", "роговый": "acetate_tortoise", "черепаховый": "acetate_tortoise",
                 "леопард": "acetate_tortoise", "коричневый": "acetate_havana", "бежевый": "acetate_honey",
                 "медовый": "acetate_honey", "желтый": "acetate_honey", "оранжевый": "acetate_honey",
                 "прозрачный": "acetate_crystal", "белый": "acetate_crystal", "красный": "acetate_burgundy",
                 "бордовый": "acetate_burgundy", "вишневый": "acetate_burgundy",
                 "синий": "acetate_navy", "темно-синий": "acetate_navy", "голубой": "acetate_navy"}
METALLIC = {"золото", "серебро", "стальной", "бронза", "розовое золото", "медь", "графит"}


TORTOISE_WORDS = {"роговый", "черепаховый", "леопард"}


def _lab(h):
    return cv2.cvtColor(np.uint8([[[int(h[5:7], 16), int(h[3:5], 16), int(h[1:3], 16)]]]), cv2.COLOR_BGR2LAB)[0, 0].astype(float)


TRANSLUCENT_P50 = 58.0  # median lightness (L 0..100) of the frame pixels above this: see-through acetate ...
TRANSLUCENT_MID = (46.0, 85.0, 0.15)  # ... or a mid-light frame whose light end reaches the background
# Lab distance (0..255 scale) between the dark-half and whole-band rim colours above which the dark half is
# another part (one-colour see-through rims: 35..37, a coloured temple across the band: 75..120)
SEE_THROUGH_SPLIT = 55.0


def translucency(img):
    """Does the frame let the white background through? Lightness of every frame pixel on the photo
    (temples included): a see-through acetate frame is mostly light, with the background showing through;
    an opaque one is its own colour plus thin glints. Fitted on 100 hand-labelled acetate photos
    (2026-10-17): 28 of 32 clear or tinted-clear found, 6 of 68 opaque ones taken for clear (gradients,
    milky pastels). Dark smoked acetate is missed, and looks nearly opaque on the photo too."""
    from extract import foreground_mask
    fg = foreground_mask(img) > 0
    if fg.sum() < 200:
        return {"translucent": False}
    L = cv2.cvtColor(img, cv2.COLOR_BGR2LAB)[..., 0][fg].astype(float) * 100 / 255
    p50, p90, light = float(np.median(L)), float(np.percentile(L, 90)), float((L > 75).mean())
    lo, hi, share = TRANSLUCENT_MID
    see = p50 > TRANSLUCENT_P50 or (p50 > lo and p90 > hi and light > share)
    return {"translucent": bool(see), "p50": round(p50, 1), "p90": round(p90, 1), "light": round(light, 3)}


def finishes_of(construction, colours, photo_hex, translucent=False):
    """Front / temples / metal presets plus the material colour. The colour comes from the photo through
    the render calibration (colour.py), so the model looks like the photo; the preset only sets the
    physics: metal, glossy acetate, clear acetate or the tortoise pattern. The shop lists colour words
    alphabetically, so the words decide only what a colour can't show: a pattern, transparency, and
    which metal preset names the frame."""
    import colour
    words = {c.strip().lower().replace("ё", "е") for c in colours or []}
    metal_c = {METAL_WORDS[w] for w in words if w in METAL_WORDS and (w in METALLIC or construction == "metal")}
    c = _lab(photo_hex)
    L, C = c[0] * 100 / 255, float(np.hypot(c[1] - 128, c[2] - 128))
    pal = PHOTO_FINISH["metal"]
    near_metal = lambda cands: min(cands, key=lambda f: float(np.linalg.norm(_lab(pal[f]) - c)))  # noqa: E731

    if construction == "metal":
        f = near_metal(metal_c or pal)
        return {"front": f, "temples": f, "metal": f, "color": colour.material_colour(photo_hex, "metal"), "photo": photo_hex}
    if words & TORTOISE_WORDS and L < 55:
        out = {"front": "acetate_tortoise", "temples": "acetate_tortoise"}  # a pattern word on a dark rim
    elif ("прозрачный" in words and L > 55) or (L > 80 and C < 16) or (translucent and C < 6 and L > 55):
        # very light pastel or colourless see-through acetate is clear; a dark rim is not, whatever the words
        out = {"front": "acetate_crystal", "temples": "acetate_crystal"}
        if C >= 4:  # a tinted clear acetate: the tint is the colour
            out["color"] = colour.material_colour(photo_hex, "clear")
    elif translucent and L > 25:  # coloured see-through acetate (a dark rim on a light-trimmed frame is not)
        out = {"front": "acetate_tint", "temples": "acetate_tint", "color": colour.material_colour(photo_hex, "tint")}
    else:
        out = {"front": "acetate_black", "temples": "acetate_black", "color": colour.material_colour(photo_hex, "glossy")}
    if construction == "browline":
        out["metal"] = near_metal(metal_c) if metal_c else "metal_gold"
    out["photo"] = photo_hex  # how the frame looks: the swatch
    return out


def finish_of(construction, hex_colour, exclude=()):
    pal = {k: v for k, v in PHOTO_FINISH["metal" if construction == "metal" else "acetate"].items() if k not in exclude}
    c = _lab(hex_colour)
    return min(pal, key=lambda k: float(np.linalg.norm(_lab(pal[k]) - c)))


def markup(prod, photo_dir, front=None, colour_hex=None):
    """Full automatic markup of one cached product. Raises ValueError with a reason when it can't.
    front: path of a front view from elsewhere (sources.py) when the product's own photos have none;
    colour_hex: the frame colour on the product's own photo, used instead of the borrowed photo's."""
    if not prod.get("size") or not prod["size"].get("lensWidth") or not prod["size"].get("bridge"):
        raise ValueError(f"no frame size on the product page ({prod.get('size_raw')!r})")
    paths = [front] if front else [os.path.join(photo_dir, f"photo_{i}.jpg") for i in range(len(prod["images"]))]
    i, score, scores, setting = pick_front(paths)
    if i is None or score < FRONT_MIN:
        raise ValueError(f"no front view among {len(paths)} photo(s), scores {scores}")
    img = cv2.imread(paths[i])
    grey = background_level(img) < 245
    work = whiten(img) if grey else img
    res, err = None, None
    w = work.shape[1]
    # the setting that found the front view first, then the rest (closing scaled to this resolution)
    tries = [(setting[0], setting[1])] + [(t, c / 600) for t, c in mask_settings() if (t, c / 600) != tuple(setting)]
    for thresh, close_rel in tries:
        close_px = int(round(close_rel * w)) | 1 if close_rel else 0
        with mask_params(thresh, close_px):
            try:
                res = extract(work, prod["size"], "acetate")
                break
            except ValueError as e:
                err = e
    if res is None:
        raise ValueError(f"extractor: {err}")
    res["mask"] = {"thresh": thresh, "close_px": close_px}
    debug = res.pop("_debug")
    info = {"photo": i, "front_score": score, "scores": scores, "grey_background": grey, "source": "front"}
    res["translucency"] = translucency(img)
    _classify(res, prod, colour_hex, info)
    if res["warnings"] and thresh != "sam" and SAM_PARAM in mask_settings():
        # a colour mask that needed heavy gap closing can be wrong where SAM is right: keep the cleaner one
        with mask_params(*SAM_PARAM):
            try:
                alt = extract(work, prod["size"], "acetate")
            except ValueError:
                alt = None
        if alt is not None:
            alt_debug = alt.pop("_debug")
            alt["translucency"] = res["translucency"]
            _classify(alt, prod, colour_hex, info)
            if len(alt["warnings"]) < len(res["warnings"]):
                res, debug = alt, alt_debug
                res["mask"] = {"thresh": "sam", "close_px": 0}
    _topology(res, debug, work, front_view=True)
    return res, debug, work


def _topology(res, debug, work, front_view):
    """Rim type (full / semi / none) and double bridge (topology.py) on the measured photo."""
    import topology
    d = debug["L"] if front_view else debug
    rim, contrast = topology.rim_type(work, d["cx"], d["cy"], np.asarray(d["theta"]), np.asarray(d["r_in"]), np.asarray(d["r_out"]),
                                      acetate=res["auto"]["construction"] == "acetate")
    top_bar = None
    # acetate fronts are one plate: a keyhole bridge also splits the midline column, so only metal bridges
    # front views only: on a 3/4 view the far temple crosses the bridge column and reads as a second
    # bar (12 false of 13 on the hand-labelled 3/4 photos)
    if front_view and res["auto"]["construction"] in ("metal", "browline"):
        double, top_bar = topology.double_bridge(debug["fg"], debug["L"], debug["R"], res["px_per_mm"], res["B"])
    res["topology"] = {"rim": rim, "rim_contrast": contrast, "top_bar": top_bar}


def _classify(res, prod, colour_hex, auto_info):
    """Construction, shape class, finish and sanity warnings on top of a geometry measurement."""
    cons = construction_of(prod.get("material"), res["rim_mm"], from_34=auto_info.get("source") == "3/4")
    shape, conf, feats = classify_shape(res["lens_contour"], cons)
    # the darker half of the rim band for every material: the render calibration is measured the same way
    see = (res.get("translucency") or {}).get("translucent", False)
    rim_hex = res["rim_colour"]
    if see and res.get("rim_colour_all") and float(np.linalg.norm(_lab(rim_hex) - _lab(res["rim_colour_all"]))) > SEE_THROUGH_SPLIT:
        # on see-through acetate the darker half of the band can be another part showing through or crossing
        # it (a coloured temple on a 3/4 view): the whole band is the frame's own colour then
        rim_hex = res["rim_colour_all"]
    finish = finishes_of(cons, (prod.get("colors") or []) + (prod.get("main_colors") or []), colour_hex or rim_hex, translucent=see)
    warnings = []
    if abs(res["DBL_measured"] - res["DBL_listed"]) > 2.0:
        warnings.append(f"bridge measured {res['DBL_measured']} vs listed {res['DBL_listed']}")
    if res["asymmetry_mm"] > 2.0:
        warnings.append(f"left/right asymmetry {res['asymmetry_mm']} mm")
    if abs(res["tilt_deg"]) > 2.0:
        warnings.append(f"photo tilted {res['tilt_deg']} deg")
    if not 0.45 < res["B"] / res["A"] < 0.95:
        warnings.append(f"implausible lens height {res['B']} for width {res['A']}")
    notes = []
    if conf < 0.3:  # the contour comes from the photo anyway; the class only feeds face-shape advice
        notes.append(f"shape class unsure ({conf:.2f}): {feats}")
    res.update({
        "product": {k: prod.get(k) for k in ("id", "sku", "name", "size_raw", "material", "url", "brand")},
        "temple": prod["size"].get("templeLength") or 140,
        "auto": {**auto_info, "construction": cons, "shape": shape, "shape_confidence": round(float(conf), 2),
                 "shape_features": {k: round(v, 3) for k, v in feats.items()},
                 "shape_distances": {k: round(float(_chamfer(_unit(res["lens_contour"]), r)), 4) for k, r in shape_references().items()},
                 "finish": finish},
        "warnings": warnings,
        "notes": notes,
    })
    return res


# a reconstructed lens whose nearest real fronts are further than this (in lens widths) is suspect
SNAP_MAX = 0.06


def markup_34(prod, photo_dir, library=None):
    """Markup from the product's own 3/4 photo (threequarter.py), for products with no front view anywhere.
    Less exact than a front photo: lens height within ~2 mm for 6 in 10 frames (pairs_eval.py)."""
    import threequarter
    if not prod.get("size") or not prod["size"].get("lensWidth") or not prod["size"].get("bridge"):
        raise ValueError(f"no frame size on the product page ({prod.get('size_raw')!r})")
    paths = [os.path.join(photo_dir, f"photo_{i}.jpg") for i in range(len(prod["images"]))]
    lib = threequarter.load_plates() if library is None else library
    err = None
    for i, path in enumerate(paths):
        img = cv2.imread(path)
        if img is None:
            continue
        grey = background_level(img) < 245
        work = whiten(img) if grey else img
        w = work.shape[1]
        for thresh, close in mask_settings():
            close_px = int(round(close / 600 * w)) | 1 if close else 0
            with mask_params(thresh, close_px):
                try:
                    res = threequarter.reconstruct(work, prod["size"], lib,
                                                   kind=lambda rim: construction_of(prod.get("material"), rim, from_34=True))
                except ValueError as e:
                    err = e
                    continue
            debug = res.pop("_debug")
            res["translucency"] = translucency(img)
            _classify(res, prod, None, {"photo": i, "source": "3/4", "grey_background": grey, "squeeze": round(res["squeeze"], 3),
                                        "snap_distance": res["snap_distance"], "library_size": res["library_size"]})
            if not 1.0 <= res["squeeze"] <= 1.9:
                res["warnings"].append(f"implausible 3/4 angle (squeeze {res['squeeze']:.2f})")
            # a lens under half as high as wide: 0.6% of exact fronts, 1.2% of 3/4 reconstructions (a missed
            # yaw squashes the height), so on a 3/4 view it is more likely the measurement
            if res["B"] / res["A"] < 0.52:
                res["warnings"].append(f"lens too flat for a 3/4 reconstruction (B/A {res['B'] / res['A']:.2f})")
            if res["snap_distance"] is None:
                res["warnings"].append("no library of real fronts to check the shape against")
            elif res["snap_distance"] > SNAP_MAX:
                res["warnings"].append(f"lens shape unlike any real front (distance {res['snap_distance']:.3f})")
            res["mask"] = {"thresh": thresh, "close_px": close_px}
            _topology(res, debug, work, front_view=False)
            return res, debug, work
    raise ValueError(f"3/4 reconstruction: {err}")
