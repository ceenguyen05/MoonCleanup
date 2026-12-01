"""Source script: roost (Roost robot dock, M2-W4-T04, art-direction 6.2).

A perch-tower dock: a round teal plinth, a slim ivory tower with a perch platform and perch bars, a crown beacon, and a ring
of six round charging pads joined to the tower foot by charge rails. Sandpipers and Plovers dock on the pads; the crown
beacon carries the Roost state light (Roost Brimming = amber slow blink). Game frame: +Z forward, +Y up, +X right,
origin = ground point under the tower.

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    base        plinth, charge ring, charge rails, tower, bands, perch platform and bars, mast, equipment box
    pad         ONE charging pad, modelled at pad_anchor_0 (+Z side of the ring); instanced at every pad_anchor_*
    crown_lamp  beacon dome on the mast (runtime: emissive colour per art-direction 6.3)
    lamps       pad indicator lights and the tower band light (lens; runtime lights them while a robot charges)
Empties: pad_anchor_0..5 (pad tops, clockwise from +Z every 60 degrees), perch_anchor (top of the perch platform),
crown_anchor, status_anchor (for the "Why isn't this working?" chip).

    blender --background --python assets/models/robots/roost.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import robot_lib as r  # noqa: E402

v = r.v
kit = r.kit

ASSET_ID = "roost"
PAD_COUNT = 6
PAD_RING_R = 1.45
PAD_R = 0.4
PAD_TOP_Y = 0.16


def pad_pos(k, y=PAD_TOP_Y, radius=PAD_RING_R):
    a = 2.0 * math.pi * k / PAD_COUNT
    return (radius * math.sin(a), y, radius * math.cos(a))


def build_base(lod):
    b = kit.Builder(f"{ASSET_ID}_base_LOD{lod}")
    nu = (48, 28, 16)[lod]
    v.rod(b, (0, 0.0, 0), (0, 0.1, 0), 2.1, v.TEAL_DEEP, lod, nu=nu)  # plinth
    b.add_torus(v.P(0, 0.1, 0), 1.9, 0.05, v.TEAL, 0, nu, (8, 6, 4)[lod])  # charge ring
    for k in range(PAD_COUNT):  # charge rails: tower foot -> pad inner edge
        a = pad_pos(k, 0.11, 0.55)
        z = pad_pos(k, 0.11, PAD_RING_R - PAD_R)
        v.rod(b, a, z, 0.035, v.GRAPHITE, lod, nu=(8, 6, 5)[lod])
    # Tower: ivory shell with teal bands.
    v.tube(b, [(0, 0.1, 0), (0, 0.5, 0), (0, 2.6, 0)], [0.5, 0.34, 0.2], v.IVORY, lod, caps=(False, False), nu=(32, 20, 12)[lod])
    for y0, y1, rad in ((0.85, 0.97, 0.3), (1.75, 1.87, 0.25)):
        v.rod(b, (0, y0, 0), (0, y1, 0), rad, v.TEAL, lod, nu=(32, 20, 12)[lod])
    # Perch platform, rim and perch bars.
    v.rod(b, (0, 2.6, 0), (0, 2.7, 0), 0.65, v.STEEL, lod, nu=(32, 20, 12)[lod])
    b.add_torus(v.P(0, 2.7, 0), 0.65, 0.03, v.TEAL, 0, (32, 20, 12)[lod], (8, 6, 4)[lod])
    for ax in ((1, 0), (0, 1)):
        v.rod(b, (-0.9 * ax[0], 2.8, -0.9 * ax[1]), (0.9 * ax[0], 2.8, 0.9 * ax[1]), 0.04, v.STEEL, lod, nu=(10, 8, 6)[lod])
        for s in (-1, 1):
            v.rod(
                b,
                (0.78 * s * ax[0], 2.8, 0.78 * s * ax[1]),
                (0.9 * s * ax[0], 2.8, 0.9 * s * ax[1]),
                0.045,
                v.YELLOW,
                lod,
                (True, True),
                1,
                nu=(10, 8, 6)[lod],
            )
    # Mast and beacon cap.
    v.rod(b, (0, 2.7, 0), (0, 3.1, 0), 0.05, v.GRAPHITE, lod, nu=(12, 8, 6)[lod])
    v.ell(b, (0, 3.1, 0), (0.14, 0.04, 0.14), v.TEAL_DEEP, 2.0, 2.0, lod)
    # Equipment box on the tower foot.
    v.box(b, (0.42, 0.7, 0), (0.14, 0.3, 0.22), v.GRAPHITE, lod, 0.02)
    v.box(b, (0.565, 0.7, 0), (0.01, 0.22, 0.16), v.TEAL, lod, 0.004)
    return b


def build_pad(lod):
    b = kit.Builder(f"{ASSET_ID}_pad_LOD{lod}")
    cx, cz = 0.0, PAD_RING_R
    nu = (28, 18, 12)[lod]
    v.rod(b, (cx, 0.1, cz), (cx, 0.13, cz), PAD_R + 0.02, v.STEEL, lod, nu=nu)
    v.rod(b, (cx, 0.13, cz), (cx, PAD_TOP_Y - 0.015, cz), PAD_R - 0.03, v.GRAPHITE, lod, nu=nu)
    v.ell(b, (cx, PAD_TOP_Y - 0.012, cz), (0.1, 0.014, 0.1), v.TEAL, 2.0, 2.0, lod)  # contact stud
    return b


def build_crown_lamp(lod):
    b = kit.Builder(f"{ASSET_ID}_crown_lamp_LOD{lod}")
    v.ell(b, (0, 3.18, 0), (0.12, 0.1, 0.12), v.LENS, 2.0, 2.0, lod)
    return b


def build_lamps(lod):
    b = kit.Builder(f"{ASSET_ID}_lamps_LOD{lod}")
    for k in range(PAD_COUNT):
        x, y, z = pad_pos(k, 0.115, PAD_RING_R - PAD_R - 0.1)
        v.ell(b, (x, y, z), (0.06, 0.012, 0.06), v.LENS, 2.0, 2.0, lod)
    b.add_torus(v.P(0, 2.2, 0), 0.215, 0.02, v.LENS, 0, (24, 16, 10)[lod], (6, 5, 4)[lod])
    return b


def main():
    pivots = {f"pad_anchor_{k}": pad_pos(k) for k in range(PAD_COUNT)}
    pivots.update(
        {
            "perch_anchor": (0.0, 2.73, 0.0),
            "crown_anchor": (0.0, 3.18, 0.0),
            "status_anchor": (0.0, 3.5, 0.0),
        }
    )
    pieces = {"base": build_base, "pad": build_pad, "crown_lamp": build_crown_lamp, "lamps": build_lamps}
    r.build(ASSET_ID, pieces, pivots, ao_distance=0.3)


main()
