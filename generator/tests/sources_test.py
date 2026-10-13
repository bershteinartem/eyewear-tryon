"""Unit checks of the front-view sources (generator/photo/sources.py): name parsing and size matching.

  generator/.venv/bin/python generator/tests/sources_test.py
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, os.path.join(HERE, "..", "photo"))
import sources  # noqa: E402


def check(name, cond, detail=""):
    print(f"{'PASS' if cond else 'FAIL'} {name} {detail}")
    return cond


def main():
    ok = True
    r = sources.split_name({"name": "Ray-Ban RB 7235 5207", "brand": "Ray-Ban"})
    ok &= check("split Ray-Ban", r == ("ray-ban", "rb 7235", "5207"), str(r))
    r = sources.split_name({"name": "Gotti DALTON BLKM", "brand": "Gotti"})
    ok &= check("split Gotti", r == ("gotti", "dalton", "blkm"), str(r))
    r = sources.split_name({"name": "Max&#038;Co MO 5052 092", "brand": "Max&Co"})
    ok &= check("split escaped brand", r == ("max&co", "mo 5052", "092"), str(r))
    ok &= check("same model, two colours", sources.model_key({"name": "Ray-Ban RB 7235 5207", "brand": "Ray-Ban"})
                == sources.model_key({"name": "Ray-Ban RB 7235 5204", "brand": "Ray-Ban"}))
    ok &= check("model tokens keep codes and words", sources.model_tokens("rb 7235") == ["7235"] and sources.model_tokens("dalton") == ["dalton"])
    size = {"lensWidth": 51, "bridge": 20}
    ok &= check("size in variant title", sources._size_in("Black Matte / 51-20-137", size))
    ok &= check("other size rejected", not sources._size_in("Black Matte / 49-20-137", size))
    ok &= check("size with box symbol", sources._size_in("51□20 140", size))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
