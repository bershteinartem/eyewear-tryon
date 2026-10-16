"""Parametric eyewear generator. Run headless:

  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P generator/build.py -- \
      --shape round --out public/models [--render out/renders]

Blender world while building: X = wearer's left, Z = up, -Y = forward (the frame looks towards -Y).
glTF export with +Y up turns that into: X left, Y up, +Z forward, matching MediaPipe's canonical face.
All construction math is in millimetres; meshes are written in metres.
"""
import argparse
import json
import math
import os
import sys

import bmesh
import bpy
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from contour import (  # noqa: E402
    lens_contour, marching_squares, offset_contour, sd_round_box, signed_distance, simplify, smin,
)

MM = 0.001
ROOT = os.path.dirname(HERE)


# ---------------------------------------------------------------- scene / materials

def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def _bsdf(mat):
    mat.use_nodes = True
    return mat.node_tree.nodes.get("Principled BSDF")


def _set(bsdf, name, value):
    if name in bsdf.inputs:
        bsdf.inputs[name].default_value = value


_TEX_CACHE = {}


def tortoise_image(kind="tortoise", size=512):
    """Tileable tortoiseshell texture from anisotropic 1/f noise (periodic by construction)."""
    if kind in _TEX_CACHE:
        return _TEX_CACHE[kind]
    photo = os.path.join(ROOT, "public", "textures", f"{kind}.jpg")
    if os.path.exists(photo) and not os.environ.get("EWT_PROCEDURAL_TEXTURES"):
        # a real acetate texture (e.g. from an image model) wins over the procedural one
        img = bpy.data.images.load(photo)
        img.pack()
        _TEX_CACHE[kind] = img
        return img
    rng = np.random.default_rng(7 if kind == "tortoise" else 11)
    fx = np.fft.fftfreq(size)[None, :]
    fy = np.fft.fftfreq(size)[:, None]
    f = np.sqrt((fx * 0.6) ** 2 + (fy * 1.5) ** 2) + 1e-4
    highpass = 1 - np.exp(-((f / (5.0 / size)) ** 2))  # drop features larger than ~1/5 of the tile
    layers = []
    for beta in (1.7, 1.2):
        spec = np.fft.fft2(rng.standard_normal((size, size))) / f ** beta * highpass
        n = np.real(np.fft.ifft2(spec))
        layers.append((n - n.mean()) / n.std())
    n = 0.8 * layers[0] + 0.3 * layers[1]
    n = 1 / (1 + np.exp(-2.0 * (n - 0.5)))  # mostly dark with soft amber blotches
    dark = np.array([0.018, 0.008, 0.004])
    mid = np.array([0.16, 0.06, 0.018])
    light = np.array([0.42, 0.17, 0.035])
    t = n[..., None]
    col = np.where(t < 0.5, dark + (mid - dark) * (t / 0.5), mid + (light - mid) * ((t - 0.5) / 0.5))
    if kind == "havana":
        col = col * np.array([1.1, 0.95, 0.8])
    rgba = np.concatenate([np.clip(col, 0, 1), np.ones((size, size, 1))], axis=-1)
    img = bpy.data.images.new(f"{kind}_tex", size, size, alpha=False)
    # images are linear floats here; Blender stores sRGB images, so convert linear->sRGB
    srgb = np.where(rgba[..., :3] <= 0.0031308, rgba[..., :3] * 12.92, 1.055 * rgba[..., :3] ** (1 / 2.4) - 0.055)
    rgba[..., :3] = srgb
    img.pixels.foreach_set(rgba.astype(np.float32).ravel())
    img.file_format = "PNG"
    img.pack()
    _TEX_CACHE[kind] = img
    return img


PRESETS = {
    "acetate_black": dict(base=(0.006, 0.006, 0.007), rough=0.08, coat=1.0, coat_rough=0.02),
    "acetate_tortoise": dict(base=(1, 1, 1), tex="tortoise", rough=0.1, coat=1.0, coat_rough=0.02),
    "acetate_navy": dict(base=(0.035, 0.045, 0.085), rough=0.42, coat=0.15, coat_rough=0.4),
    "metal_black": dict(base=(0.04, 0.04, 0.045), metallic=1.0, rough=0.3),
    "acetate_honey": dict(base=(0.78, 0.40, 0.10), rough=0.06, coat=1.0, coat_rough=0.02, transmission=0.75),
    "metal_gold": dict(base=(1.0, 0.766, 0.336), metallic=1.0, rough=0.22),
    "metal_silver": dict(base=(0.93, 0.93, 0.94), metallic=1.0, rough=0.18),
    # the rest of the widget's finishes (src/core/render/materials.ts); the widget re-materials the
    # frame at runtime, these only make the GLB look right on its own
    "acetate_havana": dict(base=(1, 1, 1), tex="havana", rough=0.1, coat=1.0, coat_rough=0.02),
    "acetate_crystal": dict(base=(0.89, 0.87, 0.83), rough=0.04, coat=1.0, coat_rough=0.02, transmission=0.92),
    "acetate_tint": dict(base=(0.62, 0.70, 0.77), rough=0.05, coat=1.0, coat_rough=0.02, transmission=0.6),
    "acetate_burgundy": dict(base=(0.066, 0.008, 0.012), rough=0.1, coat=1.0, coat_rough=0.02, transmission=0.25),
    "metal_gunmetal": dict(base=(0.07, 0.07, 0.08), metallic=1.0, rough=0.24),
    "metal_rose": dict(base=(0.91, 0.66, 0.54), metallic=1.0, rough=0.22),
    "lens": dict(base=(1, 1, 1), rough=0.0, transmission=1.0, ior=1.6),
    "pad": dict(base=(0.95, 0.95, 0.92), rough=0.3, transmission=0.85, ior=1.42),
    # semi-rimless / rimless: the polished lens edge and the nylon line that holds the lens
    "lens_edge": dict(base=(0.97, 0.97, 0.97), rough=0.25, transmission=0.6, ior=1.6),
    "nylon": dict(base=(0.55, 0.55, 0.57), rough=0.35, transmission=0.4, ior=1.5),
    "skin": dict(base=(0.72, 0.5, 0.4), rough=0.5),
}


