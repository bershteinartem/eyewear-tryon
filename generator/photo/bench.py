"""Quality bench: the pipeline's decisions against hand labels (generator/tests/bench-labels.json).

  generator/.venv/bin/python generator/photo/bench.py [--save]

Reports construction / rim type / double bridge accuracy, the colour family the widget will show vs the
labelled one, and the silhouette penalty of the labelled frames. --save writes
assets-src/sync/bench/result-<date>.json and prints the change against the previous saved run.
"""
import argparse
import glob
import json
import os
import sys
import time
from collections import Counter

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from colour import family  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
LABELS = os.path.join(ROOT, "generator", "tests", "bench-labels.json")
STATE = os.path.join(ROOT, "assets-src", "sync", "state.json")
OUT = os.path.join(ROOT, "assets-src", "sync", "bench")

# what the widget renders for a preset without a colour override (src/core/render/materials.ts FINISHES)
WIDGET = {
    "acetate_black": "#0a0a0b", "acetate_tortoise": "tortoise", "acetate_havana": "tortoise",
    "acetate_honey": "#c9792c", "acetate_crystal": "crystal", "acetate_tint": "#9fb2c4", "acetate_burgundy": "#4a0d14", "acetate_navy": "#232a3e",
    "metal_gold": "#ffe39e", "metal_silver": "#f5f4f1", "metal_gunmetal": "#4a4b4f", "metal_rose": "#f5d4c2",
    "metal_black": "#1c1c1f",
}
# label word -> family
FAMILY = {"silver": "grey", "tortoise": "brown"}
TRANSPARENT = ("acetate_crystal", "acetate_honey", "acetate_tint")


def shown_family(st):
    """The colour family the widget shows for this frame, judged on how its material colour renders
    (photo texture: taken as right)."""
    import colour
    fin = st.get("finish") or {}
    f = fin.get("front", "")
    if st.get("texture_box") and st.get("tier") == "exact":
        return "texture"
    w = WIDGET.get(f, "#222222")
    if w == "tortoise":
        return "brown"
    col = fin.get("color")
    metal = f.startswith("metal")
    if f in TRANSPARENT:
        # a tinted transparent acetate: the tint is the colour, a near-white one reads as crystal
        if not col or colour.chroma(col) < 6:
            return "crystal"
        return family(colour.rendered_colour(col, "tint" if f == "acetate_tint" else "clear"))
    return family(colour.rendered_colour(col or w, "metal" if metal else "glossy"), metal=metal)


def run():
    labels = json.load(open(LABELS))["frames"]
    state = json.load(open(STATE))
    rows = []
    for k, lab in labels.items():
        st = state.get(k)
        if not st or st.get("status") not in ("built", "base"):
            continue
        cons = st.get("construction")
        cons = "metal" if cons == "metal" else ("acetate" if cons in ("acetate", "browline") else cons)
        want_f = FAMILY.get(lab["colour"], lab["colour"])
        got_f = shown_family(st)
        rows.append({
            "id": k, "tier": st.get("tier") or "base", "material": lab.get("material"),
            "construction": (lab["construction"], cons),
            "rim": (lab["rim"], st.get("rim", "full")),
            "double_bridge": (lab["double_bridge"], bool(st.get("double_bridge"))),
            "colour": (want_f, got_f),
            "matte": (st.get("finish") or {}).get("front") == "acetate_navy" or bool((st.get("finish") or {}).get("matte")),
            "penalty": (st.get("silhouette") or {}).get("penalty"),
        })
    return rows


def acc(rows, key, pred=None):
    rs = [r for r in rows if pred is None or pred(r)]
    if not rs:
        return None
    return round(sum(1 for r in rs if r[key][0] == r[key][1] or (key == "colour" and r[key][1] == "texture")) / len(rs), 3), len(rs)


def summary(rows):
    pens = [r["penalty"] for r in rows if r["penalty"] is not None and r["tier"] == "reconstructed"]
    out = {
        "frames": len(rows),
        "construction": acc(rows, "construction"),
        "construction_kombi": acc(rows, "construction", lambda r: r["material"] == "Комби"),
        "rim": acc(rows, "rim"),
        "rim_semi_or_none": acc(rows, "rim", lambda r: r["rim"][0] != "full"),
        "double_bridge": acc(rows, "double_bridge"),
        "double_bridge_positive": acc(rows, "double_bridge", lambda r: r["double_bridge"][0]),
        "colour_family": acc(rows, "colour"),
        "colour_family_acetate": acc(rows, "colour", lambda r: r["construction"][0] == "acetate"),
        "matte_models": sum(r["matte"] for r in rows),
        "silhouette_penalty_reconstructed_median": round(float(np.median(pens)), 3) if pens else None,
    }
    conf = Counter(f"{r['colour'][0]}->{r['colour'][1]}" for r in rows if r["colour"][0] != r["colour"][1] and r["colour"][1] != "texture")
    out["colour_errors"] = dict(conf.most_common(12))
    return out


