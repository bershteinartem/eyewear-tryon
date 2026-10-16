"""Photo colour -> material colour that looks the same in the try-on.

The frame colour measured on a product photo (extract.rim_colour: darker half of the rim band) is what the
frame looks like, not its material colour: a glossy black acetate reads as dark grey, a thin gold wire as a
pale yellow. colour-calib.json (scripts/colour-calib.mjs) holds a grid of material colours rendered with the
widget's own materials and measured the same way; inverting it gives the material colour whose render
matches the photo.
"""
import json
import os

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
CALIB = os.path.join(HERE, "colour-calib.json")
# finish presets whose physics the calibration grid was rendered with; the others map onto the nearest
PHYSICS = {"metal": "metal_silver", "glossy": "acetate_black", "clear": "acetate_crystal", "tint": "acetate_tint"}

_cache = {}


def hex_to_bgr(h):
    return np.array([int(h[5:7], 16), int(h[3:5], 16), int(h[1:3], 16)], float)


def lab(h):
    """CIE Lab (L 0..100) of an sRGB hex."""
    x = cv2.cvtColor(np.uint8([[hex_to_bgr(h)]]), cv2.COLOR_BGR2LAB)[0, 0].astype(float)
    return np.array([x[0] * 100 / 255, x[1] - 128, x[2] - 128])


def lab_many(hexes):
    bgr = np.uint8([[hex_to_bgr(h) for h in hexes]])
    x = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)[0].astype(float)
    return np.stack([x[:, 0] * 100 / 255, x[:, 1] - 128, x[:, 2] - 128], 1)


def _table(physics):
    if physics not in _cache:
        data = json.load(open(CALIB))["presets"][PHYSICS[physics]]
        albedo = np.array([hex_to_bgr(a)[::-1] for a, _ in data])  # rgb
        shown = lab_many([r for _, r in data])
        _cache[physics] = (albedo, shown)
    return _cache[physics]


def material_colour(photo_hex, physics="glossy", k=4):
    """Material colour (#rrggbb) whose render looks like `photo_hex`: inverse-distance blend of the k
    calibration samples that render closest to it."""
    albedo, shown = _table(physics)
    d = np.linalg.norm(shown - lab(photo_hex), axis=1)
    idx = np.argsort(d)[:k]
    w = 1.0 / (d[idx] + 1e-3)
    rgb = (albedo[idx] * w[:, None]).sum(0) / w.sum()
    return "#%02x%02x%02x" % tuple(int(round(v)) for v in np.clip(rgb, 0, 255))


def rendered_colour(material_hex, physics="glossy", k=4):
    """How a material colour looks rendered (blend of the nearest calibration samples, for checks)."""
    albedo, shown = _table(physics)
    d = np.linalg.norm(albedo - hex_to_bgr(material_hex)[::-1], axis=1)
    idx = np.argsort(d)[:k]
    w = 1.0 / (d[idx] + 1e-3)
    lab_ = (shown[idx] * w[:, None]).sum(0) / w.sum()
    x = np.uint8([[[lab_[0] * 255 / 100, lab_[1] + 128, lab_[2] + 128]]])
    b, g, r = cv2.cvtColor(x, cv2.COLOR_LAB2BGR)[0, 0]
    return "#%02x%02x%02x" % (r, g, b)


def chroma(photo_hex):
    L, a, b = lab(photo_hex)
    return float(np.hypot(a, b))


def family(hex_colour, metal=False):
    """Colour family of an sRGB hex as a shopper would name it."""
    b, g, r = (int(hex_colour[i:i + 2], 16) for i in (5, 3, 1))
    L, A, B = cv2.cvtColor(np.uint8([[[b, g, r]]]), cv2.COLOR_BGR2LAB)[0, 0].astype(float)
    L, A, B = L * 100 / 255, A - 128, B - 128
    C = float(np.hypot(A, B))
    h = (np.degrees(np.arctan2(B, A)) + 360) % 360
    if L < 18 and C < 12:
        return "black"
    if metal and C >= 6 and 55 <= h <= 110 and L > 40:
        return "gold"  # pale gold wire photographs nearly neutral on white (C 6..10)
    if C < 10:
        return "black" if L < 36 else "grey"  # black frames photograph at L 15..34, grey ones from ~40
    if metal and 60 <= h <= 105 and L > 55:
        return "gold"
    if 20 <= h < 75:
        return "pink" if L > 70 and h < 50 else ("brown" if L < 60 else "gold")
    if h >= 345 or h < 20:
        return "pink" if L > 62 else "red"
    if 75 <= h < 165:
        return "green" if C > 15 else "grey"
    if 165 <= h < 300:
        return "blue"
    return "purple" if C > 12 else "grey"


FAMILY_RU = {"black": "Чёрный", "grey": "Серый", "gold": "Золотистый", "brown": "Коричневый", "red": "Красный",
             "pink": "Розовый", "purple": "Фиолетовый", "blue": "Синий", "green": "Зелёный"}


def _lut(physics, n=33):
    """3D table photo colour -> material colour on an n^3 sRGB grid (rgb, uint8), cached."""
    key = ("lut", physics, n)
    if key not in _cache:
        albedo, shown = _table(physics)
        g = np.linspace(0, 255, n)
        grid = np.stack(np.meshgrid(g, g, g, indexing="ij"), -1).reshape(-1, 3)  # r, g, b
        bgr = np.uint8(grid[:, ::-1].reshape(1, -1, 3).round())
        x = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)[0].astype(float)
        target = np.stack([x[:, 0] * 100 / 255, x[:, 1] - 128, x[:, 2] - 128], 1)
        out = np.empty_like(grid)
        for i in range(0, len(target), 4096):  # inverse-distance blend of the 4 nearest samples
            d = np.linalg.norm(target[i:i + 4096, None, :] - shown[None], axis=2)
            idx = np.argpartition(d, 4, axis=1)[:, :4]
            dd = np.take_along_axis(d, idx, 1)
            w = 1.0 / (dd + 1e-3)
            out[i:i + 4096] = (albedo[idx] * w[..., None]).sum(1) / w.sum(1, keepdims=True)
        _cache[key] = np.clip(out, 0, 255).reshape(n, n, n, 3)
    return _cache[key]


def to_material(img_bgr, physics="glossy"):
    """A photo texture (BGR) recoloured so it renders like the photo: the calibration per pixel,
    trilinear in the 3D table."""
    lut = _lut(physics)
    n = lut.shape[0]
    rgb = img_bgr[..., ::-1].reshape(-1, 3).astype(float) * (n - 1) / 255
    i0 = np.clip(np.floor(rgb).astype(int), 0, n - 2)
    f = rgb - i0
    out = np.zeros_like(rgb)
    for dr in (0, 1):
        for dg in (0, 1):
            for db in (0, 1):
                w = (f[:, 0] if dr else 1 - f[:, 0]) * (f[:, 1] if dg else 1 - f[:, 1]) * (f[:, 2] if db else 1 - f[:, 2])
                out += w[:, None] * lut[i0[:, 0] + dr, i0[:, 1] + dg, i0[:, 2] + db]
    return np.uint8(out.round()).reshape(img_bgr.shape[:2] + (3,))[..., ::-1].copy()
