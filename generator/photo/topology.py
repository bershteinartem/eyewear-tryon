"""Frame topology from a measured photo: rim type (full / semi-rimless / rimless) and a double bridge.

Both work on what extract() / threequarter() already measured: the lens centre and the rim band per ray
(debug "L" for a front view, the near lens for a 3/4 view) and the photo itself.

Rim type: along every ray, the strongest contrast to the white background across the rim band. A full
rim is a visible line all round; a semi-rimless frame has a bar on top and below the lens only its
polished edge or a nylon line, far fainter; a rimless one has neither.

Double bridge: in the column between the lens openings (front views only), the frame pixels above the
lens centres split into separate runs; two runs, the upper one at the height of the lens tops, are a
bridge plus a top bar (aviators, many square metal frames).
"""
import math

import cv2
import numpy as np

SECTORS = {"top": (60, 120), "bottom": (240, 300), "temporal": (-25, 25), "nasal": (155, 205)}


def contrast_to_white(img):
    lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB).astype(np.float32)
    return np.linalg.norm(lab - np.array([255.0, 128.0, 128.0], np.float32), axis=2)


def rim_contrast(img, cx, cy, theta, r_in, r_out, pad=2.0):
    """Per ray: the strongest contrast to white across the rim band (+-pad px), and the chroma of that
    pixel (a nylon line or a lens edge is neutral grey; a light gold or coloured rim is not)."""
    lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB).astype(np.float32)
    d = np.linalg.norm(lab - np.array([255.0, 128.0, 128.0], np.float32), axis=2)
    chroma = np.hypot(lab[..., 1] - 128, lab[..., 2] - 128)
    h, w = d.shape
    out = np.full(len(theta), np.nan)
    chr_ = np.full(len(theta), np.nan)
    for i, (t, ri, ro) in enumerate(zip(theta, r_in, r_out)):
        if not (np.isfinite(ri) and np.isfinite(ro)):
            continue
        rr = np.arange(ri - pad, ro + pad + 0.5, 0.5)
        xs = (cx + rr * math.cos(t)).astype(int)
        ys = (cy - rr * math.sin(t)).astype(int)
        ok = (xs >= 0) & (xs < w) & (ys >= 0) & (ys < h)
        if ok.any():
            j = int(np.argmax(d[ys[ok], xs[ok]]))
            out[i] = float(d[ys[ok], xs[ok]][j])
            chr_[i] = float(chroma[ys[ok], xs[ok]][j])
    return out, chr_


def sector(theta, values, name):
    a, b = SECTORS[name]
    deg = np.degrees(theta) % 360
    m = ((deg - a) % 360) < ((b - a) % 360)
    v = values[m]
    v = v[np.isfinite(v)]
    return float(np.median(v)) if len(v) else float("nan")


SEMI_TOP = 140.0    # a dark bar on top (clear acetate is light all round) ...
SEMI_RATIO = 0.5    # ... bottom contrast below this share of the top one: no rim below the lens ...
SEMI_MAX = 100.0    # ... and faint in absolute terms ...
SEMI_CHROMA = 12.0  # ... and neutral: a lens edge or a nylon line, not a light gold or coloured wire
FAINT = 24.0        # contrast below this all round: no visible rim at all
# acetate: a clear or two-tone kids' front also reads light below the lens, but its rim stays visible at the
# sides; a real semi-rimless acetate brow fades out there (2 of 2 labelled, 6 of 6 false in a catalogue sample)
SEMI_ACETATE_SIDE = 0.45
SEMI_ACETATE_CHROMA = 7.0


def rim_type(img, cx, cy, theta, r_in, r_out, acetate=False):
    """('full' | 'semi' | 'none', {sector: median contrast, 'bottom_chroma': ...}). Thresholds fitted on
    the hand-labelled frames (generator/tests/bench-labels.json)."""
    c, ch = rim_contrast(img, cx, cy, theta, r_in, r_out)
    s = {k: round(sector(theta, c, k), 1) for k in SECTORS}
    s["bottom_chroma"] = round(sector(theta, ch, "bottom"), 1)
    top, bottom = s["top"], s["bottom"]
    if not (np.isfinite(top) and np.isfinite(bottom)):
        return "full", s
    if top < FAINT and bottom < FAINT:
        return "none", s
    if top > SEMI_TOP and bottom < SEMI_MAX and bottom < SEMI_RATIO * top and s["bottom_chroma"] < SEMI_CHROMA:
        if acetate and not (s["temporal"] < SEMI_ACETATE_SIDE * top and s["bottom_chroma"] < SEMI_ACETATE_CHROMA):
            return "full", s
        return "semi", s
    return "full", s


def double_bridge(fg, L, R, px_per_mm, lens_h_mm):
    """Front view: (True/False, top bar {y_mm above the lens centres, h_mm} or None). Looks at a few
    columns around the midline between the lens centres, above the lens centre line."""
    cx = (L["cx"] + R["cx"]) / 2
    cy = (L["cy"] + R["cy"]) / 2
    top = int(max(0, cy - (lens_h_mm / 2 + 6) * px_per_mm))
    runs_per_col = []
    for dx in np.linspace(-1.5, 1.5, 7) * px_per_mm:
        x = int(round(cx + dx))
        if not 0 <= x < fg.shape[1]:
            continue
        col = fg[top:int(cy), x].astype(bool)
        runs, y = [], 0
        while y < len(col):
            if col[y]:
                y0 = y
                while y < len(col) and col[y]:
                    y += 1
                if (y - y0) >= 0.4 * px_per_mm:  # a run thinner than 0.4 mm is noise or an edge line
                    runs.append((top + y0, top + y))
            y += 1
        runs_per_col.append(runs)
    if not runs_per_col:
        return False, None
    n = int(np.median([len(r) for r in runs_per_col]))
    if n < 2:
        return False, None
    cols = [r for r in runs_per_col if len(r) >= 2]
    upper = np.median([r[0] for r in cols], axis=0)  # topmost run: the top bar
    y_mm = (cy - (upper[0] + upper[1]) / 2) / px_per_mm
    # a top bar sits near the lens tops; a run far below them is a bridge detail (keyhole, nose pads)
    if y_mm < 0.25 * lens_h_mm:
        return False, None
    return True, {"y_mm": round(float(y_mm), 2), "h_mm": round(float((upper[1] - upper[0]) / px_per_mm), 2)}
