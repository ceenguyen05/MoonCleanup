"""Source script: carryall (Carryall flatbed six-wheeler, M2-W3-T02, art-direction 9.x vehicle table).

Brightside's people mover and puck hauler: 5.0 x 2.4 x 1.8 m, three narrow-ribbed-tyre axles, a teal frame under an ivory
nose, a flatbed with two bench rows (4 seats each, yellow grab rails) and puck racks over the tail, and a beacon on a
mast. No cleaning gear. Game frame: +Z forward, +Y up, +X right, origin = chassis ground point (middle of the wheelbase).

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    chassis   frame rails, axles, nose, dash, steering wheel, fenders, bumpers
    bed       flatbed deck, tail gate, two bench rows, grab rails, puck racks, beacon mast
    beacon    amber beacon lens on the mast (runtime: emissive pulse)
    lamps     head lamps (lens) and tail lamps (amber); runtime lights them at night
    wheel     ONE ribbed tyre + hub, modelled at wheel_pivot_fl; the runtime instances it at every wheel_pivot_*
Empties: wheel_pivot_fl/fr/ml/mr/rl/rr (axle centres, spin about X), beacon_pivot, seat_0..seat_7 (cushion centres, +Z
forward; seat_0 is the driver), vault_anchor (cargo bay centre, for the Dust Vault chip), exhaust_anchor.

    blender --background --python assets/models/vehicles/carryall.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from mathutils import Matrix  # noqa: E402

import vehicle_lib as v  # noqa: E402

kit = v.kit

ASSET_ID = "carryall"
WHEEL_R = 0.45
TIRE_HALF = 0.12
TRACK_X = 1.08
AXLES = {"f": 1.55, "m": -0.1, "r": -1.75}
DECK_Y = 0.88
DECK_HALF_X = 0.96
SEAT_X = (-0.72, -0.24, 0.24, 0.72)
ROW_Z = (0.85, -0.25)


def wheel_pivots():
    out = {}
    for tag, z in AXLES.items():
        out[f"wheel_pivot_{tag}l"] = (-TRACK_X, WHEEL_R, z)
        out[f"wheel_pivot_{tag}r"] = (TRACK_X, WHEEL_R, z)
    return out


def seats():
    out = {}
    for row, z in enumerate(ROW_Z):
        for i, x in enumerate(SEAT_X):
            out[f"seat_{row * 4 + i}"] = (x, 1.12, z)
    return out


def build_wheel(lod):
    b = kit.Builder(f"{ASSET_ID}_wheel_LOD{lod}")
    cx, cy, cz = (-TRACK_X, WHEEL_R, AXLES["f"])
    offs = [-1.0, -0.75, -0.5, -0.25, 0.0, 0.25, 0.5, 0.75, 1.0]
    rad = [0.86, 0.98, 0.94, 1.0, 0.94, 1.0, 0.94, 0.98, 0.86]
    if lod == 1:
        offs, rad = [-1.0, -0.5, 0.0, 0.5, 1.0], [0.88, 1.0, 0.96, 1.0, 0.88]
    elif lod == 2:
        offs, rad = [-1.0, 0.0, 1.0], [0.9, 1.0, 0.9]
    v.tube(b, [(cx + o * TIRE_HALF, cy, cz) for o in offs], [WHEEL_R * r for r in rad], v.GRAPHITE, lod)
    v.rod(b, (cx - TIRE_HALF - 0.005, cy, cz), (cx + TIRE_HALF + 0.005, cy, cz), 0.25, v.STEEL, lod)
    for s in (-1, 1):
        v.rod(b, (cx + s * (TIRE_HALF + 0.005), cy, cz), (cx + s * (TIRE_HALF + 0.03), cy, cz), 0.12, v.TEAL, lod)
    if lod == 0:
        for s in (-1, 1):  # lug nuts
            v.ring_of_boxes(b, (cx + s * (TIRE_HALF + 0.03), cy, cz), 0.19, 6, (0.012, 0.014, 0.014), v.STEEL, lod, 0.004)
    return b


def build_chassis(lod):
    b = kit.Builder(f"{ASSET_ID}_chassis_LOD{lod}")
    for s in (-1, 1):  # frame rails
        v.box(b, (s * 0.6, 0.64, -0.1), (0.1, 0.1, 2.3), v.TEAL_DEEP, lod, 0.02)
    for tag, z in AXLES.items():  # axles and diffs
        v.rod(b, (-TRACK_X, WHEEL_R, z), (TRACK_X, WHEEL_R, z), 0.06, v.STEEL, lod)
        v.ell(b, (0, WHEEL_R, z), (0.2, 0.17, 0.22), v.GRAPHITE, 2.5, 2.5, lod)
    for z in (-2.0, 0.6, 1.3):  # cross members
        v.box(b, (0, 0.6, z), (0.62, 0.05, 0.06), v.GRAPHITE, lod, 0.01)
    # Nose: ivory shell, teal hood trim, front bumper, grille.
    v.ell(b, (0, 1.0, 2.0), (0.96, 0.38, 0.55), v.IVORY, 4.0, 4.0, lod)
    v.ell(b, (0, 1.36, 1.95), (0.78, 0.04, 0.42), v.TEAL, 4.0, 3.0, lod)
    v.box(b, (0, 0.72, 2.5), (1.02, 0.12, 0.07), v.TEAL_DEEP, lod, 0.03)
    v.box(b, (0, 1.0, 2.52), (0.5, 0.14, 0.02), v.GRAPHITE, lod, 0.01)
    v.box(b, (0, 0.72, -2.52), (1.02, 0.12, 0.06), v.TEAL_DEEP, lod, 0.03)  # rear bumper
    # Fenders over every wheel: teal half-domes.
    for z in AXLES.values():
        for s in (-1, 1):
            v.ell(b, (s * TRACK_X, 0.6, z), (0.15, 0.4, 0.6), v.TEAL, 4.0, 2.4, lod, z_range=(0.0, 1.0))
    # Dash and driver controls (driver = seat_0 at x = -0.72).
    v.box(b, (0, 1.16, 1.5), (0.92, 0.17, 0.1), v.IVORY, lod, 0.03)
    v.box(b, (0, 1.34, 1.5), (0.9, 0.025, 0.08), v.TEAL, lod, 0.01)
    v.rod(b, (-0.72, 1.28, 1.48), (-0.72, 1.42, 1.2), 0.025, v.GRAPHITE, lod)
    b.add_torus(v.P(-0.72, 1.45, 1.17), 0.15, 0.022, v.GRAPHITE, 0, (28, 16, 10)[lod], 6 if lod == 0 else 4, matrix=Matrix.Rotation(math.radians(68), 3, "X"))
    # Windscreen: two posts and a smoked pane.
    for s in (-1, 1):
        v.rod(b, (s * 0.95, 1.38, 1.5), (s * 0.95, 1.78, 1.38), 0.025, v.GRAPHITE, lod)
    v.box(b, (0, 1.6, 1.44), (0.93, 0.19, 0.012), v.GLASS, lod, 0.004, rot_x=-0.3)
    # Foot plates and steps at the wheel gaps.
    for s in (-1, 1):
        v.box(b, (s * 0.99, 0.62, AXLES["m"] + 0.9 - 0.8), (0.08, 0.025, 0.4), v.STEEL, lod, 0.01)
    # Exhaust-free electric drive: a service panel with a teal handle each side.
    if lod < 2:
        for s in (-1, 1):
            v.box(b, (s * 0.97, 1.0, 2.0), (0.012, 0.16, 0.26), v.TEAL_DEEP, lod, 0.004)
            v.box(b, (s * 0.99, 1.0, 1.82), (0.012, 0.03, 0.05), v.STEEL, lod, 0.004)
    return b


def build_bed(lod):
    b = kit.Builder(f"{ASSET_ID}_bed_LOD{lod}")
    v.box(b, (0, DECK_Y, -0.55), (DECK_HALF_X, 0.07, 1.95), v.TEAL_DEEP, lod, 0.02)
    v.box(b, (0, DECK_Y + 0.07, -0.55), (DECK_HALF_X - 0.02, 0.018, 1.93), v.GRAPHITE, lod, 0.008)
    for s in (-1, 1):  # ivory edge trim, low curbs round the cargo bay, tail gate
        v.box(b, (s * DECK_HALF_X, DECK_Y + 0.05, -0.55), (0.03, 0.05, 1.95), v.IVORY, lod, 0.01)
        v.box(b, (s * DECK_HALF_X, DECK_Y + 0.2, -1.7), (0.03, 0.12, 0.75), v.TEAL, lod, 0.01)
    v.box(b, (0, DECK_Y + 0.2, -2.46), (DECK_HALF_X, 0.12, 0.03), v.TEAL, lod, 0.01)
    # Bench rows: pedestal, then four cushions with backs.
    for row, z in enumerate(ROW_Z):
        v.box(b, (0, 0.98, z), (DECK_HALF_X - 0.02, 0.05, 0.22), v.TEAL, lod, 0.012)
        for x in SEAT_X:
            v.box(b, (x, 1.06, z), (0.22, 0.05, 0.2), v.SMOKE, lod, 0.02)
            v.box(b, (x, 1.32, z - 0.2), (0.21, 0.2, 0.035), v.SMOKE, lod, 0.02)
            if lod == 0:
                v.box(b, (x, 1.2, z - 0.18), (0.14, 0.04, 0.012), v.TEAL, lod, 0.004)  # lumbar badge
    # Yellow grab rails: an inverted U each side spanning both rows, cross bars, handles on the seat backs.
    for s in (-1, 1):
        v.rail(b, [(s * 0.97, 0.95, 1.12), (s * 0.97, 1.62, 1.12), (s * 0.97, 1.62, -0.62), (s * 0.97, 0.95, -0.62)], 0.022, v.YELLOW, lod)
    v.rod(b, (-0.97, 1.62, 0.3), (0.97, 1.62, 0.3), 0.02, v.YELLOW, lod)
    v.rod(b, (-0.97, 1.62, -0.62), (0.97, 1.62, -0.62), 0.02, v.YELLOW, lod)
    if lod < 2:
        for row, z in enumerate(ROW_Z):
            v.rod(b, (-0.9, 1.5, z - 0.26), (0.9, 1.5, z - 0.26), 0.014, v.YELLOW, lod, nu=(8, 6, 6)[lod])
    # Puck racks over the tail: two posts, two shelves, pucks on edge.
    for s in (-1, 1):
        x = s * 0.8
        for z in (-1.0, -2.4):
            v.rod(b, (x, DECK_Y + 0.07, z), (x, 1.78, z), 0.03, v.STEEL, lod)
        for y in (1.1, 1.52):
            v.box(b, (x, y - 0.07, -1.7), (0.13, 0.015, 0.74), v.STEEL, lod, 0.006)
        v.rod(b, (x, 1.78, -1.0), (x, 1.78, -2.4), 0.025, v.STEEL, lod)
        for tier, y in enumerate((1.1, 1.52)):
            count = 5 if lod < 2 else 3
            for i in range(count):
                z = -1.22 - i * (1.0 / (count - 1)) * 1.04 if count > 1 else -1.7
                slot = v.IVORY if (i + tier + (1 if s > 0 else 0)) % 2 == 0 else v.TEAL
                v.rod(b, (x - 0.055, y + 0.075, z), (x + 0.055, y + 0.075, z), 0.14, slot, lod, nu=(14, 10, 6)[lod])
    # Beacon mast with a graphite base and cap.
    v.box(b, (0, DECK_Y + 0.1, -2.3), (0.12, 0.04, 0.12), v.GRAPHITE, lod, 0.012)
    v.rod(b, (0, DECK_Y + 0.1, -2.3), (0, 1.72, -2.3), 0.035, v.GRAPHITE, lod)
    v.rod(b, (0, 1.7, -2.3), (0, 1.74, -2.3), 0.07, v.GRAPHITE, lod)
    return b


def build_beacon(lod):
    b = kit.Builder(f"{ASSET_ID}_beacon_LOD{lod}")
    v.ell(b, (0, 1.79, -2.3), (0.085, 0.07, 0.085), v.AMBER, 2.0, 2.0, lod)
    return b


def build_lamps(lod):
    b = kit.Builder(f"{ASSET_ID}_lamps_LOD{lod}")
    for s in (-1, 1):
        v.box(b, (s * 0.7, 1.05, 2.545), (0.16, 0.09, 0.025), v.LENS, lod, 0.02)
        v.box(b, (s * 0.82, 0.95, -2.545), (0.1, 0.05, 0.015), v.AMBER, lod, 0.01)
    return b


def main():
    pivots = {**wheel_pivots(), "beacon_pivot": (0.0, 1.79, -2.3), **seats(), "vault_anchor": (0.0, 1.15, -1.7), "exhaust_anchor": (0.0, 0.6, -2.52)}
    v.build_vehicle(
        ASSET_ID,
        {"chassis": build_chassis, "bed": build_bed, "beacon": build_beacon, "lamps": build_lamps, "wheel": build_wheel},
        pivots,
        ao_distance=0.35,
    )


main()
