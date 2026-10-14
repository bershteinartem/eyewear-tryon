"""Front product photo + printed size (52-18-140) -> real frame geometry in millimetres.

  generator/.venv/bin/python generator/photo/extract.py --product 76267 --shape rectangle --photo 1 \
      --construction acetate --out generator/refs/rectangle.json --debug /tmp/dbg.png

Works on catalogue photos shot straight from the front on a white background. Temples seen through
the lenses, lens logos and reflections only ever make the lens opening look smaller, so the inner
rim is fitted as a robust "upper envelope" in polar coordinates and those dips are ignored.
Wearer's left lens = image right lens; output uses x>0 temporal, y up, millimetres.
"""
import argparse
import json
import math
import os
import sys

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
N_RAYS = 720
HARMONICS = 14
GROOVE_MM = 0.6  # lens edge sits this deep in the rim on each side


def foreground_mask(img, thresh=26.0):
    if os.environ.get('EWT_SEGMENTER') == 'sam':  # learned segmentation (segment.py) instead of the colour threshold
        import segment
        return segment.frame_mask(img)
    thresh = float(os.environ.get('EWT_FG_THRESH', thresh))
    lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB).astype(np.float32)
    white = np.array([255.0, 128.0, 128.0])
    d = np.linalg.norm(lab - white, axis=2)
    fg = (d > thresh).astype(np.uint8)
    if os.environ.get('EWT_FG_OPEN', '1') != '0':
        fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    close = int(os.environ.get('EWT_FG_CLOSE', 0))  # px; bridges highlight gaps in thin metal rims
    if close:
        fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (close, close)))
    # keep the frame: the largest connected component (+ anything overlapping its bbox closely)
    n, lab_img, stats, _ = cv2.connectedComponentsWithStats(fg, 8)
    if n <= 1:
        raise ValueError("no frame found")
    big = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    keep = np.zeros_like(fg)
    for i in range(1, n):
        if stats[i, cv2.CC_STAT_AREA] > 0.02 * stats[big, cv2.CC_STAT_AREA] or i == big:
            keep[lab_img == i] = 1
    return keep


def background_mask(fg):
    """Pixels connected to the image border through non-frame pixels."""
    h, w = fg.shape
    free = (fg == 0).astype(np.uint8)
    ff = free.copy()
    mask = np.zeros((h + 2, w + 2), np.uint8)
    for x, y in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)]:
        if ff[y, x]:
            cv2.floodFill(ff, mask, (x, y), 2)
    return ff == 2


def robust_fourier(theta, r, harmonics=HARMONICS, iters=8, envelope=True):
    """Least-squares Fourier series r(theta); with envelope=True dips below the fit are down-weighted.
    NaN samples are ignored (zero weight) and get the fitted value."""
    cols = [np.ones_like(theta)]
    for k in range(1, harmonics + 1):
        cols += [np.cos(k * theta), np.sin(k * theta)]
    X = np.stack(cols, axis=1)
    valid = np.isfinite(r)
    r = np.where(valid, r, 0.0)
    wts = valid.astype(float)
    coef = None
    # Tikhonov penalty growing with harmonic order keeps the series smooth across gaps (rejected rays)
    order = np.concatenate([[0]] + [[k, k] for k in range(1, harmonics + 1)]).astype(float)
    lam = 0.02 * len(theta) * (order / harmonics) ** 4
    for _ in range(iters):
        WX = X * wts[:, None]
        coef = np.linalg.solve(X.T @ WX + np.diag(lam), WX.T @ r)
        res = r - X @ coef
        scale = 1.4826 * np.median(np.abs(res)) + 1e-6
        scale = 1.4826 * np.median(np.abs(res[valid])) + 1e-6
        if envelope:
            wts = np.where(res < -1.5 * scale, 0.02, 1.0)
        else:
            wts = 1.0 / (1.0 + (res / (2.5 * scale)) ** 2)
        wts = wts * valid
    return X @ coef


def cast(mask_stop, cx, cy, theta, r0=0.0, rmax=2000):
    """Distance from (cx,cy) along each angle to the first pixel where mask_stop is true."""
    h, w = mask_stop.shape
    out = np.full(len(theta), np.nan)
    steps = np.arange(r0, rmax, 0.5)
    for i, t in enumerate(theta):
        xs = (cx + steps * math.cos(t)).astype(int)
        ys = (cy - steps * math.sin(t)).astype(int)
        ok = (xs >= 0) & (xs < w) & (ys >= 0) & (ys < h)
        hit = np.nonzero(mask_stop[ys[ok], xs[ok]])[0]
        if len(hit):
            out[i] = steps[ok][hit[0]]
    return out


