"""Frame geometry from a 3/4 product photo, for products that have no front view.

The front of a frame is nearly flat and catalogue photos are shot with long lenses, so a 3/4 view is
close to the front view squeezed horizontally by cos(yaw); heights are kept. The near lens is seen
whole: its opening is measured with the same polar fit as a front photo (extract.lens_polar), scaled
by the printed lens width A horizontally, and the squeeze is undone with a factor calibrated on
catalogue products that have both a 3/4 and a front photo (generator/tests/pairs_eval.py).
The near lens is mirrored for the other side, so the result has the same format as extract().

Accuracy on 51 held-out catalogue pairs (2026-10-13, generator/tests/pairs_eval.py): lens contour
chamfer median 1.07 mm (p80 1.6) after snapping to the library of real front contours, lens height
error median 1.6 mm (under 2 mm for 57%). Front photos give ~0 on the same measure.
"""
import json
import math
import os

import cv2
import numpy as np

from extract import GROOVE_MM, N_RAYS, background_mask, fill_islands, foreground_mask, lens_polar, resample_closed, rim_colour

# apparent lens aspect on a 3/4 photo / true aspect = 1 / cos(effective yaw). Per photo it is estimated
# from the near temple: its visible length against the printed temple length gives tan(yaw). The model
# squeeze = TEMPLE_GAIN * sqrt(1 + t^2) blended with the catalogue median was fitted on catalogue pairs
# (generator/tests/pairs_eval.py); see the constants' history there
SQUEEZE_MEDIAN = 1.232
TEMPLE_GAIN = 0.993
TEMPLE_WEIGHT = 0.75
TEMPLE_BEND_MM = 35  # part of the printed temple length that bends down behind the ear
# catalogue 3/4 shots are taken slightly from above: the lens comes out sheared, x += SHEAR_C * tan(yaw) * y
SHEAR_C = 0.4
SNAP_K = 3  # nearest real front contours averaged into the result
RIM_MIN, RIM_MAX = 0.8, 7.0  # mm: plausible rim widths for a 3/4 measurement
LIBRARY = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
                       "assets-src", "sync", "lens-library.json")


def _holes(fg, bg):
    holes = ((fg == 0) & ~bg).astype(np.uint8)
    n, lab, stats, cents = cv2.connectedComponentsWithStats(holes, 8)
    ids = sorted(range(1, n), key=lambda i: -stats[i, cv2.CC_STAT_AREA])
    return lab, stats, cents, ids


