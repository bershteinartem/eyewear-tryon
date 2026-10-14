"""Unit checks of the rim type and double bridge detectors (generator/photo/topology.py) on synthetic fronts.

  generator/.venv/bin/python generator/tests/topology_test.py
"""
import math
import os
import sys

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "photo"))
import topology  # noqa: E402

CX, CY, RX, RY = 300, 260, 150, 110


def lens(rim_top=(40, 40, 40), rim_bottom=(40, 40, 40), w=10):
    img = np.full((520, 1100, 3), 255, np.uint8)
    cv2.ellipse(img, (CX, CY), (RX, RY), 0, 180, 360, rim_top, w)   # upper half (image y up = angles 180..360)
    cv2.ellipse(img, (CX, CY), (RX, RY), 0, 0, 180, rim_bottom, w)
    theta = np.linspace(0, 2 * math.pi, 180, endpoint=False)
    r = 1 / np.sqrt((np.cos(theta) / RX) ** 2 + (np.sin(theta) / RY) ** 2)
    return img, theta, r - w / 2, r + w / 2


def check(name, cond, detail=""):
    print(f"{'PASS' if cond else 'FAIL'} {name} {detail}")
    return cond


def main():
    ok = True
    img, th, ri, ro = lens()
    kind, s = topology.rim_type(img, CX, CY, th, ri, ro)
    ok &= check("dark rim all round: full", kind == "full", str(s))
    img, th, ri, ro = lens(rim_bottom=(205, 205, 205), w=10)
    kind, s = topology.rim_type(img, CX, CY, th, ri, ro)
    ok &= check("dark bar, faint grey line below: semi-rimless", kind == "semi", str(s))
    img, th, ri, ro = lens(rim_bottom=(120, 190, 225), w=10)
    kind, s = topology.rim_type(img, CX, CY, th, ri, ro)
    ok &= check("dark top, light gold bottom: two-tone full rim", kind == "full", str(s))
    img, th, ri, ro = lens(rim_top=(240, 240, 240), rim_bottom=(240, 240, 240), w=4)
    kind, s = topology.rim_type(img, CX, CY, th, ri, ro)
    ok &= check("lens edge only: rimless", kind == "none", str(s))

    # double bridge: two lenses, a bridge and a top bar between them
    fg = np.zeros((520, 1100), np.uint8)
    for cx in (300, 700):
        cv2.ellipse(fg, (cx, CY), (150, 110), 0, 0, 360, 1, 10)
    cv2.line(fg, (450, CY - 60), (550, CY - 60), 1, 12)
    L, R = {"cx": 300, "cy": CY}, {"cx": 700, "cy": CY}
    single, _ = topology.double_bridge(fg, L, R, px_per_mm=6.0, lens_h_mm=36)
    ok &= check("one bridge: no top bar", not single)
    cv2.line(fg, (450, CY - 105), (550, CY - 105), 1, 10)
    double, bar = topology.double_bridge(fg, L, R, px_per_mm=6.0, lens_h_mm=36)
    ok &= check("bridge + bar at the lens tops: double bridge", double and bar["y_mm"] > 15, str(bar))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
