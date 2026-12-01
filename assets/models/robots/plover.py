"""Source script: plover (Plover robot, M2-W4-T04, art-direction 6.2).

Plumper body than the Sandpiper on sturdier backward-knee legs, a graphite neck band (the plover collar) and TWO brush beaks.
0.7 m tall; faster, steadier trot. Ivory shell, teal joints, graphite legs, single teal sensor slit, crown state light, crop
pouch. Game frame: +Z forward, +Y up, +X right, origin = ground point.

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    body        plump shell, belly stripe, back plate, tail, hip joints, neck base, graphite collar, crown ring
    head        neck and head, sensor slit, beak mounts (pitch about X at head_pivot to peck)
    beak        ONE brush beak, modelled at beak_pivot_l; instanced at beak_pivot_l/r (child of head_pivot)
    crown_lamp  state light dome (runtime: emissive colour per art-direction 6.3)
    crop_fill   dust crop pouch (pivot crop_fill_pivot: scale Y = fill, hidden at 0)
    thigh       ONE thigh + knee joint, modelled at leg_pivot_l; instanced at every leg_pivot_*
    shin        ONE shin + ankle + foot, modelled at knee_pivot_l; instanced at every knee_pivot_* (child of its leg pivot)
Empties: leg_pivot_l/r, knee_pivot_l/r, head_pivot, beak_pivot_l/r, crop_fill_pivot, crown_anchor, sensor_anchor,
dust_anchor (ground between the two brushes), charge_anchor.

    blender --background --python assets/models/robots/plover.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import robot_lib as r  # noqa: E402

v = r.v
kit = r.kit

ASSET_ID = "plover"
LEG_X = 0.11


def hip(s):
    return (s * LEG_X, 0.34, 0.0)


def knee(s):
    return (s * LEG_X, 0.19, -0.12)


def ankle(s):
    return (s * LEG_X, 0.035, 0.04)


def beak_at(s):
    return (s * 0.045, 0.60, 0.37)


def build_body(lod):
    b = kit.Builder(f"{ASSET_ID}_body_LOD{lod}")
    v.ell(b, (0, 0.44, 0), (0.19, 0.15, 0.26), v.IVORY, 2.4, 2.4, lod)
    v.ell(b, (0, 0.36, 0.0), (0.16, 0.05, 0.23), v.TEAL_DEEP, 2.6, 2.4, lod)  # belly stripe
    v.ell(b, (0, 0.575, -0.05), (0.12, 0.02, 0.18), v.TEAL, 4.0, 3.0, lod)  # back plate
    v.ell(b, (0, 0.45, -0.3), (0.06, 0.04, 0.1), v.IVORY, 2.4, 2.4, lod)  # tail
    v.ell(b, (0, 0.5, 0.18), (0.09, 0.09, 0.09), v.TEAL_DEEP, 2.0, 2.0, lod)  # neck base
    v.ell(b, (0, 0.53, 0.2), (0.12, 0.035, 0.11), v.GRAPHITE, 2.6, 2.6, lod)  # plover collar
    for s in (-1, 1):  # hip joints
        v.ell(b, hip(s), (0.045, 0.045, 0.045), v.TEAL, 2.0, 2.0, lod)
    v.ell(b, (0, 0.587, -0.1), (0.055, 0.01, 0.055), v.GRAPHITE, 2.0, 2.0, lod)  # crown ring
    return b


def build_head(lod):
    b = kit.Builder(f"{ASSET_ID}_head_LOD{lod}")
    r.limb(b, [(0, 0.52, 0.2), (0, 0.6, 0.26)], [0.06, 0.065], v.IVORY, lod)
    v.ell(b, (0, 0.62, 0.29), (0.085, 0.08, 0.1), v.IVORY, 2.2, 2.2, lod)
    v.box(b, (0, 0.63, 0.385), (0.06, 0.011, 0.015), v.TEAL, lod, 0.004)  # sensor slit
    for s in (-1, 1):  # beak mounts
        v.ell(b, beak_at(s), (0.024, 0.024, 0.024), v.TEAL, 2.0, 2.0, lod)
    return b


def build_beak(lod):
    b = kit.Builder(f"{ASSET_ID}_beak_LOD{lod}")
    bx, by, bz = beak_at(-1)
    r.limb(b, [(bx, by, bz), (bx, 0.50, 0.50)], [0.014, 0.014], v.GRAPHITE, lod)
    r.brush(b, (bx, 0.485, 0.52), (0.04, 0.014, 0.03), lod)
    return b


def build_crown_lamp(lod):
    b = kit.Builder(f"{ASSET_ID}_crown_lamp_LOD{lod}")
    v.ell(b, (0, 0.6, -0.1), (0.045, 0.03, 0.045), v.LENS, 2.0, 2.0, lod)
    return b


def build_crop_fill(lod):
    b = kit.Builder(f"{ASSET_ID}_crop_fill_LOD{lod}")
    v.ell(b, (0, 0.34, 0.12), (0.13, 0.07, 0.15), v.DUST, 2.2, 2.2, lod)
    return b


def build_thigh(lod):
    b = kit.Builder(f"{ASSET_ID}_thigh_LOD{lod}")
    r.limb(b, [hip(-1), knee(-1)], [0.024, 0.019], v.GRAPHITE, lod)
    v.ell(b, knee(-1), (0.03, 0.03, 0.03), v.TEAL, 2.0, 2.0, lod)
    return b


def build_shin(lod):
    b = kit.Builder(f"{ASSET_ID}_shin_LOD{lod}")
    r.limb(b, [knee(-1), ankle(-1)], [0.019, 0.014], v.GRAPHITE, lod)
    v.ell(b, ankle(-1), (0.021, 0.021, 0.021), v.TEAL, 2.0, 2.0, lod)
    r.foot(b, ankle(-1), 0.08, 0.035, 0.009, v.GRAPHITE, lod)
    return b


def main():
    pivots = {
        "leg_pivot_l": hip(-1),
        "leg_pivot_r": hip(1),
        "knee_pivot_l": knee(-1),
        "knee_pivot_r": knee(1),
        "head_pivot": (0.0, 0.52, 0.2),
        "beak_pivot_l": beak_at(-1),
        "beak_pivot_r": beak_at(1),
        "crop_fill_pivot": (0.0, 0.31, 0.12),
        "crown_anchor": (0.0, 0.64, -0.1),
        "sensor_anchor": (0.0, 0.63, 0.4),
        "dust_anchor": (0.0, 0.0, 0.55),
        "charge_anchor": (0.0, 0.29, 0.0),
    }
    pieces = {
        "body": build_body,
        "head": build_head,
        "beak": build_beak,
        "crown_lamp": build_crown_lamp,
        "crop_fill": build_crop_fill,
        "thigh": build_thigh,
        "shin": build_shin,
    }
    r.build(ASSET_ID, pieces, pivots, ao_distance=0.1)


main()
