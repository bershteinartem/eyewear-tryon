"""Unit checks of the automatic product markup (generator/photo/auto.py) on synthetic photos.

  generator/.venv/bin/python generator/tests/auto_test.py
"""
import os
import sys

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, os.path.join(HERE, "..", "photo"))
import auto  # noqa: E402


def glasses(w=1000, h=500, bg=255, squeeze_far=1.0, gradient=0):
    """Front view of a simple frame: two elliptical rims and a bridge. squeeze_far < 1 narrows the
    image-left lens like a 3/4 view; gradient darkens the background towards the bottom."""
    img = np.full((h, w, 3), bg, np.uint8)
    if gradient:
        ramp = np.linspace(0, gradient, h)[:, None, None]
        img = np.clip(img.astype(float) - ramp, 0, 255).astype(np.uint8)
    cy = h // 2
    cv2.ellipse(img, (int(w * 0.5 - 175 * squeeze_far), cy), (int(150 * squeeze_far), 105), 0, 0, 360, (30, 30, 30), 14)
    cv2.ellipse(img, (int(w * 0.5 + 175), cy), (150, 105), 0, 0, 360, (30, 30, 30), 14)
    cv2.line(img, (int(w * 0.5 - 30), cy - 60), (int(w * 0.5 + 30), cy - 60), (30, 30, 30), 12)
    return img


def check(name, cond, detail=""):
    print(f"{'PASS' if cond else 'FAIL'} {name} {detail}")
    return cond


def main():
    ok = True
    # grey gradient studio background becomes white, the frame stays dark
    g = glasses(bg=215, gradient=40)
    wt = auto.whiten(g)
    ok &= check("whiten: border white", wt[:8].mean() > 248 and wt[-8:].mean() > 248, f"{wt[:8].mean():.0f}/{wt[-8:].mean():.0f}")
    ok &= check("whiten: rim stays dark", wt[250, 500 + 175 + 150].mean() < 90, f"{wt[250, 825].mean():.0f}")

    front = auto.front_score(glasses())
    ok &= check("front view scores high", front > 0.85, f"{front}")
    grey = auto.front_score(glasses(bg=210, gradient=35))
    ok &= check("front view on grey gradient", grey > 0.85, f"{grey}")
    three_q = auto.front_score(glasses(squeeze_far=0.6))
    ok &= check("3/4-like view rejected", three_q < auto.FRONT_MIN, f"{three_q}")

    rim_thin = {"top": 1.2, "bottom": 1.1, "median": 1.1}
    rim_thick = {"top": 5.0, "bottom": 3.8, "median": 4.4}
    rim_brow = {"top": 4.5, "bottom": 1.4, "median": 2.2}
    ok &= check("construction metal", auto.construction_of("Металл", rim_thin) == "metal")
    ok &= check("construction acetate", auto.construction_of("Пластик", rim_thick) == "acetate")
    ok &= check("construction browline", auto.construction_of("Комби", rim_brow) == "browline")

    f = auto.finishes_of("metal", ["золото", "красный"], "#c4a060")
    ok &= check("metal gold from shop words", f["front"] == "metal_gold" and "color" not in f, str(f))
    f = auto.finishes_of("metal", ["золото", "красный"], "#7a2424")
    ok &= check("red metal rim keeps photo colour", f.get("color") == "#7a2424", str(f))
    f = auto.finishes_of("acetate", ["красный", "роговый"], "#241818")
    ok &= check("tortoise word beats alphabetical red", f["front"] == "acetate_tortoise", str(f))
    f = auto.finishes_of("acetate", ["Роговый"], "#333333")
    ok &= check("tortoise from shop words", f["front"] == "acetate_tortoise", str(f))
    f = auto.finishes_of("acetate", ["серый"], "#6a6b70")
    ok &= check("grey acetate keeps photo colour", f.get("color") == "#6a6b70", str(f))
    f = auto.finishes_of("browline", ["черный", "золото"], "#111111")
    ok &= check("browline black brow, gold metal", f["front"] == "acetate_black" and f["metal"] == "metal_gold", str(f))

    shape, conf, _ = auto.classify_shape(auto.shape_references()["round"] * 52)
    ok &= check("classify a base contour as itself", shape == "round" and conf > 0.3, f"{shape} {conf}")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
