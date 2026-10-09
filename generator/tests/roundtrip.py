"""Round-trip check of the photo extractor on frames with known geometry.

A generated frame is rendered straight from the front (transparent PNG from build.py --photo),
put on white with a logo stamped on the lens like real demo lenses, then run through extract().
The recovered lens contour must match the generator's contour (Chamfer < 0.3 mm) and the
recovered lens height must match B (±0.5 mm).

  generator/.venv/bin/python generator/tests/roundtrip.py <photo_dir> <shape> [<shape> ...]
"""
import json
import os
import sys

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, os.path.join(HERE, "..", "photo"))
from extract import extract  # noqa: E402


def reference_lens(spec_shape):
    specs = json.load(open(os.path.join(HERE, "..", "specs.json")))
    spec = specs[spec_shape]
    r = json.load(open(os.path.join(HERE, "..", spec["ref"])))
    lens = np.asarray(r["lens_contour"])
    mn, mx = lens.min(0), lens.max(0)
    B = spec.get("B", r["B"])
    lens = (lens - (mn + mx) / 2) * np.array([spec["A"] / (mx[0] - mn[0]), B / (mx[1] - mn[1])])
    return spec, B, lens


def chamfer(a, b):
    d = np.linalg.norm(a[:, None, :] - b[None, :, :], axis=2)
    return 0.5 * (d.min(1).mean() + d.min(0).mean())


def main():
    photo_dir, shapes = sys.argv[1], sys.argv[2:]
    ok = True
    for shape in shapes:
        rgba = cv2.imread(os.path.join(photo_dir, f"{shape}.png"), cv2.IMREAD_UNCHANGED)
        a = rgba[..., 3:4].astype(float) / 255
        img = (rgba[..., :3] * a + 255 * (1 - a)).astype(np.uint8)
        h, w = img.shape[:2]
        # demo-lens logo + a soft reflection, like catalogue photos
        cv2.putText(img, "Brand", (int(w * 0.62), int(h * 0.62)), cv2.FONT_HERSHEY_SCRIPT_SIMPLEX, 1.2, (120, 120, 120), 2)
        cv2.ellipse(img, (int(w * 0.3), int(h * 0.35)), (40, 12), -20, 0, 360, (225, 225, 225), -1)
        spec, B, ref = reference_lens(shape)
        res = extract(img, {"lensWidth": spec["A"], "bridge": spec["DBL"]}, spec["construction"])
        got = np.asarray(res["lens_contour"])
        got = got - (got.min(0) + got.max(0)) / 2
        c = chamfer(got, ref)
        dB = abs(res["B"] - B)
        passed = c < 0.3 and dB < 0.5
        ok &= passed
        print(f"{shape}: chamfer {c:.3f} mm, B {res['B']:.2f} vs {B:.2f}, DBL measured {res['DBL_measured']} vs {spec['DBL']}  {'PASS' if passed else 'FAIL'}")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
