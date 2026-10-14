"""Per-product colour texture of the frame front, cut from its front photo.

The generator gives the front a planar UV map (u = x / 50 mm, v = z / 50 mm, origin halfway between the
lens boxing centres; generator/build.py finish_mesh), and extract() knows where those centres are on the
photo and its scale. So the texture is just the photo cropped to a box in millimetres; the widget maps it
with that box (variant.texture in the catalogue). Background and lens openings are filled with the nearest
frame colour so the rim edges carry no white fringe; specular highlights are flattened, the renderer adds
its own.
"""
import cv2
import numpy as np

PX_PER_MM = 8.0
MAX_W = 1024


def make(img, debug, res, margin_mm=3.0):
    """(texture image BGR, box [x0, x1, z0, z1] in mm) from a front photo and its extract() result."""
    L, R, fg = debug["L"], debug["R"], debug["fg"].astype(bool)
    ppm = res["px_per_mm"]
    mx = (L["cx"] + R["cx"]) / 2
    my = (L["cy"] + R["cy"]) / 2
    half_c = abs(L["cx"] - R["cx"]) / 2 / ppm  # mm from the middle to a lens centre
    outer = np.asarray(res["outer_contour"])
    x1 = half_c + outer[:, 0].max() + margin_mm
    z0, z1 = outer[:, 1].min() - margin_mm, outer[:, 1].max() + margin_mm
    box = [-x1, x1, z0, z1]
    # fill everything that isn't frame with the nearest frame pixel's colour
    src = img.copy()
    _, labels = cv2.distanceTransformWithLabels((~fg).astype(np.uint8), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
    ys, xs = np.nonzero(fg)
    lut = np.zeros((labels.max() + 1, 3), np.uint8)
    lut[labels[ys, xs]] = img[ys, xs]
    src[~fg] = lut[labels[~fg]]
    # flatten highlights: clip lightness on the frame to its 92nd percentile
    lab = cv2.cvtColor(src, cv2.COLOR_BGR2LAB)
    cap = np.percentile(lab[..., 0][fg], 92)
    lab[..., 0] = np.minimum(lab[..., 0], cap)
    src = cv2.cvtColor(lab, cv2.COLOR_LAB2BGR)
    # bring the photo near the texture's resolution first (remap has no area filter)
    if ppm > 1.5 * PX_PER_MM:
        f = 1.5 * PX_PER_MM / ppm
        src = cv2.resize(src, None, fx=f, fy=f, interpolation=cv2.INTER_AREA)
        mx, my, ppm = mx * f, my * f, ppm * f
    # resample the mm box: x right = image right, z up = image up
    W = int(min(MAX_W, round((box[1] - box[0]) * PX_PER_MM)))
    H = int(round(W * (box[3] - box[2]) / (box[1] - box[0])))
    xs_mm = np.linspace(box[0], box[1], W)
    zs_mm = np.linspace(box[3], box[2], H)  # top row = highest z
    mapx = np.tile((mx + xs_mm * ppm).astype(np.float32), (H, 1))
    mapy = np.tile((my - zs_mm * ppm).astype(np.float32)[:, None], (1, W))
    tex = cv2.remap(src, mapx, mapy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    # the photo shows how the frame looks; the texture is a material colour (colour.py calibration)
    import colour
    return colour.to_material(tex, "glossy"), [round(float(v), 2) for v in box]