def _lens_lobes(bg):
    """Column profile of the filled frame silhouette (frame + lens openings): two lobes (the lenses)
    with a waist at the bridge, and a thin tail (the near temple). Returns ((near x0, x1), (far x0, x1), waist x)
    or None when there's no clear waist."""
    filled = ~bg
    h = filled.sum(0).astype(float)
    if h.max() <= 0:
        return None
    k = max(3, filled.shape[1] // 150)
    h = np.convolve(h, np.ones(k) / k, mode="same")
    tall = h > 0.55 * h.max()
    segs = []
    x = 0
    W = len(h)
    while x < W:
        if tall[x]:
            s = x
            while x < W and tall[x]:
                x += 1
            segs.append((s, x - 1))
        x += 1
    segs = [s for s in segs if s[1] - s[0] > 0.04 * W]
    if len(segs) < 2:
        return None
    segs.sort(key=lambda s: -(s[1] - s[0]))
    a, b = sorted(segs[:2])
    if a[1] >= b[0]:
        return None
    waist = a[1] + int(np.argmin(h[a[1]: b[0] + 1]))
    near, far = (b, a) if (b[1] - b[0]) >= (a[1] - a[0]) else (a, b)
    return near, far, waist


def near_lens(img):
    """Masks and the near lens opening on a 3/4 photo: (fg, bg, near id, side, mid_x, label image, stats)."""
    fg = foreground_mask(img)
    bg = background_mask(fg)
    fg = fill_islands(fg, bg)
    lab, stats, cents, ids = _holes(fg, bg)
    ids = [i for i in ids if stats[i, cv2.CC_STAT_AREA] > 0.004 * fg.size]
    if not ids:
        raise ValueError("no lens opening on the 3/4 photo")
    lobes = _lens_lobes(bg)
    if lobes:
        # the far temple seen through the near lens splits its opening: take the lobes of the frame
        # silhouette instead of hole pieces. Near lens = the wider lobe, the bridge = the waist between
        (n0, n1), (f0, f1), waist = lobes
        side = 1 if n0 > f0 else -1
        inside = [i for i in ids if n0 <= cents[i][0] <= n1]
        if inside:
            near = max(inside, key=lambda i: stats[i, cv2.CC_STAT_AREA])
            merged = np.isin(lab, inside)
            lab = np.where(merged, near, np.where(lab == near, 0, lab))
            return fg, bg, near, side, float(waist), lab, stats
    near = ids[0]
    nx0 = stats[near, cv2.CC_STAT_LEFT]
    nx1 = nx0 + stats[near, cv2.CC_STAT_WIDTH]
    others = [i for i in ids[1:] if not nx0 <= cents[i][0] <= nx1]
    if others:
        # the far lens (often split by its temple seen through it) is on the nasal side of the near one
        far_x = np.average([cents[i][0] for i in others], weights=[stats[i, cv2.CC_STAT_AREA] for i in others])
        side = 1 if cents[near][0] > far_x else -1
        far_edges = [stats[i, cv2.CC_STAT_LEFT] + stats[i, cv2.CC_STAT_WIDTH] if side == 1 else stats[i, cv2.CC_STAT_LEFT] for i in others]
        edge = max(far_edges) if side == 1 else min(far_edges)
        mid_x = (edge + nx0) / 2 if side == 1 else (edge + nx1) / 2
    else:
        ys, xs = np.nonzero(fg)
        side = 1 if cents[near][0] > (xs.min() + xs.max()) / 2 else -1
        w = nx1 - nx0
        mid_x = nx0 - 0.25 * w if side == 1 else nx1 + 0.25 * w
    return fg, bg, near, side, mid_x, lab, stats


def temple_cue(fg, hole_x0, hole_x1, side, size):
    """t = tan(yaw) from the near temple's visible length (horizontal extent beyond the near lens)."""
    ys, xs = np.nonzero(fg)
    extent = (xs.max() - hole_x1) if side == 1 else (hole_x0 - xs.min())
    L = (size.get("templeLength") or 140) - TEMPLE_BEND_MM
    return float(extent / max(hole_x1 - hole_x0, 1) * (size["lensWidth"] - 2 * GROOVE_MM) / L)


def squeeze_from(t):
    return TEMPLE_WEIGHT * TEMPLE_GAIN * math.sqrt(1 + t * t) + (1 - TEMPLE_WEIGHT) * SQUEEZE_MEDIAN


def _centred(p):
    p = np.asarray(p, float)
    return p - (p.min(0) + p.max(0)) / 2


def shear_and_hull(lens, squeeze):
    """Undo the from-above shear, then take the convex hull: lens outlines are convex (edgers cut convex
    shapes); dents come from the far temple and nose pads seen through the lens."""
    p = _centred(lens)
    k = SHEAR_C * math.sqrt(max(squeeze * squeeze - 1, 0))
    p = p + np.stack([k * p[:, 1], np.zeros(len(p))], 1)
    h = cv2.convexHull(p.astype(np.float32)).reshape(-1, 2).astype(float)
    return _centred(resample_closed(h, 128))


def _unit(p):
    p = _centred(p)
    return p / np.ptp(p[:, 0])


def _polar(q, n=128):
    ang = np.linspace(-math.pi, math.pi, n, endpoint=False)
    a = np.arctan2(q[:, 1], q[:, 0])
    r = np.hypot(q[:, 0], q[:, 1])
    o = np.argsort(a)
    return ang, np.interp(ang, a[o], r[o], period=2 * math.pi)


def load_library(path=LIBRARY):
    if not os.path.exists(path):
        return []
    return [np.asarray(e["lens"], float) for e in json.load(open(path))]


def snap(lens, library, k=SNAP_K):
    """Average of the k real front contours nearest to a reconstructed one, at its width; the height is the
    mean of the reconstruction's and the neighbours'. Returns (contour, mean distance in lens widths)."""
    if len(library) < k:
        return lens, None
    u = _unit(lens)
    A, B = float(np.ptp(lens[:, 0])), float(np.ptp(lens[:, 1]))
    d = sorted((_chamfer(u, l), i) for i, l in enumerate(library))[:k]
    ang, r = _polar(u)
    rr = np.mean([_polar(library[i])[1] for _, i in d], 0)
    q = _centred(np.stack([rr * np.cos(ang), rr * np.sin(ang)], 1))
    q = q / np.ptp(q[:, 0]) * A
    q[:, 1] *= (B + float(np.ptp(q[:, 1]))) / 2 / np.ptp(q[:, 1])
    return _centred(resample_closed(q, 128)), float(np.mean([x for x, _ in d]))


def _chamfer(a, b):
    dd = np.linalg.norm(a[:, None, :] - b[None, :, :], axis=2)
    return float(0.5 * (dd.min(1).mean() + dd.min(0).mean()))


def outer_from_rims(lens, raw, outer, with_rims=False):
    """Outer edge of a reconstructed lens from the rim widths measured on the 3/4 view. They are only
    reliable where the near rim is seen clear of the temple and the far half: the top and bottom medians,
    clamped to real rim widths and blended smoothly around the lens."""
    ang = np.arctan2(lens[:, 1], lens[:, 0])
    a_o, r_o = _polar(outer)
    _, r_raw = _polar(raw)
    rim_raw = np.interp(ang, a_o, r_o, period=2 * math.pi) - np.interp(ang, a_o, r_raw, period=2 * math.pi)
    deg = np.degrees(ang)
    sector = lambda m: float(np.median(rim_raw[m])) if m.any() else float(np.median(rim_raw))  # noqa: E731
    top = float(np.clip(sector((deg > 45) & (deg < 135)), RIM_MIN, RIM_MAX))
    bottom = float(np.clip(sector((deg < -45) & (deg > -135)), RIM_MIN, RIM_MAX))
    if bottom > 1.6 * top:  # the lower band is where reflections and the far temple land
        bottom = top
    rim = bottom + (top - bottom) * (np.sin(ang) + 1) / 2
    outer_new = lens + np.stack([np.cos(ang), np.sin(ang)], 1) * rim[:, None]
    return (outer_new, top, bottom) if with_rims else outer_new


PLATE_PREFILTER = 40  # plates compared in full: the nearest by lens contour
PLATE_W_OUTER = 2.0  # weight of the outer-edge misfit against the lens-contour misfit


def load_plates(path=LIBRARY):
    """Library entries with their whole front plate (unit lens width, lens box centred): lens, outer
    contour, bridge. Entries written before plates were stored have no 'outer' and are skipped."""
    if not os.path.exists(path):
        return []
    out = []
    for e in json.load(open(path)):
        if e.get("outer"):
            out.append({"id": e["id"], "lens": np.asarray(e["lens"], float), "outer": np.asarray(e["outer"], float),
                        "bridge": e.get("bridge"), "construction": e.get("construction")})
    return out


def plate_entry(k, ref, construction=None):
    """Library entry of an exact model's measured front (ref.json), unit lens width, lens box centred."""
    lens = np.asarray(ref["lens_contour"], float)
    outer = np.asarray(ref["outer_contour"], float)
    c = (lens.min(0) + lens.max(0)) / 2
    w = float(np.ptp(lens[:, 0]))
    e = {"id": k, "lens": np.round((lens[::2] - c) / w, 4).tolist(), "outer": np.round((outer[::3] - c) / w, 4).tolist()}
    if ref.get("bridge"):
        e["bridge"] = {"cy": round(ref["bridge"]["cy"] / w, 4), "h": round(ref["bridge"]["h"] / w, 4)}
    if construction:
        e["construction"] = construction
    return e


def _polar_about(q, centre, n=128):
    return _polar(np.asarray(q, float) - centre, n)


def fit_plate(lens, raw, outer, plates, A):
    """The real front plate (lens + outer edge + bridge) that best explains a 3/4 measurement: lens
    contour misfit + outer-edge misfit over the top and bottom (the sectors a 3/4 view shows clearly).
    lens: unsheared hull (mm), raw / outer: measured contours (mm, same centring). Returns {lens, outer,
    bridge, id, dist} in mm, lens width A, height between the measured and the plate's."""
    u = _unit(lens)
    c_raw = (raw.min(0) + raw.max(0)) / 2
    w = float(np.ptp(lens[:, 0]))
    ang, r_o = _polar_about(outer / w, c_raw / w)
    deg = np.degrees(ang)
    sect = ((deg > 45) & (deg < 135)) | ((deg < -45) & (deg > -135))
    near = sorted(range(len(plates)), key=lambda i: _chamfer(u, plates[i]["lens"]))[:PLATE_PREFILTER]
    best = None
    for i in near:
        p = plates[i]
        d_lens = _chamfer(u, p["lens"])
        _, r_p = _polar_about(p["outer"], np.zeros(2))
        d_out = float(np.mean(np.abs(r_o[sect] - r_p[sect])))
        sc = d_lens + PLATE_W_OUTER * d_out
        if best is None or sc < best[0]:
            best = (sc, p, d_lens)
    _, p, d_lens = best
    # lens height as snap() sets it: the measured one averaged with the nearest real fronts' at the measured
    # width (one plate alone is a noisier height prior than SNAP_K of them)
    B_meas = float(np.ptp(lens[:, 1]))
    B_near = float(np.mean([np.ptp(plates[i]["lens"][:, 1]) for i in near[:SNAP_K]])) * w
    B_plate = float(np.ptp(p["lens"][:, 1])) * A
    ky = (B_meas + B_near) / 2 / B_plate
    k = np.array([A, A * ky])
    out = {"lens": resample_closed(p["lens"] * k, 128), "outer": resample_closed(p["outer"] * k, 192), "id": p["id"], "dist": d_lens}
    if p.get("bridge"):
        out["bridge"] = {"cy": p["bridge"]["cy"] * A * ky, "h": p["bridge"]["h"] * A * ky}
    return out


def reconstruct(img, size, library=None, kind=None):
    """Front-view geometry from a 3/4 photo: measure, unshear, convex hull, fit a real front plate.
    kind: rim widths (mm) -> construction; the plate then comes from frames of that construction (a metal
    frame's outer edge is its thin wire, an acetate reconstruction must not get it)."""
    res = measure(img, size)
    raw = np.asarray(res["lens_contour"])
    lens = shear_and_hull(raw, res["squeeze"])
    outer = np.asarray(res["outer_contour"])  # same centring as raw (measure() centres both on the opening)
    lib = load_plates() if library is None else library
    if lib and isinstance(lib[0], dict) and len(lib) >= SNAP_K:
        # the real front plate that best explains the photo: its lens, outer edge and bridge
        plates = lib
        if kind is not None:
            _, t0, b0 = outer_from_rims(snap(lens, [e["lens"] for e in lib])[0], raw, outer, with_rims=True)
            cons = kind({"top": t0, "bottom": b0, "median": (t0 + b0) / 2})
            same = [e for e in lib if e.get("construction") == cons]
            plates = same if len(same) >= PLATE_PREFILTER else lib
        fit = fit_plate(lens, raw, outer, plates, size["lensWidth"])
        lens, outer_new, dist = fit["lens"], fit["outer"], fit["dist"]
        _, top, bottom = outer_from_rims(lens, raw, outer, with_rims=True)  # measured rims: construction
        res["plate"] = fit["id"]
        if fit.get("bridge"):
            res["bridge"] = {k: round(float(v), 2) for k, v in fit["bridge"].items()}
    else:  # a bare list of lens contours (old library format): averaged snap and a smooth rim
        lens, dist = snap(lens, [e["lens"] if isinstance(e, dict) else e for e in lib])
        outer_new, top, bottom = outer_from_rims(lens, raw, outer, with_rims=True)
    side_rim = round((top + bottom) / 2, 2)
    res["rim_mm"] = {"top": round(top, 2), "bottom": round(bottom, 2), "temporal": side_rim, "nasal": side_rim, "median": side_rim}
    res.update({"lens_contour": np.round(lens, 3).tolist(), "outer_contour": np.round(resample_closed(outer_new, 192), 3).tolist(),
                "B": round(float(np.ptp(lens[:, 1])), 1), "snap_distance": dist, "library_size": len(lib)})
    return res


def measure(img, size, squeeze=None):
    """extract()-style measurements from a 3/4 photo. squeeze: apparent / true lens aspect, None = estimate."""
    fg, bg, near, side, mid_x, lab, stats = near_lens(img)
    yy, xx = np.nonzero(lab == near)
    cx, cy = (xx.min() + xx.max()) / 2, (yy.min() + yy.max()) / 2
    for _ in range(3):
        theta, r_in, r_out, raw_in, raw_out = lens_polar(fg, bg, cx, cy, mid_x)
        x = cx + r_in * np.cos(theta)
        y = cy - r_in * np.sin(theta)
        ncx, ncy = (x.min() + x.max()) / 2, (y.min() + y.max()) / 2
        if abs(ncx - cx) < 0.5 and abs(ncy - cy) < 0.5:
            break
        cx, cy = ncx, ncy
    A = size["lensWidth"]
    xs_in = cx + r_in * np.cos(theta)
    t = temple_cue(fg, xs_in.min(), xs_in.max(), side, size)
    if squeeze is None:
        squeeze = squeeze_from(t)
    hole_w = float(np.ptp(r_in * np.cos(theta)))
    hole_h = float(np.ptp(r_in * np.sin(theta)))
    sx = (A - 2 * GROOVE_MM) / hole_w  # mm per px across
    sy = sx / squeeze  # mm per px up: heights are not foreshortened, widths are

    def to_mm(r):
        return np.stack([side * r * np.cos(theta) * sx, r * np.sin(theta) * sy], 1)  # x > 0 temporal

    hole = to_mm(r_in)
    outer = to_mm(r_out)
    c = (hole.min(0) + hole.max(0)) / 2
    hole -= c
    outer -= c
    ang = np.arctan2(hole[:, 1], hole[:, 0])
    lens_edge = hole + np.stack([np.cos(ang), np.sin(ang)], 1) * GROOVE_MM
    rim = np.linalg.norm(outer, axis=1) - np.linalg.norm(hole, axis=1)
    q = lambda m: float(np.median(rim[m])) if m.any() else float(np.median(rim))  # noqa: E731
    deg = np.degrees(ang)
    B = hole_h * sy + 2 * GROOVE_MM
    # rim colour on the near lens' rim band
    colour, colour_all, variance = rim_colour(img, fg, cx, cy, theta, r_in, r_out)
    return {
        "px_per_mm": float(1 / sy),
        "A": A, "B": round(float(B), 1),
        "DBL_listed": size["bridge"], "DBL_measured": float(size["bridge"]),  # not measurable on a 3/4 view
        "tilt_deg": 0.0, "asymmetry_mm": 0.0,
        "lens_contour": np.round(resample_closed(lens_edge, 128), 3).tolist(),
        "outer_contour": np.round(resample_closed(outer, 192), 3).tolist(),
        "rim_mm": {"top": round(q((deg > 60) & (deg < 120)), 2), "bottom": round(q((deg < -60) & (deg > -120)), 2),
                   "temporal": round(q(np.abs(deg) < 25), 2), "nasal": round(q(np.abs(deg) > 155), 2),
                   "median": round(float(np.median(rim)), 2)},
        "bridge": None,
        "rim_colour": colour,
        "rim_colour_all": colour_all,
        "rim_variance": round(variance, 1),
        "temples_above_rim": None,
        "apparent_aspect": hole_h / hole_w,
        "squeeze": squeeze,
        "temple_cue": t,
        "near_side": side,
        "_debug": {"theta": theta, "r_in": r_in, "r_out": r_out, "cx": cx, "cy": cy, "fg": fg, "bg": bg, "mid_x": mid_x},
    }


def temple_colour(img):
    """Median colour of the near temple on a 3/4 photo (#rrggbb), or None: the frame beyond the near lens."""
    try:
        fg, bg, near, side, mid_x, lab, stats = near_lens(img)
    except ValueError:
        return None
    x0 = stats[near, cv2.CC_STAT_LEFT]
    x1 = x0 + stats[near, cv2.CC_STAT_WIDTH]
    w = x1 - x0
    region = np.zeros_like(fg, bool)
    if side == 1:
        region[:, min(fg.shape[1], int(x1 + 0.25 * w)):] = True
    else:
        region[:, : max(0, int(x0 - 0.25 * w))] = True
    px = img[(fg > 0) & region]
    if len(px) < 200:
        return None
    from sources import dark_median
    return dark_median(px)
