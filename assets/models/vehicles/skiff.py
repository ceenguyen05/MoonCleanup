"""Source script: skiff (Skiff personal skimmer, M2 vehicle tier 2, art-direction vehicle table).

A small, fast one-seater: 1.4 x 2.6 x 1.1 m, four fat low-pressure wheels, a teal floor pan under an ivory teardrop shell,
an open cockpit with a bucket seat, a roll hoop with a yellow grab bar, a tinted wind deflector, and a rear thruster
nozzle. No cleaning gear. Game frame: +Z forward, +Y up, +X right, origin = chassis ground point (middle of the wheelbase).

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    chassis   floor pan, shell, nose, fenders, seat, steering, roll hoop, deflector, tail nozzle
    lamps     head lamps (lens) and tail lamps (amber); runtime lights them at night
    wheel     ONE fat tyre + hub, modelled at wheel_pivot_fl; the runtime instances it at every wheel_pivot_*
Empties: wheel_pivot_fl/fr/rl/rr (axle centres, spin about X; steer the front pair), seat_0 (cushion centre, +Z forward),
exhaust_anchor (thruster nozzle).

    blender --background --python assets/models/vehicles/skiff.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from mathutils import Matrix  # noqa: E402

import vehicle_lib as v  # noqa: E402

kit = v.kit

ASSET_ID = "skiff"
WHEEL_R = 0.28
TIRE_HALF = 0.1
TRACK_X = 0.57
AXLES = {"f": 0.85, "r": -0.85}


def wheel_pivots():
    out = {}
    for tag, z in AXLES.items():
        out[f"wheel_pivot_{tag}l"] = (-TRACK_X, WHEEL_R, z)
        out[f"wheel_pivot_{tag}r"] = (TRACK_X, WHEEL_R, z)
    return out


def build_wheel(lod):
    b = kit.Builder(f"{ASSET_ID}_wheel_LOD{lod}")
    cx, cy, cz = (-TRACK_X, WHEEL_R, AXLES["f"])
    offs = [-1.0, -0.6, -0.2, 0.2, 0.6, 1.0]
    rad = [0.84, 0.98, 1.0, 1.0, 0.98, 0.84]
    if lod == 1:
        offs, rad = [-1.0, 0.0, 1.0], [0.86, 1.0, 0.86]
    elif lod == 2:
        offs, rad = [-1.0, 1.0], [0.95, 0.95]
    v.tube(b, [(cx + o * TIRE_HALF, cy, cz) for o in offs], [WHEEL_R * r for r in rad], v.GRAPHITE, lod)
    v.rod(b, (cx - TIRE_HALF - 0.005, cy, cz), (cx + TIRE_HALF + 0.005, cy, cz), 0.15, v.STEEL, lod)
    for s in (-1, 1):
        v.rod(b, (cx + s * (TIRE_HALF + 0.005), cy, cz), (cx + s * (TIRE_HALF + 0.03), cy, cz), 0.075, v.TEAL, lod)
    if lod == 0:
        for s in (-1, 1):  # lug nuts
            v.ring_of_boxes(b, (cx + s * (TIRE_HALF + 0.03), cy, cz), 0.11, 5, (0.01, 0.012, 0.012), v.STEEL, lod, 0.003)
    return b


def build_chassis(lod):
    b = kit.Builder(f"{ASSET_ID}_chassis_LOD{lod}")
    # Floor pan and axles.
    v.box(b, (0, 0.3, 0.0), (0.48, 0.05, 1.15), v.TEAL_DEEP, lod, 0.02)
    for z in AXLES.values():
        v.rod(b, (-TRACK_X, WHEEL_R, z), (TRACK_X, WHEEL_R, z), 0.04, v.STEEL, lod)
    # Ivory teardrop shell: long nose, low cowl, tapered tail.
    v.ell(b, (0, 0.5, 0.78), (0.5, 0.22, 0.52), v.IVORY, 3.0, 3.0, lod)
    v.ell(b, (0, 0.48, -0.78), (0.46, 0.2, 0.5), v.IVORY, 3.0, 3.0, lod)
    v.box(b, (0, 0.46, 0.0), (0.46, 0.14, 0.36), v.IVORY, lod, 0.04)
    v.ell(b, (0, 0.72, 0.78), (0.3, 0.025, 0.32), v.TEAL, 4.0, 3.0, lod)  # hood stripe
    v.box(b, (0, 0.34, 1.26), (0.5, 0.07, 0.05), v.TEAL_DEEP, lod, 0.02)  # nose bumper
    v.box(b, (0, 0.36, -1.28), (0.44, 0.09, 0.04), v.TEAL_DEEP, lod, 0.02)  # tail bumper
    # Fenders over every wheel: teal half-domes.
    for z in AXLES.values():
        for s in (-1, 1):
            v.ell(b, (s * TRACK_X, 0.3, z), (0.13, 0.28, 0.34), v.TEAL, 4.0, 2.4, lod, z_range=(0.0, 1.0))
    # Cockpit: bucket seat, back rest, console and a steering bar.
    v.box(b, (0, 0.6, -0.12), (0.22, 0.06, 0.22), v.SMOKE, lod, 0.025)
    v.box(b, (0, 0.82, -0.36), (0.21, 0.2, 0.04), v.SMOKE, lod, 0.025)
    v.box(b, (0, 0.62, 0.34), (0.3, 0.1, 0.12), v.GRAPHITE, lod, 0.025)
    v.rod(b, (0, 0.7, 0.3), (0, 0.84, 0.2), 0.02, v.GRAPHITE, lod)
    v.rod(b, (-0.2, 0.86, 0.18), (0.2, 0.86, 0.18), 0.018, v.GRAPHITE, lod)
    # Roll hoop behind the seat with a yellow grab bar.
    for s in (-1, 1):
        v.rod(b, (s * 0.32, 0.55, -0.5), (s * 0.32, 1.04, -0.54), 0.025, v.STEEL, lod)
    v.rod(b, (-0.32, 1.04, -0.54), (0.32, 1.04, -0.54), 0.025, v.YELLOW, lod)
    # Tinted wind deflector on two posts.
    for s in (-1, 1):
        v.rod(b, (s * 0.36, 0.64, 0.5), (s * 0.34, 0.88, 0.44), 0.015, v.GRAPHITE, lod, nu=(8, 6, 6)[lod])
    v.box(b, (0, 0.9, 0.44), (0.36, 0.1, 0.012), v.GLASS, lod, 0.004, rot_x=-0.45)
    # Rear thruster nozzle (exhaust_anchor sits at its mouth).
    v.rod(b, (0, 0.5, -1.22), (0, 0.5, -1.28), 0.1, v.GRAPHITE, lod, nu=(14, 10, 6)[lod])
    v.rod(b, (0, 0.5, -1.28), (0, 0.5, -1.3), 0.06, v.AMBER, lod, nu=(12, 8, 6)[lod])
    if lod < 2:  # side vents
        for s in (-1, 1):
            for i in range(3):
                v.box(b, (s * 0.465, 0.5, -0.2 - i * 0.1), (0.006, 0.07, 0.025), v.GRAPHITE, lod, 0.003)
    return b


def build_lamps(lod):
    b = kit.Builder(f"{ASSET_ID}_lamps_LOD{lod}")
    for s in (-1, 1):
        v.box(b, (s * 0.3, 0.46, 1.29), (0.1, 0.045, 0.014), v.LENS, lod, 0.01)
        v.box(b, (s * 0.34, 0.44, -1.305), (0.07, 0.03, 0.01), v.AMBER, lod, 0.006)
    return b


def main():
    pivots = {
        **wheel_pivots(),
        "seat_0": (0.0, 0.7, -0.12),
        "exhaust_anchor": (0.0, 0.5, -1.3),
    }
    v.build_vehicle(
        ASSET_ID,
        {"chassis": build_chassis, "lamps": build_lamps, "wheel": build_wheel},
        pivots,
        ao_distance=0.2,
    )


main()
