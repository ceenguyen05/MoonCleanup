"""Source script: sun_fan (Sun Fan, M2-W7, art-direction 7.2: fan of panels).

A medium generator: a teal foot, a taller post, a yaw yoke and a hub carrying five long solar blades that open like a hand
fan over 1.5 s after placement. Blades are ONE template modelled at blade_pivot_0; the client clones it at every
blade_pivot_* (stacked 0.05 m apart in Z so closed blades never z-fight) and rotates each about Z.
Game frame: blades FACE +Z, closed they all point straight up (+Y); +Y up, +X right, origin = ground point under the post.
Opening: blade_pivot_k.rotation.z = (k - 2) * spread (spread 0 closed .. 0.55 rad open). Tracking: yaw_pivot.rotation.y = sun
azimuth, tilt_pivot (child of yaw_pivot).rotation.x = -elevation; the blade pivots are children of tilt_pivot.

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    base    foot, post, yaw collar, cable box
    yoke    yaw head with the hinge bracket (pivot yaw_pivot)
    hub     hub drum and cap on the tilt axis (pivot tilt_pivot)
    blade   ONE solar blade at blade_pivot_0
    lamps   status light (lens)
Empties: yaw_pivot, tilt_pivot, blade_pivot_0..4, status_anchor, power_anchor.

    blender --background --python assets/models/production/sun_fan.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import production_lib as p  # noqa: E402

v = p.v
kit = p.kit

ASSET_ID = "sun_fan"
YAW_Y = 1.1
HUB_Y = 1.45
BLADE_DZ = 0.05
BLADES = 5


def build_base(lod):
    b = kit.Builder(f"{ASSET_ID}_base_LOD{lod}")
    nu = (24, 14, 8)[lod]
    v.tube(b, [(0, 0.0, 0), (0, 0.12, 0), (0, 0.22, 0)], [0.55, 0.52, 0.3], v.TEAL_DEEP, lod, (False, False), nu=nu)
    v.rod(b, (0, 0.22, 0), (0, YAW_Y - 0.05, 0), 0.075, v.IVORY, lod, nu=(14, 10, 6)[lod])
    v.rod(b, (0, YAW_Y - 0.1, 0), (0, YAW_Y - 0.05, 0), 0.12, v.STEEL, lod, nu=(14, 10, 6)[lod])
    v.box(b, (0.3, 0.34, 0.18), (0.12, 0.14, 0.09), v.IVORY, lod, 0.02)  # cable box
    v.box(b, (0.3, 0.4, 0.275), (0.07, 0.03, 0.006), v.TEAL, lod, 0.002)
    if lod < 2:
        for k in range(4):
            a = k * math.pi / 2.0 + 0.4
            v.rod(b, (math.cos(a) * 0.42, 0.22, math.sin(a) * 0.42), (math.cos(a) * 0.42, 0.25, math.sin(a) * 0.42), 0.035, v.STEEL, lod, nu=8)
    return b


def build_yoke(lod):
    b = kit.Builder(f"{ASSET_ID}_yoke_LOD{lod}")
    v.box(b, (0, YAW_Y + 0.06, 0), (0.16, 0.08, 0.14), v.GRAPHITE, lod, 0.02)
    for s in (-1, 1):
        v.box(b, (s * 0.16, HUB_Y - 0.12, -0.04), (0.03, 0.16, 0.05), v.STEEL, lod, 0.01)
    return b


def build_hub(lod):
    b = kit.Builder(f"{ASSET_ID}_hub_LOD{lod}")
    p.zdisc(b, (0, HUB_Y, -0.02), 0.2, 0.16, v.IVORY, lod, (24, 14, 8)[lod])
    p.zdisc(b, (0, HUB_Y, BLADE_DZ * (BLADES + 0.4)), 0.1, 0.05, v.TEAL, lod, (20, 12, 8)[lod])
    v.rod(b, (0, HUB_Y, -0.05), (0, HUB_Y, BLADE_DZ * (BLADES + 0.2)), 0.04, v.STEEL, lod, nu=(10, 8, 6)[lod])
    v.rod(b, (-0.2, HUB_Y, -0.02), (0.2, HUB_Y, -0.02), 0.035, v.STEEL, lod, nu=(10, 8, 6)[lod])
    return b


def build_blade(lod):
    """One blade, upright from the hub on a narrow root arm, modelled at blade_pivot_0."""
    b = kit.Builder(f"{ASSET_ID}_blade_LOD{lod}")
    cy = HUB_Y + 0.22 + 0.8  # centre of a 1.6 m panel
    p.solar_panel(b, (0, cy, 0.0), (0.55, 1.6), lod, pitch=math.pi / 2.0, frame=0.035, thick=0.012, cells=(2, 5))
    v.box(b, (0, HUB_Y + 0.15, 0.0), (0.07, 0.15, 0.012), v.STEEL, lod, 0.004)  # root arm
    v.box(b, (0, HUB_Y + 0.06, 0.0), (0.06, 0.06, 0.02), v.GRAPHITE, lod, 0.004)  # pivot boss
    return b


def build_lamps(lod):
    b = kit.Builder(f"{ASSET_ID}_lamps_LOD{lod}")
    v.ell(b, (0.3, 0.46, 0.285), (0.02, 0.02, 0.01), v.LENS, 2.0, 2.0, lod)
    return b


def main():
    pivots = {
        "yaw_pivot": (0.0, YAW_Y, 0.0),
        "tilt_pivot": (0.0, HUB_Y, 0.0),
        "status_anchor": (0.0, 3.4, 0.0),
        "power_anchor": (0.3, 0.34, 0.18),
    }
    for k in range(BLADES):
        pivots[f"blade_pivot_{k}"] = (0.0, HUB_Y, k * BLADE_DZ)
    p.build(
        ASSET_ID,
        {"base": build_base, "yoke": build_yoke, "hub": build_hub, "blade": build_blade, "lamps": build_lamps},
        pivots,
        ao_distance=0.15,
    )


main()
