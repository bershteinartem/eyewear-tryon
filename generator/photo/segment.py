"""Frame segmentation with SAM 2 (facebook/sam2.1-hiera-small via transformers, PyTorch MPS on a Mac).

The colour threshold in extract.foreground_mask() fails on thin metal in highlights, crystal acetate,
tinted sunglass lenses and coloured backgrounds. SAM, prompted with a box around the rough frame and
negative points in the lenses, returns three candidate masks; the one with two enclosed lens openings
of similar size (the frame without its lenses) wins. extract.foreground_mask() uses it when
EWT_SEGMENTER=sam (auto.py sets that for photos the colour mask can't handle).
"""
import hashlib
import os

import cv2
import numpy as np

MODEL_ID = "facebook/sam2.1-hiera-small"
WORK_W = 1024  # SAM works at 1024 px anyway; masks are scaled back to the image size
_model = None
_cache = {}


def _load():
    global _model
    if _model is None:
        import torch
        from transformers import Sam2Model, Sam2Processor
        dev = "mps" if torch.backends.mps.is_available() else "cpu"
        _model = (Sam2Processor.from_pretrained(MODEL_ID), Sam2Model.from_pretrained(MODEL_ID).to(dev).eval(), dev)
    return _model


def _rough(img):
    """Rough frame box and lens centres from a low colour threshold (a starting point for the prompts)."""
    lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB).astype(np.float32)
    border = np.concatenate([lab[:6].reshape(-1, 3), lab[-6:].reshape(-1, 3)])
    bgc = np.median(border, 0)
    fg = (np.linalg.norm(lab - bgc, axis=2) > 10).astype(np.uint8)
    fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    n, labels, stats, _ = cv2.connectedComponentsWithStats(fg, 8)
    if n <= 1:
        raise ValueError("no frame found")
    keep = 1 + np.argsort(-stats[1:, cv2.CC_STAT_AREA])[:6]
    m = np.isin(labels, keep)
    ys, xs = np.nonzero(m)
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    cy = (y0 + y1) // 2
    W = x1 - x0
    return [int(x0), int(y0), int(x1), int(y1)], [[int(x0 + 0.27 * W), int(cy)], [int(x0 + 0.73 * W), int(cy)]]


def _ring_score(mask):
    """How much a mask looks like a frame without lenses: two enclosed openings of similar size."""
    m = mask.astype(np.uint8)
    inv = (m == 0).astype(np.uint8)
    h, w = m.shape
    ff = inv.copy()
    seed = np.zeros((h + 2, w + 2), np.uint8)
    for x, y in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)]:
        if ff[y, x]:
            cv2.floodFill(ff, seed, (x, y), 2)
    holes = (ff == 1).astype(np.uint8)
    n, _, stats, _ = cv2.connectedComponentsWithStats(holes, 8)
    areas = sorted((stats[i, cv2.CC_STAT_AREA] for i in range(1, n)), reverse=True)
    if len(areas) < 2 or areas[1] < 0.004 * m.size:
        return 0.0
    return float(areas[1] / areas[0])


def frame_mask(img):
    """uint8 mask (1 = frame) of a product photo, cached per image."""
    key = hashlib.sha1(img.tobytes()).hexdigest()
    if key in _cache:
        return _cache[key]
    import torch
    from PIL import Image
    proc, model, dev = _load()
    h, w = img.shape[:2]
    s = WORK_W / w
    small = cv2.resize(img, (WORK_W, int(round(h * s))), interpolation=cv2.INTER_AREA)
    box, neg = _rough(small)
    inp = proc(images=Image.fromarray(small[..., ::-1]), input_boxes=[[box]], input_points=[[neg]],
               input_labels=[[[0, 0]]], return_tensors="pt").to(dev)
    with torch.no_grad():
        out = model(**inp, multimask_output=True)
    masks = proc.post_process_masks(out.pred_masks.cpu(), inp["original_sizes"])[0][0].numpy()
    best = max(range(len(masks)), key=lambda i: _ring_score(masks[i]))
    m = cv2.resize(masks[best].astype(np.uint8), (w, h), interpolation=cv2.INTER_NEAREST)
    if len(_cache) > 64:
        _cache.clear()
    _cache[key] = m
    return m


def enabled():
    return os.environ.get("EWT_SEGMENTER") == "sam"
