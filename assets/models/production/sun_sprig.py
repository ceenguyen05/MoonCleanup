"""Source script: sun_sprig (Sun Sprig, M2-W7, art-direction 7.2: small single panel).

The smallest generator: a teal foot, a short post, a yaw yoke and one framed solar panel (1.0 x 0.7 m) that tracks the sun.
Game frame: panels FACE +Z at zero tilt (a look-at convention), +Y up, +X right, origin = ground point under the post.
Tracking: yaw_pivot.rotation.y = sun azimuth, tilt_pivot (child of yaw_pivot).rotation.x = -elevation.

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    base    foot, post, yaw collar, cable box
    yoke    yaw head with the hinge bracket (pivot yaw_pivot)
    panel   framed solar panel + hinge tube (pivot tilt_pivot, child of yaw_pivot)
    lamps   status light (lens)
Empties: yaw_pivot, tilt_pivot, status_anchor, power_anchor (cable box, wireless radius origin).

    blender --background --python assets/models/production/sun_sprig.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import production_lib as p  # noqa: E402

v = p.v
kit = p.kit

ASSET_ID = "sun_sprig"
YAW_Y = 0.95
TILT_Y = 1.1


def build_base(lod):
    b = kit.Builder(f"{ASSET_ID}_base_LOD{lod}")
    nu = (24, 14, 8)[lod]
    v.tube(b, [(0, 0.0, 0), (0, 0.1, 0), (0, 0.18, 0)], [0.42, 0.4, 0.28], v.TEAL_DEEP, lod, (False, False), nu=nu)
    v.rod(b, (0, 0.18, 0), (0, YAW_Y - 0.05, 0), 0.06, v.IVORY, lod, nu=(14, 10, 6)[lod])
    v.rod(b, (0, YAW_Y - 0.1, 0), (0, YAW_Y - 0.05, 0), 0.1, v.STEEL, lod, nu=(14, 10, 6)[lod])
    v.box(b, (0.2, 0.3, 0.12), (0.1, 0.12, 0.08), v.IVORY, lod, 0.02)  # cable box
    v.box(b, (0.2, 0.34, 0.205), (0.06, 0.03, 0.006), v.TEAL, lod, 0.002)
    if lod < 2:
        for k in range(3):  # foot bolts
            a = k * 2.0 * math.pi / 3.0 + 0.3
            v.rod(b, (math.cos(a) * 0.33, 0.18, math.sin(a) * 0.33), (math.cos(a) * 0.33, 0.21, math.sin(a) * 0.33), 0.03, v.STEEL, lod, nu=8)
    return b


def build_yoke(lod):
    b = kit.Builder(f"{ASSET_ID}_yoke_LOD{lod}")
    v.box(b, (0, YAW_Y + 0.04, 0), (0.12, 0.06, 0.12), v.GRAPHITE, lod, 0.02)
    for s in (-1, 1):
        v.box(b, (s * 0.1, TILT_Y - 0.02, -0.03), (0.025, 0.1, 0.045), v.STEEL, lod, 0.01)
    return b


def build_panel(lod):
    b = kit.Builder(f"{ASSET_ID}_panel_LOD{lod}")
    p.solar_panel(b, (0, TILT_Y + 0.28, 0.05), (1.0, 0.7), lod, pitch=math.pi / 2.0)
    v.rod(b, (-0.16, TILT_Y, 0.0), (0.16, TILT_Y, 0.0), 0.03, v.STEEL, lod, nu=(10, 8, 6)[lod])
    v.box(b, (0, TILT_Y + 0.1, 0.0), (0.04, 0.12, 0.03), v.GRAPHITE, lod, 0.01)
    return b


def build_lamps(lod):
    b = kit.Builder(f"{ASSET_ID}_lamps_LOD{lod}")
    v.ell(b, (0.2, 0.4, 0.215), (0.018, 0.018, 0.01), v.LENS, 2.0, 2.0, lod)
    return b


def main():
    pivots = {
        "yaw_pivot": (0.0, YAW_Y, 0.0),
        "tilt_pivot": (0.0, TILT_Y, 0.0),
        "status_anchor": (0.0, 1.9, 0.0),
        "power_anchor": (0.2, 0.3, 0.12),
    }
    p.build(
        ASSET_ID,
        {"base": build_base, "yoke": build_yoke, "panel": build_panel, "lamps": build_lamps},
        pivots,
        ao_distance=0.15,
    )


main()
