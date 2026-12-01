"""Source script: night_cell (Night Cell, M2-W7, art-direction 7.2: battery cabinet with a vertical charge bar).

An ivory cabinet (1.1 x 2.1 x 0.8 m) on a teal plinth with a tall dark charge window down the front, a bolt emblem, vent
louvres, top terminals and an amber DOT status light. The charge bar scales with state of charge.
Game frame: +Z = front (window side), +Y up, +X right, origin = ground point under the cabinet.

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    body        plinth, cabinet, window recess and tick marks, bolt emblem, louvres, terminals
    charge_bar  the bar (pivot charge_pivot at the window floor: scale Y = charge 0..1; runtime: emissive, teal to green)
    lamps       status lights (lens)
Empties: charge_pivot, power_anchor (wireless radius origin), status_anchor.

    blender --background --python assets/models/production/night_cell.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import production_lib as p  # noqa: E402

v = p.v
kit = p.kit

ASSET_ID = "night_cell"
FRONT = 0.4
BAR_BOTTOM = 0.55
BAR_TOP = 1.75


def build_body(lod):
    b = kit.Builder(f"{ASSET_ID}_body_LOD{lod}")
    v.box(b, (0, 0.1, 0), (0.62, 0.1, 0.48), v.TEAL_DEEP, lod, 0.025)  # plinth
    v.box(b, (0, 1.15, 0), (0.55, 0.95, 0.4), v.IVORY, lod, 0.04)  # cabinet
    v.box(b, (0, 2.12, 0), (0.58, 0.03, 0.43), v.TEAL, lod, 0.012)  # roof trim
    v.box(b, (0, 0.3, FRONT + 0.005), (0.55, 0.04, 0.006), v.TEAL, lod, 0.002)
    # Window recess, a graphite backing under the bar, steel frame.
    v.box(b, (0, 1.15, FRONT + 0.004), (0.17, 0.66, 0.006), v.GRAPHITE, lod, 0.002)
    for s in (-1, 1):
        v.box(b, (s * 0.185, 1.15, FRONT + 0.012), (0.014, 0.68, 0.012), v.STEEL, lod, 0.004)
    for t in (BAR_BOTTOM - 0.04, BAR_TOP + 0.04):
        v.box(b, (0, t, FRONT + 0.012), (0.2, 0.014, 0.012), v.STEEL, lod, 0.004)
    if lod < 2:
        for k in range(1, 5):  # charge tick marks
            y = BAR_BOTTOM + (BAR_TOP - BAR_BOTTOM) * k / 5.0
            v.box(b, (-0.235, y, FRONT + 0.008), (0.03, 0.006, 0.006), v.STEEL, 2, 0)
            v.box(b, (0.235, y, FRONT + 0.008), (0.03, 0.006, 0.006), v.STEEL, 2, 0)
        # Bolt emblem (two slanted slabs and a notch) low on the door.
        p.slab(b, (0.0, 0.43, FRONT + 0.006), (0.035, 0.06, 0.004), v.YELLOW, lod, 0.001, roll=0.45)
        p.slab(b, (0.03, 0.37, FRONT + 0.006), (0.03, 0.045, 0.004), v.YELLOW, lod, 0.001, roll=-0.45)
        for i in range(5):  # side louvres
            for s in (-1, 1):
                v.box(b, (s * 0.553, 0.9 + i * 0.12, 0.0), (0.006, 0.03, 0.25), v.GRAPHITE, lod, 0.002)
    for s in (-1, 1):  # top terminals
        v.rod(b, (s * 0.25, 2.15, 0.0), (s * 0.25, 2.27, 0.0), 0.05, v.STEEL, lod, nu=(12, 8, 6)[lod])
        v.rod(b, (s * 0.25, 2.27, 0.0), (s * 0.25, 2.3, 0.0), 0.06, v.TEAL if s > 0 else v.YELLOW, lod, nu=(12, 8, 6)[lod])
    return b


def build_charge_bar(lod):
    b = kit.Builder(f"{ASSET_ID}_charge_bar_LOD{lod}")
    v.box(b, (0, (BAR_BOTTOM + BAR_TOP) / 2.0, FRONT + 0.016), (0.12, (BAR_TOP - BAR_BOTTOM) / 2.0, 0.008), v.TEAL, lod, 0.003)
    return b


def build_lamps(lod):
    b = kit.Builder(f"{ASSET_ID}_lamps_LOD{lod}")
    v.ell(b, (0.4, 1.95, FRONT + 0.01), (0.03, 0.03, 0.012), v.AMBER, 2.0, 2.0, lod)
    v.ell(b, (-0.4, 1.95, FRONT + 0.01), (0.03, 0.03, 0.012), v.LENS, 2.0, 2.0, lod)
    return b


def main():
    pivots = {
        "charge_pivot": (0.0, BAR_BOTTOM, FRONT + 0.016),
        "power_anchor": (0.0, 1.15, 0.0),
        "status_anchor": (0.0, 2.6, 0.0),
    }
    p.build(
        ASSET_ID,
        {"body": build_body, "charge_bar": build_charge_bar, "lamps": build_lamps},
        pivots,
        ao_distance=0.15,
    )


main()
