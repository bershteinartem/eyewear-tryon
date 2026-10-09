"""Lens contour math. Pure numpy, no bpy, so it can be unit-tested with plain python.

Convention for a single lens (the wearer's LEFT lens, which sits on +X):
  x > 0 is temporal (towards the ear), x < 0 is nasal, y > 0 is up. Units: mm.
  The contour is centred on its boxing centre and has boxing size A x B exactly.
"""
import math
import numpy as np

N_POINTS = 128


def _superellipse(theta, a, b, n_top, n_bottom, n_side=None):
    c, s = np.cos(theta), np.sin(theta)
    n = np.where(s >= 0, n_top, n_bottom)
    nx = n if n_side is None else n_side
    x = a * np.sign(c) * np.abs(c) ** (2.0 / nx)
    y = b * np.sign(s) * np.abs(s) ** (2.0 / n)
    return x, y


def _smooth(t):
    t = np.clip(t, 0.0, 1.0)
    return t * t * (3 - 2 * t)


def catmull_rom_closed(ctrl, samples=2048):
    """Closed Catmull-Rom spline through control points (N,2)."""
    P = np.asarray(ctrl, dtype=float)
    n = len(P)
    per = samples // n
    out = []
    for i in range(n):
        p0, p1, p2, p3 = P[(i - 1) % n], P[i], P[(i + 1) % n], P[(i + 2) % n]
        t = np.linspace(0, 1, per, endpoint=False)[:, None]
        out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t ** 2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t ** 3))
    return np.vstack(out)


def raw_contour(spec, samples=2048):
    """Closed contour before normalisation, shape-specific modifiers applied."""
    A, B = spec["A"], spec["B"]
    spline = spec.get("contour", {}).get("spline")
    if spline is not None:
        # control points in units of the boxing box (x in -0.5..0.5 temporal positive, y in -0.5..0.5)
        return catmull_rom_closed(np.asarray(spline) * np.array([A, B]), samples)
    a, b = A / 2, B / 2
    s = spec.get("contour", {})
    theta = np.linspace(0, 2 * math.pi, samples, endpoint=False)
    x, y = _superellipse(theta, a, b, s.get("n_top", 2.0), s.get("n_bottom", 2.0), s.get("n_side"))

    # trapezoid: shrink width towards the bottom (wayfarer, rectangle with taper)
    taper = s.get("taper", 0.0)
    if taper:
        x = x * (1 - taper * _smooth((b - y) / (2 * b)))

    # nasal drop: bottom of lens bulges towards the nose (aviator teardrop)
    drop = s.get("nasal_drop", 0.0)
    if drop:
        w = _smooth(-y / b) * _smooth((a - x) / (2 * a))
        x = x - drop * w * 0.6
        y = y - drop * w

    # temporal lift: upper outer corner pulled up and out (cat-eye, wayfarer)
    lift = s.get("temporal_lift", 0.0)
    if lift:
        w = _smooth(x / a) ** s.get("lift_power", 2.0) * _smooth((y + b * 0.2) / (1.2 * b))
        y = y + lift * w
        x = x + lift * 0.45 * w

    # top line tilt: rises towards the temple (positive) or towards the nose (negative)
    tilt = s.get("top_tilt", 0.0)
    if tilt:
        y = y + tilt * (x / a) * _smooth(y / b)

    # nasal flatten: flatter nasal side (common in rectangles and aviators)
    flat = s.get("nasal_flat", 0.0)
    if flat:
        x = np.where(x < 0, x * (1 - flat * _smooth(1 - np.abs(y) / b)) - flat * a * 0.0, x)

    return np.stack([x, y], axis=1)


def resample(poly, n=N_POINTS):
    closed = np.vstack([poly, poly[:1]])
    seg = np.linalg.norm(np.diff(closed, axis=0), axis=1)
    cum = np.concatenate([[0], np.cumsum(seg)])
    targets = np.linspace(0, cum[-1], n, endpoint=False)
    out = np.empty((n, 2))
    for i, t in enumerate(targets):
        j = np.searchsorted(cum, t, side="right") - 1
        j = min(j, len(seg) - 1)
        f = (t - cum[j]) / seg[j] if seg[j] > 0 else 0
        out[i] = closed[j] * (1 - f) + closed[j + 1] * f
    return out


def lens_contour(spec, n=N_POINTS):
    """Normalised contour: boxing centre at origin, boxing size exactly A x B, CCW.
    spec["contour"]["points"] (mm, e.g. measured from a product photo) overrides the parametric shape."""
    pts = spec.get("contour", {}).get("points")
    p = np.asarray(pts, dtype=float) if pts is not None else raw_contour(spec)
    mn, mx = p.min(axis=0), p.max(axis=0)
    p = (p - (mn + mx) / 2) * np.array([spec["A"] / (mx[0] - mn[0]), spec["B"] / (mx[1] - mn[1])])
    if polygon_area(p) < 0:
        p = p[::-1]
    return resample(p, n)


def polygon_area(p):
    x, y = p[:, 0], p[:, 1]
    return 0.5 * np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y)


