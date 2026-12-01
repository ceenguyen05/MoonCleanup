"""Source script: tile_sinterer (Tile Sinterer, M2-W7, art-direction 7.2: heavy press with a stamp face; glossy tiles stack).

A squat, heavy hydraulic press: teal plinth, four ivory corner columns, a massive crosshead with two rams and a stamp head
with a relief face, a hot die bed, an input slot at the back and a short stacking rack at the front. 2.4 x 2.6 x 2.8 m.
Game frame: +Z = front (tile stack side), +Y up, +X right, origin = ground point under the die.

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    base    plinth, die bed, columns, crosshead, input slot, tile rack, side cabinet
    head    stamp head + rams (pivot press_pivot: translate Y down 0.35 m; cycle per animation-spec)
    glow    hot die edge strips (runtime: emissive orange, weak, bloom-disciplined)
    lamps   status lights (lens)
Empties: press_pivot, die_anchor (die top centre), input_anchor (feed slot), stack_anchor_0..2 (tile stack bottoms, 0.06 m
pitch per tile), output_anchor, status_anchor.

    blender --background --python assets/models/production/tile_sinterer.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import production_lib as p  # noqa: E402

v = p.v
kit = p.kit

ASSET_ID = "tile_sinterer"
HEAD_Y = 1.75  # stamp head centre at rest


def build_base(lod):
    b = kit.Builder(f"{ASSET_ID}_base_LOD{lod}")
    v.box(b, (0, 0.16, 0.1), (1.2, 0.16, 1.3), v.TEAL_DEEP, lod, 0.035)  # plinth
    v.box(b, (0, 0.55, 0.0), (0.85, 0.23, 0.85), v.IVORY, lod, 0.05)  # die block
    v.box(b, (0, 0.8, 0.0), (0.6, 0.03, 0.6), v.STEEL, lod, 0.012)  # die bed
    v.box(b, (0, 0.835, 0.0), (0.5, 0.005, 0.5), v.GRAPHITE, lod, 0.002)
    for sx in (-1, 1):
        for sz in (-1, 1):
            v.box(b, (sx * 0.98, 1.4, sz * 0.62), (0.13, 1.04, 0.13), v.IVORY, lod, 0.035)  # columns
            v.box(b, (sx * 0.98, 0.45, sz * 0.62), (0.17, 0.3, 0.17), v.TEAL, lod, 0.03)  # column shoes
    v.box(b, (0, 2.5, 0.0), (1.15, 0.2, 0.78), v.IVORY, lod, 0.05)  # crosshead
    v.box(b, (0, 2.72, 0.0), (0.9, 0.03, 0.6), v.TEAL, lod, 0.012)
    v.box(b, (0, 2.3, 0.0), (1.15, 0.02, 0.78), v.STEEL, lod, 0.008)
    # Input slot behind (a steel lip + dark mouth), tile rack in front.
    v.box(b, (0, 0.72, -0.95), (0.4, 0.1, 0.18), v.STEEL, lod, 0.02)
    v.box(b, (0, 0.74, -1.05), (0.34, 0.06, 0.04), v.GRAPHITE, lod, 0.01)
    v.box(b, (0, 0.38, 1.05), (0.6, 0.06, 0.4), v.STEEL, lod, 0.015)  # rack deck
    for s in (-1, 1):
        v.box(b, (s * 0.62, 0.5, 1.05), (0.025, 0.14, 0.4), v.YELLOW, lod, 0.008)  # rack rails
        v.box(b, (s * 0.5, 0.2, 1.3), (0.06, 0.2, 0.06), v.GRAPHITE, lod, 0.01)
    v.box(b, (1.05, 0.8, -0.55), (0.12, 0.4, 0.26), v.IVORY, lod, 0.03)  # side cabinet
    v.box(b, (1.055, 0.95, -0.55), (0.12, 0.1, 0.1), v.GRAPHITE, lod, 0.004)
    return b


def build_head(lod):
    b = kit.Builder(f"{ASSET_ID}_head_LOD{lod}")
    for s in (-1, 1):  # twin rams up into the crosshead
        v.rod(b, (s * 0.4, HEAD_Y + 0.1, 0.0), (s * 0.4, 2.5, 0.0), 0.1, v.STEEL, lod, nu=(16, 10, 6)[lod])
    v.box(b, (0, HEAD_Y, 0.0), (0.62, 0.22, 0.62), v.GRAPHITE, lod, 0.04)  # stamp head
    v.box(b, (0, HEAD_Y - 0.2, 0.0), (0.56, 0.04, 0.56), v.STEEL, lod, 0.012)  # stamp face
    v.box(b, (0, HEAD_Y + 0.23, 0.0), (0.5, 0.025, 0.5), v.TEAL, lod, 0.01)
    if lod == 0:  # relief ribs on the stamp face
        for k in range(-2, 3):
            v.box(b, (k * 0.2, HEAD_Y - 0.25, 0.0), (0.02, 0.012, 0.5), v.GRAPHITE, 2, 0)
            v.box(b, (0, HEAD_Y - 0.25, k * 0.2), (0.5, 0.012, 0.02), v.GRAPHITE, 2, 0)
    return b


def build_glow(lod):
    b = kit.Builder(f"{ASSET_ID}_glow_LOD{lod}")
    for s in (-1, 1):
        v.box(b, (s * 0.605, 0.835, 0.0), (0.008, 0.012, 0.5), v.ORANGE, lod, 0.002)
        v.box(b, (0, 0.835, s * 0.605), (0.5, 0.012, 0.008), v.ORANGE, lod, 0.002)
    return b


def build_lamps(lod):
    b = kit.Builder(f"{ASSET_ID}_lamps_LOD{lod}")
    for k, slot in enumerate((v.LENS, v.AMBER)):
        v.ell(b, (1.12, 0.62 + k * 0.1, -0.55), (0.015, 0.03, 0.03), slot, 2.0, 2.0, lod)
    v.ell(b, (0, 2.8, 0.0), (0.07, 0.05, 0.07), v.AMBER, 2.0, 2.0, lod)
    return b


def main():
    pivots = {
        "press_pivot": (0.0, HEAD_Y, 0.0),
        "die_anchor": (0.0, 0.84, 0.0),
        "input_anchor": (0.0, 0.8, -1.05),
        "stack_anchor_0": (-0.22, 0.41, 1.05),
        "stack_anchor_1": (0.0, 0.41, 1.05),
        "stack_anchor_2": (0.22, 0.41, 1.05),
        "output_anchor": (0.0, 0.41, 1.5),
        "status_anchor": (0.0, 3.0, 0.0),
    }
    p.build(
        ASSET_ID,
        {"base": build_base, "head": build_head, "glow": build_glow, "lamps": build_lamps},
        pivots,
        ao_distance=0.3,
    )


main()