def lens_polar(fg, bg, cx, cy, mid_x):
    """Per angle: outer rim edge = first background pixel (rays stop at the frame's midline on the
    nasal side); inner rim edge = start of the contiguous frame run that ends at that outer edge.
    Temples seen through the lens are separated from that run by lens pixels, so they are skipped."""
    h, w = fg.shape
    theta = np.linspace(0, 2 * math.pi, N_RAYS, endpoint=False)
    steps = np.arange(0, 2000, 0.5)
    r_in = np.full(N_RAYS, np.nan)
    r_out = np.full(N_RAYS, np.nan)
    at_mid = np.zeros(N_RAYS, bool)
    side = 1 if cx > mid_x else -1
    for i, t in enumerate(theta):
        xs = cx + steps * math.cos(t)
        ys = cy - steps * math.sin(t)
        ok = (xs >= 0) & (xs < w - 1) & (ys >= 0) & (ys < h - 1)
        ok &= side * (xs - mid_x) > 0
        idx = np.nonzero(~ok)[0]
        n = idx[0] if len(idx) else len(steps)
        xi = xs[:n].astype(int)
        yi = ys[:n].astype(int)
        f = fg[yi, xi].astype(bool)
        b = bg[yi, xi]
        hit_bg = np.nonzero(b)[0]
        end = hit_bg[0] if len(hit_bg) else n  # midline reached (bridge) when no background
        at_mid[i] = not len(hit_bg)
        if end == 0 or not f[:end].any():
            continue
        j = end - 1
        while j >= 0 and not f[j]:
            j -= 1
        if j < 0:
            continue
        k = j
        while k > 0 and f[k - 1]:
            k -= 1
        r_in[i] = steps[k]
        r_out[i] = steps[min(end, n - 1)]
    fill = lambda a: np.nan_to_num(a, nan=np.nanmedian(a))  # noqa: E731
    # where a temple merges into the rim near the hinge the run is abnormally thick: drop those rays
    thick = fill(r_out) - fill(r_in)
    tfit = robust_fourier(theta, thick, harmonics=6, envelope=False)
    mad = 1.4826 * np.median(np.abs(thick - tfit)) + 0.5
    med = np.median(thick[~at_mid])
    too_thick = (thick > tfit + 3 * mad) | (thick > max(1.55 * med, med + 12))
    r_in = np.where(too_thick & ~at_mid, np.nan, r_in)
    r_in_fit = robust_fourier(theta, r_in, envelope=True)
    # the outer silhouette has sharp features (bridge, end pieces): light circular median only
    ro = remove_temple_horns(theta, fill(r_out), r_in_fit, side, at_mid)
    # below the lens centre a ray that reaches the midline without meeting background ran through the
    # nose pads and their arms (clear silicone, thin metal), not the bridge, which sits higher: give
    # those rays the rim's ordinary width instead of filling the whole nose triangle
    rim_med = float(np.median((ro - r_in_fit)[~at_mid])) if (~at_mid).any() else 0.0
    lower_nasal = (np.sin(theta) < -0.1) & (side * np.cos(theta) < -0.3)
    nose = lower_nasal & (at_mid | (ro - r_in_fit > 2.5 * rim_med))
    ro = np.where(nose, r_in_fit + rim_med, ro)
    k = 5
    padded = np.concatenate([ro[-k:], ro, ro[:k]])
    r_out_fit = np.array([np.median(padded[i:i + 2 * k + 1]) for i in range(len(ro))])
    return theta, r_in_fit, r_out_fit, r_in, r_out

HORN_SUSPECT = []  # filled per extract() call: corner-step score, see remove_temple_horns


