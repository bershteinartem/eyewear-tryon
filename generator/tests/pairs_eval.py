"""Accuracy of 3/4-photo reconstruction (generator/photo/threequarter.py), measured on catalogue products
that have both a 3/4 and a front photo: the front measurement is the reference.

  generator/.venv/bin/python generator/tests/pairs_eval.py [--ids-file assets-src/sync/pairs-ids.json]

Replays threequarter.reconstruct() with a snapping library made of 2/3 of the pairs and reports the
errors on the other 1/3; writes assets-src/sync/eval-<time>.json. Also prints the squeeze statistics
behind the constants in threequarter.py.
"""
import argparse
import json
import os
import random
import sys
import time

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, os.path.join(HERE, "..", "photo"))
import auto  # noqa: E402
import threequarter  # noqa: E402
from extract import GROOVE_MM  # noqa: E402

CACHE = os.path.join(ROOT, "assets-src", "products")


def chamfer(a, b):
    d = np.linalg.norm(a[:, None, :] - b[None, :, :], axis=2)
    return float(0.5 * (d.min(1).mean() + d.min(0).mean()))


def centred(c):
    c = np.asarray(c, float)
    return c - (c.min(0) + c.max(0)) / 2


def measure_34(img, size, squeeze):
    style = "grey" if auto.background_level(img) < 245 else "white"
    work = auto.whiten(img) if style == "grey" else img
    last = None
    for thresh, close in auto.MASK_PARAMS:
        close_px = int(round(close / 600 * work.shape[1])) | 1 if close else 0
        with auto.mask_params(thresh, close_px):
            try:
                r = threequarter.measure(work, size, squeeze.get(style, 1.0) if isinstance(squeeze, dict) else squeeze)
                r["style"] = style
                return r
            except ValueError as e:
                last = e
    raise ValueError(f"3/4: {last}")


def collect(ids):
    rows = []
    for k in ids:
        d = os.path.join(CACHE, k)
        try:
            prod = json.load(open(os.path.join(d, "product.json")))
        except FileNotFoundError:
            continue
        if len(prod["images"]) != 2 or not prod.get("size") or not prod["size"].get("bridge"):
            continue
        paths = [os.path.join(d, f"photo_{i}.jpg") for i in range(2)]
        scores = [auto.front_view(cv2.imread(p))[0] for p in paths]
        fi = int(np.argmax(scores))
        if scores[fi] < auto.FRONT_MIN or scores[1 - fi] > 0.4:
            continue  # need one clear front and one clear 3/4
        try:
            front, _, _ = auto.markup(prod, d)
            if front["warnings"]:
                continue  # the reference itself is doubtful
            tq = measure_34(cv2.imread(paths[1 - fi]), prod["size"], 1.0)
        except Exception as e:  # noqa: BLE001
            rows.append({"id": k, "error": str(e)[:100]})
            continue
        A, g = front["A"], GROOVE_MM
        true_aspect = (front["B"] - 2 * g) / (A - 2 * g)
        rows.append({"id": k, "style": tq["style"], "construction": front["auto"]["construction"],
                     "squeeze": tq["apparent_aspect"] / true_aspect, "B_front": front["B"],
                     "front_lens": front["lens_contour"], "tq_lens_raw": tq["lens_contour"], "apparent": tq["apparent_aspect"],
                     "front_outer": front["outer_contour"], "tq_outer_raw": tq["outer_contour"],
                     "temple_cue": tq["temple_cue"]})
        print(f"{k} {tq['style']} squeeze {rows[-1]['squeeze']:.3f}", flush=True)
    return rows


def pipeline(r, library):
    """threequarter.reconstruct() replayed on a stored raw measurement (squeeze 1)."""
    f = threequarter.squeeze_from(r["temple_cue"])
    lens = np.asarray(r["tq_lens_raw"]) * np.array([1, 1 / f])
    lens = threequarter.shear_and_hull(lens, f)
    return threequarter.snap(lens, library)[0] if library else lens


def evaluate(rows, library):
    out = []
    for r in rows:
        lens = centred(pipeline(r, library))
        ref = centred(r["front_lens"])
        out.append({"id": r["id"], "dB": float(np.ptp(lens[:, 1]) - np.ptp(ref[:, 1])), "chamfer": chamfer(lens, ref)})
    dB = np.abs([o["dB"] for o in out])
    ch = np.array([o["chamfer"] for o in out])
    return {"n": len(out), "chamfer_median_mm": round(float(np.median(ch)), 2), "chamfer_p80_mm": round(float(np.percentile(ch, 80)), 2),
            "dB_median_mm": round(float(np.median(dB)), 2), "dB_p80_mm": round(float(np.percentile(dB, 80)), 2),
            "dB_under_2mm": round(float((dB < 2).mean()), 2), "rows": out}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ids-file", default=os.path.join(ROOT, "assets-src", "sync", "pairs-ids.json"))
    a = ap.parse_args()
    rows = collect(json.load(open(a.ids_file)))
    good = [r for r in rows if "error" not in r and 0.6 < r["squeeze"] < 3]
    print(f"pairs: {len(rows)} usable, {len(good)} measured, {sum('error' in r for r in rows)} 3/4 failures")
    random.Random(0).shuffle(good)
    cut = len(good) * 2 // 3
    fit, test = good[:cut], good[cut:]
    sq = [r["squeeze"] for r in fit]
    gain = float(np.median([r["squeeze"] / np.sqrt(1 + r["temple_cue"] ** 2) for r in fit]))
    print(f"fit set n={len(fit)}: squeeze median {np.median(sq):.3f} (IQR {np.percentile(sq, 25):.3f}..{np.percentile(sq, 75):.3f}), "
          f"temple gain {gain:.3f}  [threequarter.py: SQUEEZE_MEDIAN={threequarter.SQUEEZE_MEDIAN} TEMPLE_GAIN={threequarter.TEMPLE_GAIN}]")
    # the snapping library: real front contours of the fit pairs only (in production: every exact model)
    library = [threequarter._unit(np.asarray(r["front_lens"])) for r in fit]
    no_snap = evaluate(test, [])
    rep = evaluate(test, library)
    for name, e in (("reconstructed", no_snap), (f"+ snap to {len(library)} real fronts", rep)):
        print(f"held-out n={e['n']} {name}: chamfer median {e['chamfer_median_mm']} mm (p80 {e['chamfer_p80_mm']}), "
              f"|dB| median {e['dB_median_mm']} mm (p80 {e['dB_p80_mm']}), under 2 mm {e['dB_under_2mm']:.0%}")
    out = os.path.join(ROOT, "assets-src", "sync", f"eval-{time.strftime('%Y%m%d-%H%M')}.json")
    json.dump({"held_out": {k: v for k, v in rep.items() if k != "rows"}, "rows": rep["rows"],
               "pairs": [{k2: v for k2, v in r.items() if not k2.endswith("lens") and k2 != "tq_lens_raw"} for r in rows]},
              open(out, "w"), indent=1)
    print("report:", os.path.relpath(out, ROOT))


if __name__ == "__main__":
    main()
