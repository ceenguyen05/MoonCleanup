"""Source script: nest (Nest bale catcher, M2-W5-T01, art-direction 6.2).

A bowl-shaped catcher building: an ivory bowl 3.8 m across on a pillar and three struts, a teal rim with rubber bumpers, a
smoked liner, a heap of dust bales that grows with the fill (pivot scale Y), a ring of rim lights and a status post with the
crown state light. Albatross hop in and drop their Bale into the bowl. Game frame: +Z forward, +Y up, +X right,
origin = ground point under the pillar.

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    base        plinth, pillar, three struts, status post
    bowl        outer shell, inner liner, rim ring, rubber bumpers
    fill        bale heap (pivot fill_pivot: scale Y = fill 0..1, hidden at 0; sits under the liner when low)
    lamps       rim light ring (lens)
    crown_lamp  state light dome on the status post (runtime: emissive colour)
Empties: catch_anchor (above the bowl centre: where a Bale lands), fill_pivot (bowl floor), crown_anchor, status_anchor.

    blender --background --python assets/models/robots/nest.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import robot_lib as r  # noqa: E402

v = r.v
kit = r.kit

ASSET_ID = "nest"
R_OUT = 1.9
R_IN = 1.84
RIM_Y = 1.1
FLOOR_Y = 0.35  # inner liner floor
OUT_FLOOR_Y = 0.27  # outer shell bottom
DEPTH = RIM_Y - FLOOR_Y
HEAP_R = 1.5


def liner_y(rad):
    return FLOOR_Y + DEPTH * (rad / R_IN) ** 2


def build_base(lod):
    b = kit.Builder(f"{ASSET_ID}_base_LOD{lod}")
    nu = (40, 24, 14)[lod]
    v.rod(b, (0, 0.0, 0), (0, 0.12, 0), 1.1, v.TEAL_DEEP, lod, nu=nu)
    v.tube(b, [(0, 0.12, 0), (0, 0.3, 0), (0, 0.5, 0)], [0.5, 0.42, 0.4], v.IVORY, lod, caps=(False, False), nu=(28, 18, 12)[lod])
    v.rod(b, (0, 0.2, 0), (0, 0.26, 0), 0.52, v.TEAL, lod, nu=(28, 18, 12)[lod])
    for k in range(3):  # struts to the underside of the bowl
        a = 2.0 * math.pi * k / 3.0
        s, c = math.sin(a), math.cos(a)
        v.rod(b, (0.45 * s, 0.3, 0.45 * c), (1.55 * s, 0.78, 1.55 * c), 0.07, v.STEEL, lod, (True, True), 1, nu=(10, 8, 6)[lod])
    v.rod(b, (0, 1.1, -R_OUT), (0, 1.9, -R_OUT), 0.05, v.STEEL, lod, nu=(12, 8, 6)[lod])  # status post
    v.ell(b, (0, 1.1, -R_OUT), (0.09, 0.09, 0.09), v.TEAL, 2.0, 2.0, lod)
    return b


def build_bowl(lod):
    b = kit.Builder(f"{ASSET_ID}_bowl_LOD{lod}")
    nu, nv = ((48, 12), (24, 6), (14, 4))[lod]

    def outer(u, w):
        th, rad = 2.0 * math.pi * u, R_OUT * w
        return v.P(rad * math.sin(th), OUT_FLOOR_Y + (RIM_Y - OUT_FLOOR_Y) * w * w, rad * math.cos(th))

    def inner(u, w):
        th, rad = 2.0 * math.pi * u, R_IN * w
        return v.P(rad * math.sin(th), liner_y(rad), rad * math.cos(th))

    b.add_patch(outer, nu, nv, v.IVORY, (0, 0, -1))
    b.add_patch(inner, nu, nv, v.SMOKE, (0, 0, 1))
    b.add_torus(v.P(0, RIM_Y, 0), R_OUT - 0.03, 0.07, v.IVORY, 0, nu, (8, 6, 4)[lod])
    b.add_torus(v.P(0, RIM_Y + 0.03, 0), R_OUT - 0.1, 0.03, v.TEAL, 0, nu, (6, 5, 4)[lod])
    count = (8, 8, 4)[lod]
    for k in range(count):  # rubber bumpers on the rim
        a = 2.0 * math.pi * (k + 0.5) / count
        v.ell(b, ((R_OUT - 0.03) * math.sin(a), RIM_Y + 0.02, (R_OUT - 0.03) * math.cos(a)), (0.16, 0.1, 0.16), v.RUBBER, 2.0, 2.0, lod)
    return b


def build_fill(lod):
    b = kit.Builder(f"{ASSET_ID}_fill_LOD{lod}")
    nu, nv = ((32, 8), (16, 5), (10, 3))[lod]

    def heap(u, w):
        th, rad = 2.0 * math.pi * u, HEAP_R * w
        return v.P(rad * math.sin(th), FLOOR_Y + 0.1 + 0.55 * (1.0 - w * w), rad * math.cos(th))

    b.add_patch(heap, nu, nv, v.DUST, (0, 0, 1))
    return b


def build_lamps(lod):
    b = kit.Builder(f"{ASSET_ID}_lamps_LOD{lod}")
    count = (8, 8, 4)[lod]
    rad = R_IN - 0.3
    for k in range(count):
        a = 2.0 * math.pi * k / count
        v.ell(b, (rad * math.sin(a), liner_y(rad) + 0.012, rad * math.cos(a)), (0.07, 0.02, 0.07), v.LENS, 2.0, 2.0, lod)
    return b


def build_crown_lamp(lod):
    b = kit.Builder(f"{ASSET_ID}_crown_lamp_LOD{lod}")
    v.ell(b, (0, 2.0, -R_OUT), (0.12, 0.09, 0.12), v.LENS, 2.0, 2.0, lod)
    return b


def main():
    pivots = {
        "catch_anchor": (0.0, RIM_Y + 0.05, 0.0),
        "fill_pivot": (0.0, FLOOR_Y, 0.0),
        "crown_anchor": (0.0, 2.0, -R_OUT),
        "status_anchor": (0.0, 2.35, -R_OUT),
    }
    pieces = {
        "base": build_base,
        "bowl": build_bowl,
        "fill": build_fill,
        "lamps": build_lamps,
        "crown_lamp": build_crown_lamp,
    }
    r.build(ASSET_ID, pieces, pivots, ao_distance=0.35)


main()
