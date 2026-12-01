"""Source script: cargo_kit (the goods that ride the Glide Rails, M2-W6/W7, art-direction 7.2).

Four small instanced templates, each centred on its own pivot (x offsets keep the AO bake apart; the client bakes every mesh
relative to its pivot and instances it thousands of times, so triangle counts stay tiny and readable from 10 m):
    dust_puck   hockey-puck brick, dark regolith body with a teal Brightside stamp disc and a steel rim band (0.5 m, 0.16 m)
    bale        strapped 0.7 m cube of baled dust with yellow straps and a steel tag
    sinter_tile glossy square tile 0.5 x 0.05 x 0.5 m: graphite face, teal border, ivory corner chips (runtime: gloss material)
    bead_sack   ivory sack with a tied neck (0.4 m); bead_glints are the glass beads at its mouth (runtime: lens glint)
Meshes: dust_puck, bale, sinter_tile, bead_sack, bead_glints (each <piece>_LOD0..2).
Empties: dust_puck_pivot, bale_pivot, sinter_tile_pivot, bead_sack_pivot (object bottom centre).

    blender --background --python assets/models/production/cargo_kit.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import production_lib as p  # noqa: E402

v = p.v
kit = p.kit

ASSET_ID = "cargo_kit"
X = {"dust_puck": 0.0, "bale": 1.5, "sinter_tile": 3.0, "bead_sack": 4.5}


def build_dust_puck(lod):
    b = kit.Builder(f"{ASSET_ID}_dust_puck_LOD{lod}")
    x = X["dust_puck"]
    nu = (28, 16, 10)[lod]
    v.tube(b, [(x, 0.0, 0.0), (x, 0.065, 0.0), (x, 0.13, 0.0)], [0.235, 0.25, 0.235], v.DUST, lod, (False, False), nu=nu)
    v.rod(b, (x, 0.05, 0.0), (x, 0.09, 0.0), 0.256, v.STEEL, lod, nu=nu)  # rim band
    v.rod(b, (x, 0.13, 0.0), (x, 0.145, 0.0), 0.17, v.TEAL, lod, nu=nu)  # stamp disc
    if lod == 0:
        v.rod(b, (x, 0.145, 0.0), (x, 0.15, 0.0), 0.1, v.IVORY, lod, nu=nu)
    return b


def build_bale(lod):
    b = kit.Builder(f"{ASSET_ID}_bale_LOD{lod}")
    x = X["bale"]
    v.box(b, (x, 0.35, 0.0), (0.35, 0.35, 0.35), v.DUST, lod, 0.035)
    for dx in (-0.17, 0.17):  # straps wrap the sides and the top
        v.box(b, (x + dx, 0.35, 0.0), (0.03, 0.362, 0.362), v.YELLOW, lod if lod < 2 else 2, 0.006)
    v.box(b, (x, 0.35, 0.0), (0.362, 0.03, 0.362), v.YELLOW, lod, 0.006)
    if lod < 2:
        v.box(b, (x + 0.17, 0.71, 0.0), (0.05, 0.012, 0.035), v.STEEL, lod, 0.004)
    return b


def build_sinter_tile(lod):
    b = kit.Builder(f"{ASSET_ID}_sinter_tile_LOD{lod}")
    x = X["sinter_tile"]
    v.box(b, (x, 0.025, 0.0), (0.25, 0.025, 0.25), v.TEAL_DEEP, lod, 0.012)
    v.box(b, (x, 0.05, 0.0), (0.22, 0.004, 0.22), v.GRAPHITE, lod, 0.002)
    if lod < 2:
        for sx in (-1, 1):
            for sz in (-1, 1):
                v.box(b, (x + sx * 0.2, 0.052, sz * 0.2), (0.025, 0.003, 0.025), v.IVORY, lod, 0.001)
    return b


def build_bead_sack(lod):
    b = kit.Builder(f"{ASSET_ID}_bead_sack_LOD{lod}")
    x = X["bead_sack"]
    v.ell(b, (x, 0.2, 0.0), (0.22, 0.2, 0.18), v.IVORY, 2.4, 2.2, lod)
    v.tube(b, [(x, 0.38, 0.0), (x, 0.43, 0.0), (x, 0.5, 0.0)], [0.1, 0.045, 0.07], v.IVORY, lod, (False, True), nu=(10, 8, 6)[lod])
    v.rod(b, (x, 0.42, 0.0), (x, 0.45, 0.0), 0.058, v.TEAL, lod, nu=(10, 8, 6)[lod])  # tie
    return b


def build_bead_glints(lod):
    b = kit.Builder(f"{ASSET_ID}_bead_glints_LOD{lod}")
    x = X["bead_sack"]
    spots = [(0.0, 0.52, 0.0), (0.05, 0.5, 0.04), (-0.05, 0.505, -0.03), (0.03, 0.49, -0.06)]
    for sx, sy, sz in spots[: (4, 3, 2)[lod]]:
        v.ell(b, (x + sx, sy, sz), (0.022, 0.022, 0.022), v.LENS, 2.0, 2.0, 2)
    return b


def main():
    pivots = {f"{k}_pivot": (x, 0.0, 0.0) for k, x in X.items()}
    pieces = {
        "dust_puck": build_dust_puck,
        "bale": build_bale,
        "sinter_tile": build_sinter_tile,
        "bead_sack": build_bead_sack,
        "bead_glints": build_bead_glints,
    }
    p.build(ASSET_ID, pieces, pivots, ao_distance=0.1)


main()