def material(slot, preset):
    name = f"{slot}"
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    p = PRESETS[preset]
    mat = bpy.data.materials.new(name)
    b = _bsdf(mat)
    _set(b, "Base Color", (*p["base"], 1))
    _set(b, "Metallic", p.get("metallic", 0.0))
    _set(b, "Roughness", p.get("rough", 0.3))
    _set(b, "Coat Weight", p.get("coat", 0.0))
    _set(b, "Coat Roughness", p.get("coat_rough", 0.03))
    _set(b, "Transmission Weight", p.get("transmission", 0.0))
    _set(b, "IOR", p.get("ior", 1.5))
    if p.get("tex"):
        tex = mat.node_tree.nodes.new("ShaderNodeTexImage")
        tex.image = tortoise_image(p["tex"])
        mat.node_tree.links.new(tex.outputs["Color"], b.inputs["Base Color"])
    mat["preset"] = preset
    return mat


# ---------------------------------------------------------------- mesh helpers

def make_mesh(name, verts_mm, faces, mat=None, uv="front", parent=None, origin_mm=(0, 0, 0)):
    verts = (np.asarray(verts_mm, dtype=float) - np.asarray(origin_mm)) * MM
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts.tolist(), [], [tuple(f) for f in faces])
    mesh.validate()
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-7)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    finish_mesh(mesh, uv, origin_mm)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = np.asarray(origin_mm) * MM
    if mat:
        obj.data.materials.append(mat)
    if parent:
        reparent(obj, parent)
    return obj


def finish_mesh(mesh, uv, origin_mm=(0, 0, 0)):
    n = len(mesh.polygons)
    mesh.polygons.foreach_set("use_smooth", [True] * n)
    try:
        mesh.set_sharp_from_angle(angle=math.radians(50))
    except Exception:
        pass
    co = np.empty(len(mesh.vertices) * 3)
    mesh.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3) / MM + np.asarray(origin_mm)
    li = np.empty(len(mesh.loops), dtype=np.int64)
    mesh.loops.foreach_get("vertex_index", li)
    p = co[li]
    if uv == "side":
        uvs = np.stack([p[:, 1] / 50.0, p[:, 2] / 50.0], axis=1)
    else:
        uvs = np.stack([p[:, 0] / 50.0, p[:, 2] / 50.0], axis=1)
    layer = mesh.uv_layers.new(name="UVMap")
    layer.data.foreach_set("uv", uvs.ravel())


def reparent(obj, parent):
    bpy.context.view_layer.update()
    world = obj.matrix_world.copy()
    obj.parent = parent
    bpy.context.view_layer.update()
    obj.matrix_world = world


def empty(name, loc_mm=(0, 0, 0), parent=None):
    e = bpy.data.objects.new(name, None)
    e.empty_display_size = 0.01
    bpy.context.scene.collection.objects.link(e)
    e.location = np.asarray(loc_mm) * MM
    if parent:
        reparent(e, parent)
    return e


def mirror_x(verts):
    v = np.array(verts, dtype=float)
    v[:, 0] *= -1
    return v


def superellipse_ring(m, n):
    phi = np.linspace(0, 2 * math.pi, m, endpoint=False)
    c, s = np.cos(phi), np.sin(phi)
    return np.sign(c) * np.abs(c) ** (2 / n), np.sign(s) * np.abs(s) ** (2 / n)


def sweep(path, heights, thicks, closed=False, up=(0, 0, 1), m=16, n=2.6, caps=True):
    """Sweep a superellipse profile along a 3D polyline.
    heights: size along the 'up'-aligned axis, thicks: size along the side axis."""
    path = np.asarray(path, dtype=float)
    N = len(path)
    heights = np.broadcast_to(np.asarray(heights, dtype=float), (N,))
    thicks = np.broadcast_to(np.asarray(thicks, dtype=float), (N,))
    if closed:
        tan = np.roll(path, -1, axis=0) - np.roll(path, 1, axis=0)
    else:
        tan = np.gradient(path, axis=0)
    tan /= np.linalg.norm(tan, axis=1, keepdims=True)
    up = np.asarray(up, dtype=float)
    pu, ps = superellipse_ring(m, n)
    verts = []
    prev_nrm = None
    for i in range(N):
        t = tan[i]
        nrm = up - np.dot(up, t) * t
        if np.linalg.norm(nrm) < 1e-6:
            nrm = prev_nrm
        nrm = nrm / np.linalg.norm(nrm)
        prev_nrm = nrm
        side = np.cross(t, nrm)
        for k in range(m):
            verts.append(path[i] + nrm * pu[k] * heights[i] / 2 + side * ps[k] * thicks[i] / 2)
    faces = []
    rings = N if closed else N - 1
    for i in range(rings):
        a, b = i * m, ((i + 1) % N) * m
        for k in range(m):
            k2 = (k + 1) % m
            faces.append((a + k, a + k2, b + k2, b + k))
    if not closed and caps:
        # domed caps: a centre vertex pushed out along the tangent
        for end, sgn in ((0, -1), (N - 1, 1)):
            c = len(verts)
            dome = min(heights[end], thicks[end]) * 0.35
            verts.append(path[end] + tan[end] * sgn * dome)
            base = end * m
            for k in range(m):
                faces.append((base + k, base + (k + 1) % m, c))
    return np.array(verts), faces


def ellipsoid(center, axes, radii, m=14, rings=8):
    """axes: 3x3 rows = unit axes; radii along each."""
    verts, faces = [], []
    for j in range(1, rings):
        th = math.pi * j / rings
        for k in range(m):
            ph = 2 * math.pi * k / m
            p = np.array([math.sin(th) * math.cos(ph), math.sin(th) * math.sin(ph), math.cos(th)])
            verts.append(center + (axes.T @ (p * radii)))
    top = len(verts)
    verts.append(center + axes[2] * radii[2])
    bot = len(verts)
    verts.append(center - axes[2] * radii[2])
    for j in range(rings - 2):
        for k in range(m):
            k2 = (k + 1) % m
            a, b = j * m, (j + 1) * m
            faces.append((a + k, a + k2, b + k2, b + k))
    for k in range(m):
        faces.append((top, (k + 1) % m, k))
        faces.append((bot, (rings - 2) * m + k, (rings - 2) * m + (k + 1) % m))
    return np.array(verts), faces


