"""Unit checks of the silhouette comparison (generator/photo/silhouette.py) on synthetic 3/4-like photos.

  EWT_USE_SAM=0 generator/.venv/bin/python generator/tests/silhouette_test.py
"""
import os
import sys

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, os.path.join(HERE, "..", "photo"))
import silhouette  # noqa: E402

SIZE = {"lensWidth": 52, "bridge": 18, "templeLength": 140}


def view(lens_h=105, top_rim=14, near_w=150, far_w=105):
    """A 3/4-like frame: near lens wider than the far one, a temple going right from the near lens."""
    img = np.full((520, 1100, 3), 255, np.uint8)
    cy = 260
    cv2.ellipse(img, (330, cy), (far_w, lens_h), 0, 0, 360, (30, 30, 30), 14)
    cv2.ellipse(img, (330 + far_w + 40 + near_w, cy), (near_w, lens_h), 0, 0, 360, (30, 30, 30), 14)
    cv2.line(img, (330 + far_w, cy - 60), (330 + far_w + 40, cy - 60), (30, 30, 30), 12)
    cv2.ellipse(img, (330 + far_w + 40 + near_w, cy), (near_w + top_rim, lens_h + top_rim), 0, 200, 340, (30, 30, 30), top_rim)
    cv2.line(img, (330 + far_w + 40 + 2 * near_w, cy - 30), (1080, cy - 50), (30, 30, 30), 10)
    return img


def profile(img):
    m = silhouette._measure(img, SIZE)
    return silhouette._profile(m) if m else None


def check(name, cond, detail=""):
    print(f"{'PASS' if cond else 'FAIL'} {name} {detail}")
    return cond


def main():
    os.environ.setdefault("EWT_USE_SAM", "0")
    ok = True
    base = profile(view())
    ok &= check("synthetic 3/4 is measurable", base is not None)
    same = silhouette.compare(base, profile(view()))
    ok &= check("identical views: no penalty", same and same["penalty"] < 0.05, str(same))
    taller = silhouette.compare(base, profile(view(lens_h=150)))
    ok &= check("taller lens is penalised", taller and taller["penalty"] > silhouette.PENALTY_MAX, str(taller))
    slab = silhouette.compare(base, profile(view(top_rim=60)))
    ok &= check("thick slab above the lens is penalised", slab and slab["rims"] > 0.2, str(slab))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