def remove_temple_horns(theta, r_out, r_in, side, at_mid):
    """Front views shot from slightly above show the temples rising over the top rim at the temporal
    corners, so the outer edge runs up the temple. Real corner flares (wayfarer, cat-eye) thicken the
    rim smoothly; a temple joins it with a jump of several rim widths between neighbouring rays. Between
    such a jump and the point where the rim is back to its own width, the rim width is interpolated."""
    n = len(theta)
    thick = r_out - r_in
    med = float(np.median(thick[~at_mid]))
    # upper temporal sector, 3..80 degrees from the temporal axis
    ang = np.degrees(np.arctan2(np.sin(theta), side * np.cos(theta)))
    sector = (ang > 3) & (ang < 80) & ~at_mid
    idx = np.nonzero(sector)[0]
    order = idx[np.argsort(ang[idx])]  # sector rays from the temporal axis upwards
    if len(order) > 8:
        ts = thick[order]
        step6 = float(np.abs(np.convolve(np.diff(ts), np.ones(6), "valid")).max() / med)
        # kept for calibration only: on the first 39 catalogue frames clean acetate corners scored
        # 1.3..2.5 and frames with temples above the rim 1.4..4, so it can't flag them on its own
        if step6 > 1.0 and ts.max() / med > 3.3:
            HORN_SUSPECT.append(round(step6, 2))
    jump = np.abs(np.diff(thick, append=thick[:1]))
    big = np.nonzero(sector & (jump > max(2.0 * med, 6.0)))[0]
    if not len(big):
        return r_out
    pos = {int(r): i for i, r in enumerate(order)}
    hits = sorted(pos[int(b)] for b in big if int(b) in pos)
    # the horn spans from the first jump to the last; with one jump it runs on the high side until
    # the width is back near the level on the low side
    lo, hi = hits[0], hits[-1] + 1
    t = thick[order]
    if lo == hi - 1:
        j = lo
        if t[min(j + 1, len(t) - 1)] > t[j]:  # rises at j: horn above the jump
            base = t[j]
            k = j + 1
            while k < len(t) - 1 and t[k] > base + 0.3 * med:
                k += 1
            lo, hi = j, k
        else:  # falls after j: horn below the jump
            base = t[min(j + 1, len(t) - 1)]
            k = j
            while k > 0 and t[k] > base + 0.3 * med:
                k -= 1
            lo, hi = k, j + 1
    if hi - lo < 2:
        return r_out
    a, b = t[lo], t[min(hi, len(t) - 1)]
    t = t.copy()
    t[lo:hi + 1] = np.linspace(a, b, hi - lo + 1)[: len(t[lo:hi + 1])]
    out = r_out.copy()
    out[order] = r_in[order] + t
    return out


def rim_colour(img, fg, cx, cy, theta, r_in, r_out):
    """Frame colour over the rim band: (#rrggbb of the darker half, #rrggbb of all, brightness spread).
    Every ray, three points across the rim. Edge pixels blend with the white background and glints are
    white too, both only ever lighten a pixel, so the darker half of the band is a plastic frame's own
    colour. Polished metal is different: its dark half is the mirrored surroundings and the eye reads the
    metal from the whole band."""
    h, w = fg.shape[:2]
    band = []
    for t, ri, ro in zip(theta, r_in, r_out):
        for f in (0.3, 0.5, 0.7):
            rr = ri + (ro - ri) * f
            x, y = int(cx + rr * math.cos(t)), int(cy - rr * math.sin(t))
            if 0 <= x < w and 0 <= y < h and fg[y, x]:
                band.append(img[y, x])
    if not band:
        return "#000000", "#000000", 0.0
    band = np.array(band)
    lum = cv2.cvtColor(band.reshape(-1, 1, 3).astype(np.uint8), cv2.COLOR_BGR2LAB)[:, 0, 0].astype(float)
    rgb = band[:, ::-1].astype(float)
    dark = rgb[lum <= np.median(lum)]
    hx = lambda c: "#%02x%02x%02x" % tuple(int(v) for v in c)  # noqa: E731
    return hx(np.median(dark, 0)), hx(np.median(rgb, 0)), float(np.std(rgb.mean(1)))


def centre_of(theta, r, cx, cy):
    x = cx + r * np.cos(theta)
    y = cy - r * np.sin(theta)
    return (x.min() + x.max()) / 2, (y.min() + y.max()) / 2, x, y


def fill_islands(fg, bg, max_frac=0.004):
    """Fill small enclosed light regions inside the frame (rivets, logos, glints on the rim)."""
    holes = ((fg == 0) & ~bg).astype(np.uint8)
    n, lab, stats, _ = cv2.connectedComponentsWithStats(holes, 8)
    out = fg.copy()
    limit = max_frac * fg.size
    for i in range(1, n):
        if stats[i, cv2.CC_STAT_AREA] < limit:
            out[lab == i] = 1
    return out