def round_box(center, half, r, seg=3):
    """Rounded box mesh via a cube + bevel in bmesh."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co.x *= half[0] * 2
        v.co.y *= half[1] * 2
        v.co.z *= half[2] * 2
    bmesh.ops.bevel(bm, geom=list(bm.edges) + list(bm.verts), offset=r, segments=seg, affect="EDGES", profile=0.5)
    verts = np.array([v.co[:] for v in bm.verts]) + np.asarray(center)
    idx = {v: i for i, v in enumerate(bm.verts)}
    faces = [tuple(idx[v] for v in f.verts) for f in bm.faces]
    bm.free()
    return verts, faces


def merge(*parts):
    verts, faces, off = [], [], 0
    for v, f in parts:
        verts.append(np.asarray(v))
        faces += [tuple(i + off for i in face) for face in f]
        off += len(v)
    return np.vstack(verts), faces


# ---------------------------------------------------------------- frame pieces

class Frame:
    def __init__(self, spec):
        self.s = spec
        self.A, self.B, self.DBL = spec["A"], spec["B"], spec["DBL"]
        self.cx = self.DBL / 2 + self.A / 2
        self.lens = lens_contour(spec)  # wearer-left lens, local coords, x>0 temporal
        wrap = math.radians(spec.get("wrap_deg", 5))
        self.Rw = self.cx / math.tan(wrap) if wrap > 0 else 1e9
        self.depth = spec.get("depth", 2.2)

    # front-plane (x, up) -> world (x, y, z) with face-form wrap applied
    def wrap(self, pts):
        p = np.array(pts, dtype=float)
        p[:, 1] += p[:, 0] ** 2 / (2 * self.Rw)
        return p

    def lens_world(self, side=1):
        c = self.lens.copy()
        return np.stack([side * (c[:, 0] + self.cx), np.zeros(len(c)), c[:, 1]], axis=1)

    def contour_point(self, which, y):
        """Point on the left lens contour: nasal or temporal side at height y (front plane coords)."""
        c = self.lens
        mask = c[:, 0] < 0 if which == "nasal" else c[:, 0] > 0
        cand = c[mask]
        p = cand[np.argmin(np.abs(cand[:, 1] - y))]
        return np.array([p[0] + self.cx, p[1]])

    # ---- acetate front from a 2D signed distance field
    def front_sdf(self, step=0.2):
        s = self.s
        A, B, cx = self.A, self.B, self.cx
        lift = s.get("contour", {}).get("temporal_lift", 0)
        x0, x1 = -(cx + A / 2 + 16), cx + A / 2 + 16
        y0, y1 = -B / 2 - 12, B / 2 + 14 + lift
        if s.get("outer"):
            o = np.asarray(s["outer"])
            x1 = max(x1, cx + o[:, 0].max() + 6)
            x0 = -x1
            y0 = min(y0, o[:, 1].min() - 6)
            y1 = max(y1, o[:, 1].max() + 6)
        xs = np.arange(x0, x1, step)
        ys = np.arange(y0, y1, step)
        X, Y = np.meshgrid(xs, ys)
        P = np.stack([X.ravel(), Y.ravel()], axis=1)
        polyL = self.lens + np.array([cx, 0])
        polyR = (self.lens * np.array([-1, 1]))[::-1] + np.array([-cx, 0])
        dL = signed_distance(P, polyL).reshape(X.shape)
        dR = signed_distance(P, polyR).reshape(X.shape)
        rim = s["rim"]
        t = np.clip((Y + B / 2) / B, 0, 1)
        t = t * t * (3 - 2 * t)
        rimW = rim["bottom"] + (rim["top"] - rim["bottom"]) * t
        inset = 0.6
        hinge_y = s["hinge_y"]
        side_w = rim["bottom"] + (rim["top"] - rim["bottom"]) * np.clip((hinge_y + B / 2) / B, 0, 1)

        outer = np.asarray(s["outer"]) if s.get("outer") else None
        if outer is not None:
            # real silhouette measured from a product photo (lens-local coords, x>0 temporal)
            oL = outer + np.array([cx, 0])
            oR = (outer * np.array([-1, 1]))[::-1] + np.array([-cx, 0])
            sL = signed_distance(P, oL).reshape(X.shape)
            sR = signed_distance(P, oR).reshape(X.shape)
        if s["construction"] == "browline":
            ycut = s.get("brow_cut", 0.15) * B
            # brow bars only above ycut, thicker at the top
            def brow(d):
                return np.maximum(d - rimW, (ycut - Y) * 0.8)
            if outer is not None:
                U = np.minimum(np.maximum(sL, (ycut - Y) * 0.8), np.maximum(sR, (ycut - Y) * 0.8))
            else:
                U = np.minimum(brow(dL), brow(dR))
        elif outer is not None:
            # the two halves meet at the bridge; smooth-min closes the small gap left when the
            # listed bridge is wider than the one measured on the photo
            U = smin(sL, sR, 1.5)
            # bridge as photographed: fills the seam where the two halves meet at the midline
            b = s["bridge"]
            top = b["cy"] + b["h"] / 2
            bridge = sd_round_box(X, Y, 0, b["cy"], self.DBL / 2 + 2.5, b["h"] / 2, min(2.5, b["h"] / 2))
            U = smin(U, np.maximum(bridge, Y - top + 0.2), 1.2)
        else:
            U = np.minimum(dL, dR) - rimW
            b = s["bridge"]
            bridge = sd_round_box(X, Y, 0, b["cy"], self.DBL / 2 + 3, b["h"] / 2, min(3.0, b["h"] / 2))
            U = smin(U, bridge, 2.8)
        if outer is not None:
            # end pieces are part of the photographed silhouette: hinge at its temporal extreme
            i = int(np.argmax(outer[:, 0] + 0.15 * outer[:, 1]))
            self.outer_x = cx + outer[i, 0]
            self.s["hinge_y"] = float(np.clip(outer[i, 1], 0.05 * B, 0.4 * B))
        else:
            tx = self.temporal_x(hinge_y)
            lug_c = tx + side_w - 1.2
            for sx in (1, -1):
                lug = sd_round_box(X, Y, sx * lug_c, hinge_y, 2.6, 4.2, 2.0)
                U = smin(U, lug, 2.2)
            self.outer_x = lug_c + 2.6
        hole = np.minimum(dL, dR) + inset
        F = np.maximum(U, -hole)
        return F, x0, y0, step

    def temporal_x(self, y):
        return self.contour_point("temporal", y)[0]

    def acetate_front(self, mat):
        s = self.s
        bevel = s.get("bevel", 1.0)
        F, x0, y0, step = self.front_sdf()
        traced = marching_squares(F, x0, y0, step, level=-bevel)
        # keep only outer outlines from the trace; lens holes are rebuilt analytically from the
        # lens contour, which is exact and immune to tracing glitches at saddle cells
        outer = []
        for loop in traced:
            c = loop.mean(axis=0)
            is_hole = any(abs(c[0] - sx * self.cx) < self.A / 4 and abs(c[1]) < self.B / 4 for sx in (1, -1))
            span = loop.max(axis=0) - loop.min(axis=0)
            if is_hole and span[0] < self.A + 2:
                continue
            outer.append(simplify(loop, 0.01))
        loops = outer
        if s["construction"] != "browline":  # brow bars do not enclose the lens, the trace already cut them
            # curve bevel grows the material by `bevel` into the hole, so pre-widen the hole by it
            hole = offset_contour(self.lens, -0.6 + bevel)
            loops = outer + [hole + np.array([self.cx, 0]), (hole * np.array([-1, 1]))[::-1] + np.array([-self.cx, 0])]
        cu = bpy.data.curves.new("front_curve", "CURVE")
        cu.dimensions = "2D"
        cu.fill_mode = "BOTH"
        cu.extrude = max(self.depth / 2 - bevel, 0.05) * MM
        cu.bevel_depth = bevel * MM
        cu.bevel_resolution = 3
        for loop in loops:
            sp = cu.splines.new("POLY")
            sp.points.add(len(loop) - 1)
            for i, (x, y) in enumerate(loop):
                sp.points[i].co = (x * MM, y * MM, 0, 1)
            sp.use_cyclic_u = True
        cobj = bpy.data.objects.new("front_curve", cu)
        bpy.context.scene.collection.objects.link(cobj)
        dg = bpy.context.evaluated_depsgraph_get()
        mesh = bpy.data.meshes.new_from_object(cobj.evaluated_get(dg))
        bpy.data.objects.remove(cobj)
        co = np.empty(len(mesh.vertices) * 3)
        mesh.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3) / MM
        world = np.stack([co[:, 0], -co[:, 2], co[:, 1]], axis=1)
        world = self.wrap(world)
        faces = [tuple(p.vertices) for p in mesh.polygons]
        bpy.data.meshes.remove(mesh)
        return make_mesh("frame_front", world, faces, mat, uv="front")

    # ---- metal rims, bridges, end pieces
    def arc(self, c, upper=True):
        """The part of a closed lens-local contour above (or below) the semi-rimless cut, as an open
        polyline running across the top (bottom) from one side to the other."""
        y_cut = self.s.get("semi_cut", 0.0) * self.B
        keep = c[:, 1] >= y_cut if upper else c[:, 1] <= y_cut
        if keep.all() or not keep.any():
            return c
        start = int(np.nonzero(keep & ~np.roll(keep, 1))[0][0])  # first point of the run
        c2, k2 = np.roll(c, -start, axis=0), np.roll(keep, -start)
        return c2[: int(np.argmin(k2)) if not k2.all() else len(c2)]

    def rim_kind(self):
        return self.s.get("rim_type", "full")

    def metal_rims(self):
        """Wire rims round the lenses; semi-rimless: only the bar over the top; rimless: none."""
        w = self.s["wire"]
        kind = self.rim_kind()
        parts = []
        if kind == "none":
            return np.zeros((0, 3)), []
        for side in (1, -1):
            c = offset_contour(self.lens, w["w"] * 0.2)
            if kind == "semi":
                c = self.arc(c, upper=True)
            path = np.stack([side * (c[:, 0] + self.cx), np.zeros(len(c)), c[:, 1]], axis=1)
            if side < 0:
                path = path[::-1]
            if kind == "semi":
                # a semi-rimless bar is deeper than a wire rim: it carries the groove for the nylon line
                parts.append(sweep(self.wrap(path), w["d"] * 1.25, w["w"] * 1.3, closed=False, up=(0, 1, 0), m=12, n=2.4))
            else:
                parts.append(sweep(self.wrap(path), w["d"], w["w"], closed=True, up=(0, 1, 0), m=12, n=2.4))
        return merge(*parts)

    def nylon(self):
        """Semi-rimless: the nylon line round the bottom of the lens edge, from bar end to bar end."""
        parts = []
        for side in (1, -1):
            c = self.arc(offset_contour(self.lens, 0.15), upper=False)
            path = np.stack([side * (c[:, 0] + self.cx), np.zeros(len(c)), c[:, 1]], axis=1)
            parts.append(sweep(self.wrap(path), 0.5, 0.45, closed=False, up=(0, 1, 0), m=6, n=2.0))
        return merge(*parts)

    def arch_bridge(self, y, rise, dia=1.7, forward=-0.6):
        pL = self.contour_point("nasal", y)
        pR = pL * np.array([-1, 1])
        ts = np.linspace(0, 1, 40)
        ctrl = np.array([0.0, y + rise * 2])
        pts2 = ((1 - ts) ** 2)[:, None] * pR + (2 * (1 - ts) * ts)[:, None] * ctrl + (ts ** 2)[:, None] * pL
        path = np.stack([pts2[:, 0], forward * np.sin(np.pi * ts), pts2[:, 1]], axis=1)
        return sweep(self.wrap(path), dia, dia, up=(0, 1, 0), m=10, n=2.0)

    def top_bar(self, y, dia=1.6):
        pL = self.contour_point("nasal", y)
        pR = pL * np.array([-1, 1])
        ts = np.linspace(0, 1, 30)
        path2 = pR + (pL - pR) * ts[:, None]
        path2[:, 1] -= 0.8 * np.sin(np.pi * ts)
        path = np.stack([path2[:, 0], np.full(len(ts), -0.3), path2[:, 1]], axis=1)
        return sweep(self.wrap(path), dia, dia, up=(0, 1, 0), m=10, n=2.0)

    def metal_end_pieces(self):
        """Wire from the rim's temporal side to a hinge block. Returns geometry (left+right) and left hinge."""
        hy = self.s["hinge_y"]
        p0 = self.contour_point("temporal", hy)
        P0 = np.array([p0[0] + self.s["wire"]["w"] * 0.4, 0, p0[1]])
        path = np.array([P0, P0 + [1.6, 0.4, 0], P0 + [2.6, 1.6, 0], P0 + [3.0, 3.2, 0]])
        path = self.wrap(path)
        wire = sweep(path, 1.9, 1.5, up=(0, 0, 1), m=10, n=2.2)
        block_c = self.wrap(np.array([P0 + [3.0, 4.6, 0]]))[0]
        block = round_box(block_c, (1.3, 1.8, 1.9), 0.5)
        hinge = block_c + np.array([0, 1.8, 0])
        left = merge(wire, block)
        right = (mirror_x(left[0]), left[1])
        return merge(left, right), hinge

    def acetate_hinge(self):
        """Hinge pivot behind the acetate lug + a small visible metal barrel."""
        hy = self.s["hinge_y"]
        x = self.outer_x - 2.2
        lugback = self.wrap(np.array([[x, self.depth / 2, hy]]))[0]
        hinge = lugback + np.array([0, 5.5, 0])
        # acetate lug extension (back towards the temple)
        ext = round_box(lugback + [0, 2.6, 0], (2.0, 2.9, 3.6), 1.2)
        barrel = sweep(np.array([hinge + [0, -0.3, -2.4], hinge + [0, -0.3, 2.4]]), 1.9, 1.9, up=(1, 0, 0), m=12, n=2.0)
        return ext, barrel, hinge

    # ---- lenses
    def lens_mesh(self, side=1, thickness=1.8, rings=10, split_edge=False):
        R = 530.0 / self.s.get("lens_base", 4)
        c = offset_contour(self.lens, 0.5)
        r_edge = np.linalg.norm(c, axis=1)
        sag = lambda r: R - np.sqrt(np.maximum(R * R - r * r, 0))  # noqa: E731
        S0 = sag(r_edge).mean()
        m = len(c)
        verts, faces = [], []
        for surf, ty in (("front", -thickness / 2), ("back", thickness / 2)):
            base = len(verts)
            verts.append(np.array([0, ty - S0, 0]))
            for j in range(1, rings + 1):
                f = j / rings
                for k in range(m):
                    p = c[k] * f
                    r = np.linalg.norm(p)
                    verts.append(np.array([p[0], ty - (S0 - sag(r)), p[1]]))
            for k in range(m):
                k2 = (k + 1) % m
                faces.append((base, base + 1 + k, base + 1 + k2))
            for j in range(rings - 1):
                a = base + 1 + j * m
                b = base + 1 + (j + 1) * m
                for k in range(m):
                    k2 = (k + 1) % m
                    faces.append((a + k, b + k, b + k2, a + k2))
        half = len(verts) // 2
        ea = 1 + (rings - 1) * m
        eb = half + 1 + (rings - 1) * m
        edge = []
        for k in range(m):
            k2 = (k + 1) % m
            edge.append((ea + k, ea + k2, eb + k2, eb + k))
        v = np.array(verts)
        v[:, 0] += self.cx
        v = self.wrap(v)
        if side < 0:
            v = mirror_x(v)
        if split_edge:  # semi-rimless / rimless: the polished edge shows, it gets its own material
            return v, faces, edge
        return v, faces + edge

    # ---- nose pads
    def pads(self):
        s = self.s
        out = []
        contacts = []
        if s["construction"] == "acetate":
            y = -self.B * 0.12
            x = self.DBL / 2 + 1.2
            c = self.wrap(np.array([[x, self.depth / 2 + 0.9, y]]))[0]
            nrm = np.array([-math.cos(math.radians(30)), math.sin(math.radians(30)), 0])
            up = np.array([-math.sin(math.radians(18)), 0, math.cos(math.radians(18))])
            ax3 = np.cross(nrm, up)
            axes = np.array([nrm, ax3, up])
            v, f = ellipsoid(c, axes, np.array([1.5, 2.8, 6.0]))
            out.append((v, f))
            contacts.append(c + nrm * 1.5)
            return merge(*out), None, contacts
        # metal: pad arms + silicone pads
        py = s["pads"]["y"]
        q = self.contour_point("nasal", py)
        Q0 = np.array([q[0], 0.4, q[1]])
        # pad contact ~9-10 mm off the midline whatever the bridge size; arms bend to reach it
        pad_cx = max(self.DBL / 2 - 0.5, 9.0) + 1.1
        pad_c = np.array([pad_cx, Q0[1] + 9.5, Q0[2] - 1.0])
        mid = (Q0 + pad_c) / 2
        arm = np.array([Q0, Q0 + [0.2, 2.0, -0.2], mid + [0.8, 0.0, -0.6], pad_c + [1.0, -0.8, 0]])
        arms = sweep(self.wrap(arm), 0.9, 0.9, up=(0, 0, 1), m=8, n=2.0)
        c = self.wrap(np.array([pad_c]))[0]
        nrm = np.array([-math.cos(math.radians(25)), math.sin(math.radians(25)), 0])
        up = np.array([-math.sin(math.radians(20)), 0, math.cos(math.radians(20))])
        ax3 = np.cross(nrm, up)
        pad = ellipsoid(c, np.array([nrm, ax3, up]), np.array([1.2, 3.4, 6.2]))
        contacts.append(c + nrm * 1.2)
        armsLR = merge(arms, (mirror_x(arms[0]), arms[1]))
        padLR = merge(pad, (mirror_x(pad[0]), pad[1]))
        return padLR, armsLR, contacts

    # ---- temples (built in hinge-local coordinates: origin at the hinge pivot)
    def temple(self, kind):
        s = self.s
        L = s["temple"]
        Lb = s["length_to_bend"]
        panto = math.radians(s.get("panto_deg", 8))
        d0 = np.array([0, math.cos(panto), -math.sin(panto)])
        pts, dist = [np.zeros(3)], [0.0]
        step = 1.0
        p, d, run = np.zeros(3), d0.copy(), 0.0
        # straight temple: the earpiece is bent at runtime exactly at the wearer's ear root
        # (TryOnEngine bends vertices past fit.bendL/bendR), like an optician adjusting the frame
        while run < L:
            p = p + d * step
            run += step
            pts.append(p.copy())
            dist.append(run)
        pts = np.array(pts)
        t = np.array(dist) / L
        if kind == "acetate":
            # temple cross-sections of real acetate frames (height x thickness, mm)
            prof = s.get("temple_profile", "acetate_thick")
            if prof == "acetate_slim":
                h = np.interp(t, [0, 0.06, 0.3, 0.7, 1.0], [4.8, 4.3, 3.2, 3.0, 2.9])
                w = np.interp(t, [0, 0.06, 0.3, 1.0], [2.8, 2.6, 2.2, 2.1])
            else:
                h = np.interp(t, [0, 0.06, 0.3, 0.7, 1.0], [6.0, 5.4, 3.8, 3.4, 3.2])
                w = np.interp(t, [0, 0.06, 0.3, 1.0], [3.6, 3.4, 2.8, 2.6])
            v, f = sweep(pts, h, w, up=(0, 0, 1), m=16, n=3.0)
            return (v, f), None
        # metal wire temple + acetate sleeve tip
        cut = Lb - 14
        i_cut = int(np.searchsorted(dist, cut))
        h = np.interp(t, [0, 0.05, 1.0], [2.2, 1.7, 1.5])
        wire = sweep(pts[: i_cut + 4], h[: i_cut + 4], 1.1, up=(0, 0, 1), m=10, n=2.4)
        tt = (np.array(dist[i_cut:]) - cut) / (L - cut)
        th = np.interp(tt, [0, 0.1, 1.0], [2.6, 3.6, 3.4])
        tw = np.interp(tt, [0, 0.1, 1.0], [2.2, 3.0, 2.9])
        tip = sweep(pts[i_cut:], th, tw, up=(0, 0, 1), m=14, n=2.8)
        return wire, tip