def ab_page(ids, title, before="before/thumbs", after="after/thumbs"):
    """assets-src/sync/bench/ab.html: shop photo | model before | model after (renders from
    scripts/render-thumbs.mjs, the try-on's own materials), one row per product."""
    import html as H
    state = json.load(open(STATE))
    rows = []
    for k in ids:
        st = state.get(k, {})
        photo = st.get("photo_path") or os.path.join(ROOT, "assets-src", "products", k, "photo_0.jpg")
        rel = os.path.relpath(photo, OUT)
        rows.append(f'<tr><td class="id">{k}<br><span>{H.escape(st.get("name", ""))}</span><br><span>{st.get("tier", "")} · '
                    f'{st.get("construction", "")}</span></td><td><img src="{rel}" loading="lazy"></td>'
                    f'<td><img src="{before}/{k}.png" loading="lazy"></td><td><img src="{after}/{k}.png" loading="lazy"></td></tr>')
    page = f"""<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>{H.escape(title)}</title>
<style>
:root {{ color-scheme: light; --ink: #1d1f24; --muted: #6b6f78; --line: #e4e6ea; }}
body {{ margin: 0; padding: 16px; font: 14px/1.4 system-ui, -apple-system, sans-serif; color: var(--ink); background: #fff; }}
h1 {{ font-size: 18px; margin: 0 0 12px; }}
table {{ border-collapse: collapse; width: 100%; }}
th {{ text-align: left; color: var(--muted); font-weight: 500; position: sticky; top: 0; background: #fff; padding: 6px; }}
td {{ border-top: 1px solid var(--line); padding: 6px; vertical-align: middle; }}
td img {{ max-width: 360px; max-height: 150px; display: block; background: #f3f4f6; }}
.id {{ font-variant-numeric: tabular-nums; width: 160px; }} .id span {{ color: var(--muted); font-size: 12px; }}
</style></head><body><h1>{H.escape(title)}</h1>
<table><tr><th>Товар</th><th>Фото магазина</th><th>Было</th><th>Стало</th></tr>{''.join(rows)}</table></body></html>"""
    path = os.path.join(OUT, "ab.html")
    open(path, "w").write(page)
    return path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--save", action="store_true")
    ap.add_argument("--ab-page", help="ids (or 'labels') for assets-src/sync/bench/ab.html: photo | before | after")
    ap.add_argument("--title", default="Было / стало")
    ap.add_argument("--errors", help="print the ids where this field is wrong (construction, rim, double_bridge, colour)")
    a = ap.parse_args()
    if a.ab_page:
        ids = list(json.load(open(LABELS))["frames"]) if a.ab_page == "labels" else a.ab_page.split(",")
        ids = [k for k in ids if os.path.exists(os.path.join(OUT, "after", "thumbs", f"{k}.png"))]
        print(f"{ab_page(ids, a.title)} ({len(ids)} rows)")
        return
    rows = run()
    s = summary(rows)
    print(json.dumps(s, ensure_ascii=False, indent=1))
    if a.errors:
        for r in rows:
            if r[a.errors][0] != r[a.errors][1] and not (a.errors == "colour" and r[a.errors][1] == "texture"):
                print(r["id"], r["tier"], r["material"], r[a.errors])
    if a.save:
        os.makedirs(OUT, exist_ok=True)
        prev = sorted(glob.glob(os.path.join(OUT, "result-*.json")))
        path = os.path.join(OUT, f"result-{time.strftime('%Y%m%d-%H%M')}.json")
        json.dump({"summary": s, "rows": rows}, open(path, "w"), ensure_ascii=False, indent=1)
        print(f"saved {os.path.relpath(path, ROOT)}")
        if prev:
            old = json.load(open(prev[-1]))["summary"]
            for k, v in s.items():
                if k != "colour_errors" and old.get(k) != v:
                    print(f"  {k}: {old.get(k)} -> {v}")


if __name__ == "__main__":
    sys.exit(main())