def offset_contour(p, d):
    """Offset a CCW closed contour outward by d (mm) along vertex normals."""
    prev, nxt = np.roll(p, 1, axis=0), np.roll(p, -1, axis=0)
    t = nxt - prev
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    normal = np.stack([t[:, 1], -t[:, 0]], axis=1)  # outward for CCW
    return p + normal * d


def signed_distance(points, poly, chunk=4096):
    """Signed distance from many points (M,2) to closed polygon (N,2). Negative inside."""
    if len(points) > chunk:
        return np.concatenate([signed_distance(points[i:i + chunk], poly, chunk) for i in range(0, len(points), chunk)])
    a = poly
    b = np.roll(poly, -1, axis=0)
    ab = b - a  # (N,2)
    pa = points[:, None, :] - a[None, :, :]  # (M,N,2)
    h = np.clip((pa * ab[None]).sum(-1) / (ab * ab).sum(-1)[None], 0, 1)
    d = np.linalg.norm(pa - ab[None] * h[..., None], axis=-1).min(axis=1)
    # even-odd inside test
    y = points[:, 1:2]
    cond = (a[None, :, 1] > y) != (b[None, :, 1] > y)
    xint = a[None, :, 0] + (y - a[None, :, 1]) * ab[None, :, 0] / np.where(ab[None, :, 1] == 0, 1e-12, ab[None, :, 1])
    inside = (cond & (points[:, 0:1] < xint)).sum(axis=1) % 2 == 1
    return np.where(inside, -d, d)


def marching_squares(field, x0, y0, step, level=0.0):
    """Extract closed iso-contours from a 2D scalar grid field[j, i] (y, x).
    Returns a list of (K,2) arrays in world units."""
    f = field - level
    H, W = f.shape
    segs = {}

    def interp(i0, j0, i1, j1):
        v0, v1 = f[j0, i0], f[j1, i1]
        t = v0 / (v0 - v1) if v0 != v1 else 0.5
        return (round(x0 + (i0 + (i1 - i0) * t) * step, 6), round(y0 + (j0 + (j1 - j0) * t) * step, 6))

    edges_list = []
    for j in range(H - 1):
        for i in range(W - 1):
            v = [f[j, i], f[j, i + 1], f[j + 1, i + 1], f[j + 1, i]]
            idx = sum(1 << k for k in range(4) if v[k] < 0)
            if idx == 0 or idx == 15:
                continue
            e = {
                0: lambda: interp(i, j, i + 1, j),
                1: lambda: interp(i + 1, j, i + 1, j + 1),
                2: lambda: interp(i, j + 1, i + 1, j + 1),
                3: lambda: interp(i, j, i, j + 1),
            }
            table = {
                1: [(3, 0)], 2: [(0, 1)], 3: [(3, 1)], 4: [(1, 2)], 5: [(3, 2), (1, 0)] if (sum(v) / 4) >= 0 else [(3, 0), (1, 2)],
                6: [(0, 2)], 7: [(3, 2)], 8: [(2, 3)], 9: [(2, 0)], 10: [(0, 3), (2, 1)] if (sum(v) / 4) >= 0 else [(0, 1), (2, 3)],
                11: [(2, 1)], 12: [(1, 3)], 13: [(1, 0)], 14: [(0, 3)],
            }
            for ea, eb in table[idx]:
                edges_list.append((e[ea](), e[eb]()))

    nxt = {}
    for a, b in edges_list:
        nxt.setdefault(a, []).append(b)
    loops = []
    used = set()
    for a, b in edges_list:
        if (a, b) in used:
            continue
        start = a
        loop = [a]
        used.add((a, b))
        cur = b
        while cur != start:
            loop.append(cur)
            options = [n for n in nxt.get(cur, []) if (cur, n) not in used]
            if not options:
                break
            used.add((cur, options[0]))
            cur = options[0]
        if cur == start and len(loop) > 8:
            loops.append(np.array(loop))
    return loops


def simplify(poly, tol=0.02):
    """Drop nearly collinear points (tol in mm)."""
    keep = [poly[0]]
    for i in range(1, len(poly) - 1):
        a, b, c = keep[-1], poly[i], poly[i + 1]
        ab, ac = b - a, c - a
        cross = abs(ab[0] * ac[1] - ab[1] * ac[0]) / (np.linalg.norm(ac) + 1e-12)
        if cross > tol or np.linalg.norm(b - a) > 1.5:
            keep.append(b)
    keep.append(poly[-1])
    return np.array(keep)


def smin(a, b, k):
    """Polynomial smooth minimum (fillet radius ~k)."""
    if k <= 0:
        return np.minimum(a, b)
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0, 1)
    return b * (1 - h) + a * h - k * h * (1 - h)


def sd_round_box(px, py, cx, cy, hw, hh, r):
    qx = np.abs(px - cx) - hw + r
    qy = np.abs(py - cy) - hh + r
    return np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) + np.minimum(np.maximum(qx, qy), 0) - r
