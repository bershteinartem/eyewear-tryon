"""3/4 photo turned into a front view by an image model (ChatGPT, by hand) against the plate fit, both
scored on the product's real front photo.

  generator/.venv/bin/python generator/tests/gen_eval.py

Generated fronts: assets-src/sync/bench/generated/<id>.png (measurement only, never published).
Pairs: assets-src/sync/bench/pairs-rows.json (plate_eval.py). Same metrics as plate_eval.
"""
import json
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "..", "photo"))
import auto  # noqa: E402
import catalog  # noqa: E402
import pairs_eval  # noqa: E402
import plate_eval  # noqa: E402
import threequarter  # noqa: E402

GEN = os.path.join(ROOT, "assets-src", "sync", "bench", "generated")


def errors(lens, outer, r):
    rl, ro = plate_eval.lens_centred(r["front_lens"], r["front_outer"])
    lens, outer = plate_eval.lens_centred(lens, outer)
    return pairs_eval.chamfer(lens, rl), pairs_eval.chamfer(outer, ro), abs(np.ptp(lens[:, 1]) - np.ptp(rl[:, 1]))


def main():
    rows = {r["id"]: r for r in json.load(open(plate_eval.CACHE)) if "error" not in r and "front_outer" in r}
    plates = threequarter.load_plates()
    out = []
    for f in sorted(os.listdir(GEN)):
        k = f.split(".")[0]
        if k not in rows:
            continue
        r = rows[k]
        d = os.path.join(catalog.CACHE, k)
        prod = json.load(open(os.path.join(d, "product.json")))
        A = float(np.ptp(np.asarray(r["front_lens"])[:, 0]))
        lib = [p for p in plates if p["id"] != k]
        plate = errors(*plate_eval.new_way(r, lib, A), r)
        try:
            g, _, _ = auto.markup(prod, d, front=os.path.join(GEN, f))
            gen = errors(np.asarray(g["lens_contour"]), np.asarray(g["outer_contour"]), r)
        except ValueError as e:
            print(k, "generated front not measurable:", str(e)[:80])
            gen = (np.nan,) * 3
        out.append((plate, gen))
        print(f"{k}: plate lens {plate[0]:.2f} outer {plate[1]:.2f} dB {plate[2]:.2f} | "
              f"generated lens {gen[0]:.2f} outer {gen[1]:.2f} dB {gen[2]:.2f}")
    if not out:
        return
    a = np.array(out)
    for j, name in enumerate(("plate fit", "generated")):
        m = a[:, j]
        ok = np.isfinite(m[:, 0])
        print(f"{name:10s} n={ok.sum()}/{len(m)} lens {np.median(m[ok, 0]):.2f} outer {np.median(m[ok, 1]):.2f} dB {np.median(m[ok, 2]):.2f}")
    both = np.isfinite(a[:, 1, 0])
    print("generated better on outer:", int((a[both, 1, 1] < a[both, 0, 1]).sum()), "of", int(both.sum()))


if __name__ == "__main__":
    main()
