"""Source script: sandpiper (Sandpiper robot, M2-W4-T04, art-direction 6.2).

Pill body on two thin backward-knee legs with three-toed feet, a head on a short neck with a single teal sensor slit (no eyes)
and a brush beak that pecks/sweeps the ground, a crown state light on the back, a crop pouch under the chest that fills with
dust. 0.45 m tall, ivory shell, teal joints, graphite legs. Game frame: +Z forward, +Y up, +X right, origin = ground point.

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    body        pill shell, belly stripe, back plate, tail, hip joints, neck base, crown ring
    head        neck and head, sensor slit, beak mount (pitch about X at head_pivot to peck)
    beak        brush arm + brush head (pivot beak_pivot, child of head_pivot: sweep about X)
    crown_lamp  state light dome (runtime: emissive colour per art-direction 6.3)
    crop_fill   dust crop pouch (pivot crop_fill_pivot: scale Y = fill, hidden at 0)
    thigh       ONE thigh + knee joint, modelled at leg_pivot_l; instanced at every leg_pivot_*
    shin        ONE shin + ankle + foot, modelled at knee_pivot_l; instanced at every knee_pivot_* (child of its leg pivot)
Empties: leg_pivot_l/r (hips, rotate X), knee_pivot_l/r, head_pivot, beak_pivot, crop_fill_pivot, crown_anchor,
sensor_anchor, dust_anchor (ground in front of the brush), charge_anchor (belly contact for the Roost pad).

    blender --background --python assets/models/robots/sandpiper.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import robot_lib as r  # noqa: E402

v = r.v
kit = r.kit

ASSET_ID = "sandpiper"
LEG_X = 0.07


def hip(s):
    return (s * LEG_X, 0.21, 0.0)


def knee(s):
    return (s * LEG_X, 0.11, -0.07)


def ankle(s):
    return (s * LEG_X, 0.024, 0.03)


def build_body(lod):
    b = kit.Builder(f"{ASSET_ID}_body_LOD{lod}")
    v.ell(b, (0, 0.27, 0), (0.1, 0.085, 0.17), v.IVORY, 2.4, 2.4, lod)
    v.ell(b, (0, 0.215, 0.0), (0.085, 0.03, 0.15), v.TEAL_DEEP, 2.6, 2.4, lod)  # belly stripe
    v.ell(b, (0, 0.335, -0.03), (0.07, 0.014, 0.12), v.TEAL, 4.0, 3.0, lod)  # back plate
    v.ell(b, (0, 0.28, -0.2), (0.04, 0.025, 0.07), v.IVORY, 2.4, 2.4, lod)  # tail
    v.ell(b, (0, 0.33, 0.12), (0.05, 0.05, 0.05), v.TEAL_DEEP, 2.0, 2.0, lod)  # neck base
    for s in (-1, 1):  # hip joints
        v.ell(b, hip(s), (0.03, 0.03, 0.03), v.TEAL, 2.0, 2.0, lod)
    v.ell(b, (0, 0.357, -0.04), (0.038, 0.008, 0.038), v.GRAPHITE, 2.0, 2.0, lod)  # crown ring
    return b


def build_head(lod):
    b = kit.Builder(f"{ASSET_ID}_head_LOD{lod}")
    r.limb(b, [(0, 0.34, 0.13), (0, 0.38, 0.17)], [0.03, 0.035], v.TEAL_DEEP, lod)
    v.ell(b, (0, 0.39, 0.17), (0.052, 0.05, 0.07), v.IVORY, 2.2, 2.2, lod)
    v.box(b, (0, 0.395, 0.236), (0.036, 0.007, 0.012), v.TEAL, lod, 0.003)  # sensor slit
    v.ell(b, (0, 0.37, 0.215), (0.02, 0.02, 0.02), v.TEAL, 2.0, 2.0, lod)  # beak mount
    return b


def build_beak(lod):
    b = kit.Builder(f"{ASSET_ID}_beak_LOD{lod}")
    r.limb(b, [(0, 0.37, 0.215), (0, 0.30, 0.32)], [0.011, 0.011], v.GRAPHITE, lod)
    r.brush(b, (0, 0.285, 0.335), (0.045, 0.012, 0.022), lod)
    return b


def build_crown_lamp(lod):
    b = kit.Builder(f"{ASSET_ID}_crown_lamp_LOD{lod}")
    v.ell(b, (0, 0.365, -0.04), (0.03, 0.02, 0.03), v.LENS, 2.0, 2.0, lod)
    return b


def build_crop_fill(lod):
    b = kit.Builder(f"{ASSET_ID}_crop_fill_LOD{lod}")
    v.ell(b, (0, 0.2, 0.07), (0.07, 0.05, 0.09), v.DUST, 2.2, 2.2, lod)
    return b


def build_thigh(lod):
    b = kit.Builder(f"{ASSET_ID}_thigh_LOD{lod}")
    r.limb(b, [hip(-1), knee(-1)], [0.016, 0.013], v.GRAPHITE, lod)
    v.ell(b, knee(-1), (0.02, 0.02, 0.02), v.TEAL, 2.0, 2.0, lod)
    return b


def build_shin(lod):
    b = kit.Builder(f"{ASSET_ID}_shin_LOD{lod}")
    r.limb(b, [knee(-1), ankle(-1)], [0.012, 0.009], v.GRAPHITE, lod)
    v.ell(b, ankle(-1), (0.014, 0.014, 0.014), v.TEAL, 2.0, 2.0, lod)
    r.foot(b, ankle(-1), 0.05, 0.022, 0.006, v.GRAPHITE, lod)
    return b


def main():
    pivots = {
        "leg_pivot_l": hip(-1),
        "leg_pivot_r": hip(1),
        "knee_pivot_l": knee(-1),
        "knee_pivot_r": knee(1),
        "head_pivot": (0.0, 0.34, 0.13),
        "beak_pivot": (0.0, 0.37, 0.215),
        "crop_fill_pivot": (0.0, 0.2, 0.07),
        "crown_anchor": (0.0, 0.39, -0.04),
        "sensor_anchor": (0.0, 0.395, 0.24),
        "dust_anchor": (0.0, 0.0, 0.34),
        "charge_anchor": (0.0, 0.185, 0.0),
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
    r.build(ASSET_ID, pieces, pivots, ao_distance=0.06)


main()
