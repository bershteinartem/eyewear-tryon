"""Silhouette masks of built frames, seen from a product photo's angle (for generator/photo/silhouette.py).

  Blender -b --factory-startup -P generator/silhouette_render.py -- jobs.json
  jobs.json: [{"glb": ".../123.glb", "out": ".../123_y35_e18.png", "yaw": 35, "elev": 18}, ...]

Orthographic camera (catalogue photos are shot with long lenses), Workbench engine, transparent
background: the alpha channel is the frame's silhouette; lenses are hidden, so the openings show
like the clear demo lenses on a product photo. yaw > 0 turns the camera towards the frame's +X side (wearer's left).
"""
import json
import math
import sys

import bpy

ORTHO = 0.24  # m: wide enough for a 3/4 view with the near temple
RES = (900, 500)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = "BLENDER_WORKBENCH"
    sc.display.shading.light = "FLAT"
    sc.display.shading.color_type = "SINGLE"
    sc.render.film_transparent = True
    sc.render.resolution_x, sc.render.resolution_y = RES
    sc.render.image_settings.color_mode = "RGBA"
    sc.render.image_settings.file_format = "PNG"
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = ORTHO
    sc.collection.objects.link(cam)
    sc.camera = cam
    return sc, cam


def look(cam, yaw, elev, dist=1.0):
    a, e = math.radians(yaw), math.radians(elev)
    # the frame faces -Y in Blender (build.py thumbnails look from -Y); front-centre target
    tx, ty, tz = 0.0, 0.0, 0.0
    cam.location = (tx + dist * math.sin(a) * math.cos(e), ty - dist * math.cos(a) * math.cos(e), tz + dist * math.sin(e))
    d = (tx - cam.location[0], ty - cam.location[1], tz - cam.location[2])
    rx = math.atan2(math.hypot(d[0], d[1]), -d[2])
    rz = math.atan2(d[1], d[0]) - math.pi / 2
    cam.rotation_euler = (rx, 0.0, rz)


def main():
    jobs = json.load(open(sys.argv[sys.argv.index("--") + 1]))
    for j in jobs:
        sc, cam = reset()
        bpy.ops.import_scene.gltf(filepath=j["glb"])
        if j.get("no_lenses", True):  # the openings are what the photo shows (demo lenses are clear)
            for o in bpy.data.objects:
                if o.name.startswith("lens"):
                    o.hide_render = True
        look(cam, j.get("yaw", 0.0), j.get("elev", 0.0))
        sc.render.filepath = j["out"]
        bpy.ops.render.render(write_still=True)
        print(f"[silhouette] {j['out']}")


main()
