"""Catalogue change trigger: a cheap check of the shop's Store API; on a change, the full update runs.

  generator/.venv/bin/python generator/photo/watch.py            # what launchd runs every 15 minutes
  generator/.venv/bin/python generator/photo/watch.py --dry-run  # only say whether it would update

The shop gives us no webhook (no admin access), so the trigger is the catalogue itself. Per frame
category: X-WP-Total (sold-out products disappear from the API, new ones appear) and the ids of the 20
newest products. A different fingerprint runs scripts/catalog-update.sh. Photo or size changes of an
existing product don't move the fingerprint, so a full update also runs once a day regardless.
When the shop installs the plugin, a WooCommerce webhook (product.updated) can call the same script.
"""
import argparse
import hashlib
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
import catalog  # noqa: E402

STATE = os.path.join(ROOT, "assets-src", "sync", "watch-state.json")
UPDATE = os.path.join(ROOT, "scripts", "catalog-update.sh")
FULL_EVERY_S = 24 * 3600


def fingerprint(base):
    parts = []
    for name, cid in sorted(catalog.category_ids(base).items()):
        data, headers = catalog.get_json(f"{base}/wp-json/wc/store/v1/products?category={cid}&per_page=20&orderby=date&order=desc",
                                         with_headers=True)
        parts.append([name, headers.get("X-WP-Total"), [p["id"] for p in data]])
    return hashlib.sha1(json.dumps(parts, ensure_ascii=False).encode()).hexdigest(), parts


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="https://euro-optica.ru")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    st = json.load(open(STATE)) if os.path.exists(STATE) else {}
    try:
        fp, parts = fingerprint(a.base)
    except Exception as e:  # noqa: BLE001  the shop being down is not a catalogue change
        print(time.strftime("%F %T"), "watch: shop unreachable:", e, flush=True)
        return 0
    changed = fp != st.get("fingerprint")
    stale = time.time() - st.get("last_full", 0) > FULL_EVERY_S
    totals = ", ".join(f"{n} {t}" for n, t, _ in parts)
    if not changed and not stale:
        print(time.strftime("%F %T"), f"watch: no change ({totals})", flush=True)
        return 0
    why = "catalogue changed" if changed else "daily full update"
    print(time.strftime("%F %T"), f"watch: {why} ({totals}) -> update", flush=True)
    if a.dry_run:
        return 0
    r = subprocess.run([UPDATE], cwd=ROOT)
    if r.returncode == 0:
        st.update(fingerprint=fp, last_full=time.time(), last_update=time.strftime("%F %T"), last_reason=why)
        os.makedirs(os.path.dirname(STATE), exist_ok=True)
        json.dump(st, open(STATE, "w"), ensure_ascii=False, indent=1)
    else:
        print(time.strftime("%F %T"), f"watch: update failed (exit {r.returncode}), will retry on the next check", flush=True)
    return r.returncode


if __name__ == "__main__":
    sys.exit(main())
