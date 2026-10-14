"""Plate fitting for 3/4 reconstructions (threequarter.fit_plate) against the old averaged snap, on catalogue
products with both a 3/4 and a front photo (the front measurement is the reference).

  generator/.venv/bin/python generator/tests/plate_eval.py [--recollect]

The pairs are measured once (pairs_eval.collect, slow) and cached in assets-src/sync/bench/pairs-rows.json.
The library is every exact model's front (threequarter.load_plates) minus the pair being tested.
Reports lens contour, outer contour (the plate silhouette) and lens height errors in mm.
"""
import argparse
import json
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, os.path.join(HERE, "..", "photo"))
import pairs_eval  # noqa: E402
import threequarter  # noqa: E402

CACHE = os.path.join(ROOT, "assets-src", "sync", "bench", "pairs-rows.json")


def centred(c):
    c = np.asarray(c, float)
    return c - (c.min(0) + c.max(0)) / 2


def lens_centred(lens, outer):
    """Both contours shifted so the lens bounding box is centred (the plates' common frame)."""
    lens, outer = np.asarray(lens, float), np.asarray(outer, float)
    c = (lens.min(0) + lens.max(0)) / 2
    return lens - c, outer - c


def old_way(r, lib_lens, A):
    f = threequarter.squeeze_from(r["temple_cue"])
    lens = np.asarray(r["tq_lens_raw"]) * np.array([1, 1 / f])
    outer = np.asarray(r["tq_outer_raw"]) * np.array([1, 1 / f])
    lens = threequarter.shear_and_hull(lens, f)
    lens, _ = threequarter.snap(lens, lib_lens)
    outer_new = threequarter.outer_from_rims(lens, np.asarray(r["tq_lens_raw"]) * np.array([1, 1 / f]), outer)
    return lens, outer_new


def new_way(r, plates, A):
    f = threequarter.squeeze_from(r["temple_cue"])
    raw = np.asarray(r["tq_lens_raw"]) * np.array([1, 1 / f])
    outer = np.asarray(r["tq_outer_raw"]) * np.array([1, 1 / f])
    lens = threequarter.shear_and_hull(raw, f)
    fit = threequarter.fit_plate(lens, raw, outer, plates, A)
    return fit["lens"], fit["outer"]


def score(rows, fn):
    out = []
    for r in rows:
        lens, outer = fn(r)
        rl, ro = lens_centred(r["front_lens"], r["front_outer"])
        lens, outer = lens_centred(lens, outer)
        out.append((pairs_eval.chamfer(lens, rl), pairs_eval.chamfer(outer, ro), abs(np.ptp(lens[:, 1]) - np.ptp(rl[:, 1]))))
    a = np.array(out)
    return {"n": len(a), "lens_chamfer": round(float(np.median(a[:, 0])), 2), "outer_chamfer": round(float(np.median(a[:, 1])), 2),
            "outer_p80": round(float(np.percentile(a[:, 1], 80)), 2), "dB": round(float(np.median(a[:, 2])), 2),
            "dB_under_2mm": round(float((a[:, 2] < 2).mean()), 2)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--recollect", action="store_true")
    a = ap.parse_args()
    if a.recollect or not os.path.exists(CACHE):
        rows = pairs_eval.collect(json.load(open(os.path.join(ROOT, "assets-src", "sync", "pairs-ids.json"))))
        os.makedirs(os.path.dirname(CACHE), exist_ok=True)
        json.dump(rows, open(CACHE, "w"))
    rows = [r for r in json.load(open(CACHE)) if "error" not in r and 0.6 < r["squeeze"] < 3 and "front_outer" in r]
    plates = threequarter.load_plates()
    print(f"pairs: {len(rows)}, plates in the library: {len(plates)}")
    A = lambda r: float(np.ptp(np.asarray(r["front_lens"])[:, 0]))  # noqa: E731
    lib_of = lambda r: [p for p in plates if p["id"] != r["id"]]  # noqa: E731
    # the pipeline fits plates of the frame's own construction (threequarter.reconstruct kind=)
    same = lambda r: [p for p in lib_of(r) if p.get("construction") == r["construction"]] or lib_of(r)  # noqa: E731
    old = score(rows, lambda r: old_way(r, [p["lens"] for p in lib_of(r)], A(r)))
    new = score(rows, lambda r: new_way(r, lib_of(r), A(r)))
    own = score(rows, lambda r: new_way(r, same(r), A(r)))
    print("averaged snap + smooth rim:", old)
    print("best real plate           :", new)
    print("same construction plate   :", own)


if __name__ == "__main__":
    main()