# ---------------------------------------------------------------- assembly

def apply_reference(spec):
    """Merge measurements extracted from a real product photo (generator/photo/extract.py)."""
    ref_path = spec.get("ref")
    if not ref_path:
        return spec
    r = json.load(open(os.path.join(HERE, ref_path)))
    spec = json.loads(json.dumps(spec))
    spec.setdefault("B", r["B"])
    lens = np.asarray(r["lens_contour"], dtype=float)
    outer = np.asarray(r["outer_contour"], dtype=float)
    mn, mx = lens.min(0), lens.max(0)
    c = (mn + mx) / 2
    k = np.array([spec["A"] / (mx[0] - mn[0]), spec["B"] / (mx[1] - mn[1])])
    spec["contour"] = {"points": ((lens - c) * k).tolist()}
    if spec["construction"] in ("acetate", "browline"):
        spec["outer"] = ((outer - c) * k).tolist()
    if spec["construction"] in ("metal", "browline") and "wire" not in spec:
        w = float(np.clip(r["rim_mm"]["median"] * 0.8, 1.0, 1.8))
        spec["wire"] = {"w": round(w, 2), "d": round(w * 1.35, 2)}
    if r.get("bridge") and spec["construction"] == "acetate":
        spec["bridge"] = {"cy": r["bridge"]["cy"], "h": r["bridge"]["h"]}
    spec["_ref"] = {"product": r["product"], "DBL_measured": r["DBL_measured"], "rim_mm": r["rim_mm"]}
    return spec