def extract(img, size, construction):
    HORN_SUSPECT.clear()
    fg = foreground_mask(img)
    bg = background_mask(fg)
    fg = fill_islands(fg, bg)
    h, w = fg.shape
    ys, xs = np.nonzero(fg)
    x0, x1 = xs.min(), xs.max()
    mid = (x0 + x1) / 2
    holes = (~bg) & (fg == 0)
    # seed: right-half (wearer's left) enclosed white area
    n, lab, stats, cents = cv2.connectedComponentsWithStats(holes.astype(np.uint8), 8)
    right = [i for i in range(1, n) if cents[i][0] > mid and stats[i, cv2.CC_STAT_AREA] > 200]
    left = [i for i in range(1, n) if cents[i][0] < mid and stats[i, cv2.CC_STAT_AREA] > 200]
    if not right or not left:
        raise ValueError("could not find both lens openings")

    def seed(ids):
        m = np.isin(lab, ids)
        yy, xx = np.nonzero(m)
        return (xx.min() + xx.max()) / 2, (yy.min() + yy.max()) / 2

    lens = {}
    for side, ids in (("L", right), ("R", left)):
        cx, cy = seed(ids)
        for _ in range(3):  # re-centre on the fitted opening's boxing centre
            theta, r_in, r_out, raw_in, raw_out = lens_polar(fg, bg, cx, cy, mid)
            ncx, ncy, hx, hy = centre_of(theta, r_in, cx, cy)
            if abs(ncx - cx) < 0.5 and abs(ncy - cy) < 0.5:
                break
            cx, cy = ncx, ncy
        lens[side] = dict(cx=cx, cy=cy, theta=theta, r_in=r_in, r_out=r_out, raw_in=raw_in, raw_out=raw_out)

    L, R = lens["L"], lens["R"]
    hole_w_px = np.mean([np.ptp(L["r_in"] * np.cos(L["theta"])), np.ptp(R["r_in"] * np.cos(R["theta"]))])
    hole_h_px = np.mean([np.ptp(L["r_in"] * np.sin(L["theta"])), np.ptp(R["r_in"] * np.sin(R["theta"]))])
    A = size["lensWidth"]
    px_per_mm = hole_w_px / (A - 2 * GROOVE_MM)
    B = hole_h_px / px_per_mm + 2 * GROOVE_MM

    # bridge: gap between the openings' boxing boxes
    lx = L["cx"] + L["r_in"] * np.cos(L["theta"])
    rx = R["cx"] + R["r_in"] * np.cos(R["theta"])
    gap_mm = (lx.min() - rx.max()) / px_per_mm
    dbl_measured = gap_mm - 2 * GROOVE_MM
    tilt = math.degrees(math.atan2(L["cy"] - R["cy"], L["cx"] - R["cx"]))

    # left lens in mm, x>0 temporal (image right), y up, boxing centre at origin
    def to_mm(lensd, r):
        x = (r * np.cos(lensd["theta"])) / px_per_mm
        y = (r * np.sin(lensd["theta"])) / px_per_mm
        return np.stack([x, y], 1)

    hole_L = to_mm(L, L["r_in"])
    hole_R = to_mm(R, R["r_in"]) * np.array([-1, 1])  # mirror the right lens onto the left one
    outer_L = to_mm(L, L["r_out"])
    outer_R = to_mm(R, R["r_out"]) * np.array([-1, 1])
    # mirrored right lens: resample on the same angles (mirror flips theta -> pi - theta)
    def polar_resample(pts):
        ang = np.arctan2(pts[:, 1], pts[:, 0])
        rad = np.hypot(pts[:, 0], pts[:, 1])
        order = np.argsort(ang)
        ang, rad = ang[order], rad[order]
        target = np.linspace(-math.pi, math.pi, N_RAYS, endpoint=False)
        return np.interp(target, ang, rad, period=2 * math.pi), target

    rhL, tgt = polar_resample(hole_L)
    rhR, _ = polar_resample(hole_R)
    roL, _ = polar_resample(outer_L)
    roR, _ = polar_resample(outer_R)
    asym_mm = float(np.abs(rhL - rhR).max())
    rh = (rhL + rhR) / 2
    ro = (roL + roR) / 2
    hole = np.stack([rh * np.cos(tgt), rh * np.sin(tgt)], 1)
    outer = np.stack([ro * np.cos(tgt), ro * np.sin(tgt)], 1)
    # recentre on the opening's boxing centre
    c = (hole.min(0) + hole.max(0)) / 2
    hole -= c
    outer -= c
    # lens edge = opening grown by the groove depth
    nrm = np.stack([np.cos(tgt), np.sin(tgt)], 1)
    lens_edge = hole + nrm * GROOVE_MM
    rim = ro - rh
    q = lambda a: float(np.percentile(rim[a], 50))  # noqa: E731
    top = (tgt > math.radians(60)) & (tgt < math.radians(120))
    bottom = (tgt < math.radians(-60)) & (tgt > math.radians(-120))
    temporal = np.abs(tgt) < math.radians(25)
    nasal = np.abs(tgt) > math.radians(155)

    # bridge band: frame pixels in the column between the openings
    colx = int(round((lx.min() + rx.max()) / 2))
    col = fg[:, max(colx - 2, 0): colx + 3].max(1)
    runs = np.nonzero(col)[0]
    yc = (L["cy"] + R["cy"]) / 2
    bridge = None
    if len(runs):
        # contiguous run nearest to the lens centre line, upper part
        segs = np.split(runs, np.nonzero(np.diff(runs) > 2)[0] + 1)
        segs = [s for s in segs if len(s) > 2]
        if segs:
            best = min(segs, key=lambda s: abs((s[0] + s[-1]) / 2 - (yc - hole_h_px * 0.25)))
            bridge = {"cy": float((yc - (best[0] + best[-1]) / 2) / px_per_mm), "h": float(len(best) / px_per_mm),
                      "segments": len(segs)}

    # colour of the rim over the rim band of the left lens
    colour, colour_all, variance = rim_colour(img, fg, L["cx"], L["cy"], L["theta"], L["r_in"], L["r_out"])

    return {
        "px_per_mm": float(px_per_mm),
        "A": A, "B": round(float(B), 1),
        "DBL_listed": size["bridge"], "DBL_measured": round(float(dbl_measured), 1),
        "tilt_deg": round(tilt, 2),
        "asymmetry_mm": round(asym_mm, 2),
        "lens_contour": np.round(resample_closed(lens_edge, 128), 3).tolist(),
        "outer_contour": np.round(resample_closed(outer, 192), 3).tolist(),
        "rim_mm": {"top": round(q(top), 2), "bottom": round(q(bottom), 2), "temporal": round(q(temporal), 2), "nasal": round(q(nasal), 2),
                   "median": round(float(np.median(rim)), 2)},
        "bridge": bridge,
        "rim_colour": colour,
        "rim_colour_all": colour_all,
        "rim_variance": round(variance, 1),
        "temples_above_rim": max(HORN_SUSPECT) if HORN_SUSPECT else None,
        "_debug": {"L": L, "R": R, "fg": fg, "bg": bg},
    }