def build(shape, spec):
    fr = Frame(spec)
    m = spec["material"]
    root = empty("eyewear")
    cons = spec["construction"]

    front_mat = material("frame_front", m["front"])
    temple_mat = material("frame_temple", m["temples"])
    metal_mat = material("metal", m.get("metal", m["front"] if m["front"].startswith("metal") else "metal_silver"))
    lens_mat = material("lens", "lens")
    pad_mat = material("pad", "pad" if cons != "acetate" else m["front"])
    tip_mat = material("temple_tip", m.get("tips", m["temples"]))

    meta_parts = {}
    if cons in ("acetate", "browline"):
        front = fr.acetate_front(front_mat)
        reparent(front, root)
        ext, barrel, hinge = fr.acetate_hinge()
        ext_mesh = make_mesh("lug", *merge(ext, (mirror_x(ext[0]), ext[1])), mat=front_mat)
        reparent(ext_mesh, root)
        metal_geo = [barrel, (mirror_x(barrel[0]), barrel[1])]
        if cons == "browline":
            if fr.rim_kind() == "full":  # a semi-rimless acetate brow holds its lenses on a nylon line instead
                metal_geo.append(fr.metal_rims())
            b = spec["bridge"]
            metal_geo.append(fr.arch_bridge(b["y"], b["rise"]))
        if spec["bridge"].get("type") == "double":
            metal_geo.append(fr.top_bar(spec["bridge"]["top_y"]))
        metal_obj = make_mesh("front_metal", *merge(*metal_geo), mat=metal_mat)
        reparent(metal_obj, root)
    else:
        rims = fr.metal_rims()
        b = spec["bridge"]
        geo = [rims, fr.arch_bridge(b["y"], b["rise"])]
        if b.get("type") == "double":
            geo.append(fr.top_bar(b["top_y"]))
        ends, hinge = fr.metal_end_pieces()
        geo.append(ends)
        front = make_mesh("frame_front", *merge(*geo), mat=front_mat)
        reparent(front, root)
        fr.outer_x = hinge[0] + 1.3

    if fr.rim_kind() == "semi":
        nylon_obj = make_mesh("nylon", *fr.nylon(), mat=material("nylon", "nylon"))
        reparent(nylon_obj, root)

    pads, arms, contacts = fr.pads()
    pad_obj = make_mesh("pads", *pads, mat=pad_mat)
    reparent(pad_obj, root)
    if arms is not None:
        arm_obj = make_mesh("pad_arms", *arms, mat=metal_mat)
        reparent(arm_obj, root)

    edge_mat = material("lens_edge", "lens_edge") if fr.rim_kind() != "full" else None
    for side, tag in ((1, "L"), (-1, "R")):
        if edge_mat is None:
            lv, lf = fr.lens_mesh(side)
        else:
            lv, lf, ef = fr.lens_mesh(side, thickness=2.0, split_edge=True)
            used = sorted({i for f in ef for i in f})
            remap = {o: n for n, o in enumerate(used)}
            eo = make_mesh(f"lens_edge_{tag}", lv[used], [tuple(remap[i] for i in f) for f in ef], mat=edge_mat)
            reparent(eo, root)
        lo = make_mesh(f"lens_{tag}", lv, lf, mat=lens_mat)
        reparent(lo, root)

    temple_kind = "metal" if cons == "metal" else "acetate"
    temple_geo, tip_geo = fr.temple(temple_kind)
    for side, tag in ((1, "L"), (-1, "R")):
        H = hinge * np.array([side, 1, 1])
        hinge_node = empty(f"hinge_{tag}", H, parent=root)
        tv, tf = temple_geo
        tv = tv if side > 0 else mirror_x(tv)
        t_obj = make_mesh(f"temple_{tag}", tv + H, tf, mat=temple_mat if temple_kind == "acetate" else metal_mat,
                          uv="side", origin_mm=H)
        reparent(t_obj, hinge_node)
        if tip_geo is not None:
            pv, pf = tip_geo
            pv = pv if side > 0 else mirror_x(pv)
            p_obj = make_mesh(f"temple_tip_{tag}", pv + H, pf, mat=tip_mat, uv="side", origin_mm=H)
            reparent(p_obj, hinge_node)

    # fit metadata in glTF space (metres, Y up, Z forward) on the root node extras
    def gl(p):
        return [round(p[0] * MM, 6), round(p[2] * MM, 6), round(-p[1] * MM, 6)]

    cL = contacts[0]
    cR = cL * np.array([-1, 1, 1])
    fit = {
        "shape": shape,
        "nameRu": spec["name_ru"],
        "construction": cons,
        "lensWidth": spec["A"], "lensHeight": spec["B"], "bridge": spec["DBL"], "templeLength": spec["temple"],
        "lengthToBend": spec["length_to_bend"],
        "templeStraight": True,
        "pantoDeg": spec.get("panto_deg", 8), "wrapDeg": spec.get("wrap_deg", 5),
        "padContactL": gl(cL), "padContactR": gl(cR),
        "padSpacing": round(float(abs(cL[0] - cR[0])) * MM, 6),
        "hingeL": gl(hinge), "hingeR": gl(hinge * np.array([-1, 1, 1])),
        "lensCenterL": gl(fr.wrap(np.array([[fr.cx, 0, 0]]))[0]),
        "lensCenterR": gl(fr.wrap(np.array([[-fr.cx, 0, 0]]))[0]),
        "units": "m",
        "origin": "midpoint between lens boxing centres, front mid-depth",
        "materialSlots": ["frame_front", "frame_temple", "metal", "lens", "pad", "temple_tip"],
    }
    root["fit_json"] = json.dumps(fit, ensure_ascii=False)
    root["generator"] = "eyewear-tryon/generator v1"
    return root, fit, fr


# ---------------------------------------------------------------- validation, export, render

def descendants(obj):
    out = [obj]
    for c in obj.children:
        out += descendants(c)
    return out


def world_bbox(objs):
    pts = []
    for o in objs:
        if o.type != "MESH":
            continue
        mw = o.matrix_world
        pts += [(mw @ v.co)[:] for v in o.data.vertices]
    p = np.array(pts) / MM
    return p.min(axis=0), p.max(axis=0)


def validate(root, spec, fit):
    objs = descendants(root)
    names = {o.name for o in objs}
    required = {"eyewear", "frame_front", "lens_L", "lens_R", "hinge_L", "hinge_R", "temple_L", "temple_R", "pads"}
    tri = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in objs if o.type == "MESH")
    lmin, lmax = world_bbox([bpy.data.objects["lens_L"]])
    rmin, rmax = world_bbox([bpy.data.objects["lens_R"]])
    lens_w = lmax[0] - lmin[0]
    lens_h = lmax[2] - lmin[2]
    gap = lmin[0] - rmax[0]
    fmin, fmax = world_bbox([o for o in objs if o.name in ("frame_front", "lug", "front_metal")])
    # visible lens opening along the horizontal line through the left lens centre
    opening = None
    cx = spec["DBL"] / 2 + spec["A"] / 2
    ff = bpy.data.objects.get("frame_front")
    if ff is not None and spec["construction"] != "browline":
        mw = ff.matrix_world
        pts = np.array([(mw @ v.co)[:] for v in ff.data.vertices]) / MM
        band = pts[(np.abs(pts[:, 2]) < 0.8) & (pts[:, 0] > 0)]
        inner_t = band[band[:, 0] > cx][:, 0]
        inner_n = band[band[:, 0] < cx][:, 0]
        if len(inner_t) and len(inner_n):
            opening = float(inner_t.min() - inner_n.max())
    expected_lens_w = spec["A"] + 1.0  # lens extends 0.5 mm into the groove on each side
    report = {
        "missing_nodes": sorted(required - names),
        "triangles": tri,
        "lens_width_mm": round(float(lens_w), 2),
        "lens_height_mm": round(float(lens_h), 2),
        "lens_gap_mm": round(float(gap), 2),
        "front_total_width_mm": round(float(fmax[0] - fmin[0]), 2),
        "visible_opening_mm": round(opening, 2) if opening else None,
        "checks": {
            "nodes": bool(not (required - names)),
            "lens_width": bool(abs(lens_w - expected_lens_w) < 1.0),
            "lens_height": bool(abs(lens_h - (spec["B"] + 1.0)) < 1.2),
            "bridge": bool(abs(gap - (spec["DBL"] - 1.0)) < 1.5),
            "triangles": bool(tri <= 40000),
        },
    }
    report["ok"] = bool(all(report["checks"].values()))
    return report