def resample_closed(p, n):
    closed = np.vstack([p, p[:1]])
    seg = np.linalg.norm(np.diff(closed, axis=0), axis=1)
    cum = np.concatenate([[0], np.cumsum(seg)])
    t = np.linspace(0, cum[-1], n, endpoint=False)
    return np.stack([np.interp(t, cum, closed[:, 0]), np.interp(t, cum, closed[:, 1])], 1)


def draw_debug(img, res, path):
    vis = img.copy()
    for side in ("L", "R"):
        d = res["_debug"][side]
        for r, col in ((d["r_in"], (0, 200, 0)), (d["r_out"], (255, 0, 200))):
            pts = np.stack([d["cx"] + r * np.cos(d["theta"]), d["cy"] - r * np.sin(d["theta"])], 1).astype(np.int32)
            cv2.polylines(vis, [pts], True, col, 2)
        cv2.circle(vis, (int(d["cx"]), int(d["cy"])), 4, (0, 0, 255), -1)
    cv2.imwrite(path, vis)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--product", required=True)
    ap.add_argument("--photo", type=int, default=1)
    ap.add_argument("--shape", required=True)
    ap.add_argument("--construction", default="acetate", choices=["acetate", "metal", "browline"])
    ap.add_argument("--out", required=True)
    ap.add_argument("--debug")
    a = ap.parse_args()
    d = os.path.join(ROOT, "assets-src", "products", a.product)
    prod = json.load(open(os.path.join(d, "product.json")))
    img = cv2.imread(os.path.join(d, f"photo_{a.photo}.jpg"))
    res = extract(img, prod["size"], a.construction)
    if a.debug:
        draw_debug(img, res, a.debug)
    res.pop("_debug")
    res.update({"shape": a.shape, "construction": a.construction, "product": {k: prod[k] for k in ("id", "name", "size_raw", "material", "url")},
                "temple": prod["size"].get("templeLength") or 140})
    warnings = []
    if abs(res["DBL_measured"] - res["DBL_listed"]) > 2.0:
        warnings.append(f"bridge measured {res['DBL_measured']} vs listed {res['DBL_listed']}")
    if res["asymmetry_mm"] > 1.0:
        warnings.append(f"left/right asymmetry {res['asymmetry_mm']} mm")
    res["warnings"] = warnings
    os.makedirs(os.path.dirname(a.out), exist_ok=True)
    json.dump(res, open(a.out, "w"), ensure_ascii=False, indent=1)
    print(json.dumps({k: res[k] for k in ("A", "B", "DBL_listed", "DBL_measured", "tilt_deg", "asymmetry_mm", "rim_mm", "bridge", "rim_colour", "rim_variance", "warnings")}, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