def export_glb(root, path):
    bpy.ops.object.select_all(action="DESELECT")
    for o in descendants(root):
        o.select_set(True)
    bpy.context.view_layer.objects.active = root
    kwargs = dict(filepath=path, export_format="GLB", use_selection=True, export_yup=True, export_extras=True,
                  export_apply=True, export_texcoords=True, export_normals=True, export_materials="EXPORT")
    try:
        bpy.ops.export_scene.gltf(**kwargs)
    except TypeError:
        kwargs.pop("export_apply")
        bpy.ops.export_scene.gltf(**kwargs)


def load_canonical_head():
    path = os.path.join(ROOT, "assets-src", "canonical_face_model.obj")
    verts, faces = [], []
    with open(path) as f:
        for line in f:
            if line.startswith("v "):
                x, y, z = map(float, line.split()[1:4])
                verts.append((x * 10, -z * 10, y * 10))  # cm -> mm, canonical(+Z fwd, +Y up) -> blender
            elif line.startswith("f "):
                faces.append(tuple(int(t.split("/")[0]) - 1 for t in line.split()[1:]))
    return np.array(verts), faces


def setup_render(engine="CYCLES"):
    sc = bpy.context.scene
    sc.render.engine = engine
    if engine == "CYCLES":
        sc.cycles.samples = 96
        sc.cycles.use_denoising = True
        try:
            prefs = bpy.context.preferences.addons["cycles"].preferences
            prefs.compute_device_type = "METAL"
            prefs.get_devices()
            for d in prefs.devices:
                d.use = True
            sc.cycles.device = "GPU"
        except Exception:
            pass
    sc.render.resolution_x, sc.render.resolution_y = 1400, 900
    sc.render.image_settings.file_format = "PNG"
    sc.view_settings.view_transform = "AgX" if "AgX" in [i.name for i in bpy.types.ColorManagedViewSettings.bl_rna.properties["view_transform"].enum_items] else "Filmic"
    world = bpy.data.worlds.new("world")
    sc.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    env = nt.nodes.new("ShaderNodeTexEnvironment")
    env.image = bpy.data.images.load(os.path.join(bpy.utils.system_resource("DATAFILES"), "studiolights", "world", "interior.exr"))
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = 1.2
    flat = nt.nodes.new("ShaderNodeBackground")
    flat.inputs["Color"].default_value = (0.82, 0.82, 0.8, 1)
    lp = nt.nodes.new("ShaderNodeLightPath")
    mix = nt.nodes.new("ShaderNodeMixShader")
    out = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(env.outputs["Color"], bg.inputs["Color"])
    mx = nt.nodes.new("ShaderNodeMath")
    mx.operation = "MAXIMUM"
    nt.links.new(lp.outputs["Is Camera Ray"], mx.inputs[0])
    nt.links.new(lp.outputs["Is Transmission Ray"], mx.inputs[1])
    nt.links.new(mx.outputs["Value"], mix.inputs["Fac"])
    nt.links.new(bg.outputs["Background"], mix.inputs[1])
    nt.links.new(flat.outputs["Background"], mix.inputs[2])
    nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])
    # key light
    light = bpy.data.lights.new("key", "AREA")
    light.energy = 18
    light.size = 0.4
    lo = bpy.data.objects.new("key", light)
    bpy.context.scene.collection.objects.link(lo)
    lo.location = (-0.35, -0.5, 0.45)
    lo.rotation_euler = (math.radians(50), 0, math.radians(-35))


def render_views(root, out_dir, shape, with_head=False):
    os.makedirs(out_dir, exist_ok=True)
    cam_data = bpy.data.cameras.new("cam")
    cam_data.lens = 85
    cam = bpy.data.objects.new("cam", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    target = np.array([0, 0.02, 0.0])
    views = {"front": (0, 0), "three_quarter": (38, 12), "side": (88, 4)}
    if with_head:
        views = {"head_front": (0, 4), "head_three_quarter": (35, 8)}
        target = np.array([0, 0.03, 0.0])
    for name, (az, el) in views.items():
        dist = 0.55 if not with_head else 0.75
        a, e = math.radians(az), math.radians(el)
        pos = target + dist * np.array([math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e)])
        cam.location = pos
        direction = target - pos
        rot = direction_to_euler(direction)
        cam.rotation_euler = rot
        bpy.context.scene.render.filepath = os.path.join(out_dir, f"{shape}_{name}.png")
        bpy.ops.render.render(write_still=True)


def direction_to_euler(d):
    from mathutils import Vector
    return Vector(d).to_track_quat("-Z", "Y").to_euler()


def render_thumb(root, path, size=(360, 140), white=False):
    """Front 3/4-ish product thumbnail with transparent background for the widget's frame strip."""
    sc = bpy.context.scene
    setup_render()
    sc.cycles.samples = 48
    sc.render.film_transparent = not white
    try:
        sc.cycles.film_transparent_glass = not white
        sc.cycles.film_transparent_roughness = 0.1
    except AttributeError:
        pass
    sc.render.resolution_x, sc.render.resolution_y = size
    sc.render.image_settings.color_mode = "RGBA"
    cam_data = bpy.data.cameras.new("thumbcam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = 0.158
    cam = bpy.data.objects.new("thumbcam", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    sc.camera = cam
    target = np.array([0, 0.0, 0.004])
    a, e = math.radians(0), math.radians(3)
    pos = target + 0.5 * np.array([math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e)])
    cam.location = pos
    cam.rotation_euler = direction_to_euler(target - pos)
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)


def add_head(root):
    v, f = load_canonical_head()
    head = make_mesh("head", v * 0.93, f, mat=material("skin", "skin"))
    # place glasses: bridge at eye height in front of the nose
    root.location = (0, -0.0595, 0.0245)
    return head


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--shape", default="all")
    ap.add_argument("--out", default=os.path.join(ROOT, "public", "models"))
    ap.add_argument("--render", default=None)
    ap.add_argument("--head", action="store_true")
    ap.add_argument("--thumbs", default=None, help="directory for transparent PNG thumbnails")
    ap.add_argument("--textures", default=None, help="directory for runtime acetate textures")
    ap.add_argument("--photo", default=None, help="directory for a white-background front 'product photo' (round-trip tests)")
    ap.add_argument("--spec", default=None, help="JSON {name: spec} to build instead of specs.json (per-product frames from sync.py)")
    args = ap.parse_args(argv)
    with open(args.spec or os.path.join(HERE, "specs.json")) as f:
        specs = json.load(f)
    shapes = list(specs) if args.shape == "all" else args.shape.split(",")
    os.makedirs(args.out, exist_ok=True)
    reports = {}
    for shape in shapes:
        # which product is in work: if Blender itself crashes, the caller skips this one and resumes
        with open(os.path.join(args.out, "current.txt"), "w") as f:
            f.write(shape)
        try:
            specs[shape] = apply_reference(specs[shape])
            reset_scene()
            _TEX_CACHE.clear()
            root, fit, fr = build(shape, specs[shape])
            report = validate(root, specs[shape], fit)
        except Exception as e:  # noqa: BLE001  one bad product must not stop a catalogue batch
            import traceback
            traceback.print_exc()
            reports[shape] = {"ok": False, "error": f"{type(e).__name__}: {e}", "checks": {}}
            print(f"[generator] {shape}: ERROR {e}")
            continue
        reports[shape] = report
        path = os.path.join(args.out, f"{shape}.glb")
        export_glb(root, path)
        report["file"] = path
        report["bytes"] = os.path.getsize(path)
        print(f"[generator] {shape}: ok={report['ok']} tris={report['triangles']} "
              f"lens={report['lens_width_mm']}x{report['lens_height_mm']} gap={report['lens_gap_mm']} "
              f"total={report['front_total_width_mm']}mm -> {path}")
        with open(os.path.join(args.out, "generator-report.json"), "w") as f:  # survive a later crash
            json.dump(reports, f, indent=2, ensure_ascii=False)
        if args.photo:
            os.makedirs(args.photo, exist_ok=True)
            render_thumb(root, os.path.join(args.photo, f"{shape}.png"), size=(1400, 545))
        if args.thumbs:
            os.makedirs(args.thumbs, exist_ok=True)
            render_thumb(root, os.path.join(args.thumbs, f"{shape}.png"))
        if args.render:
            setup_render()
            render_views(root, args.render, shape)
            if args.head:
                add_head(root)
                render_views(root, args.render, shape, with_head=True)
    if args.textures:
        os.makedirs(args.textures, exist_ok=True)
        _TEX_CACHE.clear()
        for kind in ("tortoise", "havana"):
            if os.path.exists(os.path.join(args.textures, f"{kind}.jpg")):
                continue  # never overwrite a hand-picked texture
            img = tortoise_image(kind, size=1024)
            img.filepath_raw = os.path.join(args.textures, f"{kind}.jpg")
            img.file_format = "JPEG"
            bpy.context.scene.render.image_settings.quality = 88
            img.save()
    with open(os.path.join(args.out, "generator-report.json"), "w") as f:
        json.dump(reports, f, indent=2, ensure_ascii=False)
    bad = [s for s, r in reports.items() if not r["ok"]]
    if bad:
        print("[generator] FAILED:", bad, json.dumps({s: reports[s]["checks"] for s in bad}))


main()
