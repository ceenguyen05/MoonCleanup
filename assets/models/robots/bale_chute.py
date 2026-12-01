"""Source script: bale_chute (Bale Chute, the Receiving Gate bale face, M2-W5-T01, art-direction 6.2/7).

A sloped bale slide: a teal frame with ivory side walls and yellow top lips on a gate back plate, a roller bed (three
rollers), guide arms flaring the mouth, a hanging rubber flap over the gate opening, status lights in the walls and a crown
state light on the back plate. Albatross drop Bales into the mouth; the slide runs down and back (-Z) into the gate.
Game frame: +Z = open mouth side (outside), +Y up, +X right, origin = ground point under the slide middle.

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    chute       back plate, port frame, slide plate, side walls, lips, legs, braces, guide arms
    flap        rubber flap + hinge bar (pivot flap_pivot: rotate about X, swings up and back as a Bale passes)
    roller      ONE roller, modelled at roller_pivot_0; instanced at every roller_pivot_* (spin about X)
    crown_lamp  state light dome on the back plate (runtime: emissive colour)
    lamps       wall status lights (lens)
Empties: roller_pivot_0..2, flap_pivot, intake_anchor (mouth centre, Bale drop point), output_anchor (gate opening),
crown_anchor, status_anchor.

    blender --background --python assets/models/robots/bale_chute.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import robot_lib as r  # noqa: E402

v = r.v
kit = r.kit

ASSET_ID = "bale_chute"
SLIDE_C = (0.0, 1.4, 0.1)
SLOPE = math.atan2(1.0, 1.6)  # rise toward +Z
S, C = math.sin(SLOPE), math.cos(SLOPE)
HALF_LEN = 0.943
WALL_X = 0.73
ROLLER_Z = (0.6, 0.1, -0.4)
BACK_Z = -0.88


def slide_y(z):
    return SLIDE_C[1] + (z - SLIDE_C[2]) * math.tan(SLOPE)


def on_slide(t, off=0.0, x=0.0):
    """Point `t` metres along the slide from its centre (+ toward the mouth), `off` metres along the up normal."""
    return (x, SLIDE_C[1] + t * S + off * C, SLIDE_C[2] + t * C - off * S)


def roller_pos(k):
    return (0.0, slide_y(ROLLER_Z[k]) + 0.105, ROLLER_Z[k])


def build_chute(lod):
    b = kit.Builder(f"{ASSET_ID}_chute_LOD{lod}")
    # Gate back plate, port frame and opening.
    v.box(b, (0, 1.05, BACK_Z), (0.95, 1.05, 0.06), v.TEAL_DEEP, lod, 0.02)
    v.box(b, (0, 1.0, BACK_Z + 0.07), (0.74, 0.3, 0.02), v.IVORY, lod, 0.01)
    v.box(b, (0, 0.98, BACK_Z + 0.085), (0.62, 0.22, 0.01), v.GRAPHITE, lod, 0.004)
    # Slide plate and side walls (tilted about X by the slope; rot_x negative raises +Z).
    v.box(b, SLIDE_C, (0.7, 0.03, HALF_LEN), v.STEEL, lod, 0.01, rot_x=-SLOPE)
    for s in (-1, 1):
        v.box(b, on_slide(0.0, 0.16, s * WALL_X), (0.03, 0.16, HALF_LEN), v.IVORY, lod, 0.01, rot_x=-SLOPE)
        a = on_slide(-HALF_LEN, 0.33, s * WALL_X)
        c = on_slide(HALF_LEN, 0.33, s * WALL_X)
        v.rod(b, a, c, 0.025, v.YELLOW, lod, (True, True), 1, nu=(10, 8, 6)[lod])  # top lip
        # Guide arm flaring the mouth outward.
        m = on_slide(HALF_LEN, 0.3, s * WALL_X)
        v.rod(b, m, (s * 1.12, m[1] + 0.17, m[2] + 0.3), 0.025, v.YELLOW, lod, (True, True), 1, nu=(10, 8, 6)[lod])
    # Legs, feet and braces.
    for s in (-1, 1):
        for z in (0.8, 0.0):
            top = slide_y(z) - 0.04
            v.box(b, (s * 0.65, top / 2.0, z), (0.06, top / 2.0, 0.06), v.TEAL, lod, 0.012)
            v.box(b, (s * 0.65, 0.03, z), (0.1, 0.03, 0.12), v.GRAPHITE, lod, 0.01)
    v.rod(b, (-0.65, 0.5, 0.8), (0.65, 0.5, 0.8), 0.025, v.GRAPHITE, lod, nu=(8, 6, 5)[lod])
    v.rod(b, (-0.65, 0.4, 0.0), (0.65, 0.4, 0.0), 0.025, v.GRAPHITE, lod, nu=(8, 6, 5)[lod])
    if lod < 2:
        v.box(b, (0, 0.03, BACK_Z), (1.0, 0.03, 0.12), v.GRAPHITE, lod, 0.01)
        v.rod(b, (0, 2.1, BACK_Z), (0, 2.2, BACK_Z), 0.04, v.STEEL, lod, nu=(10, 8, 6)[lod])  # crown post
    return b


def build_flap(lod):
    b = kit.Builder(f"{ASSET_ID}_flap_LOD{lod}")
    v.rod(b, (-0.62, 1.22, -0.77), (0.62, 1.22, -0.77), 0.02, v.STEEL, lod, nu=(10, 8, 6)[lod])
    v.box(b, (0, 1.0, -0.77), (0.6, 0.22, 0.012), v.RUBBER, lod, 0.004)
    if lod < 2:
        v.box(b, (0, 1.19, -0.77), (0.6, 0.03, 0.02), v.GRAPHITE, lod, 0.005)
    return b


def build_roller(lod):
    b = kit.Builder(f"{ASSET_ID}_roller_LOD{lod}")
    x, y, z = roller_pos(0)
    v.rod(b, (-0.62, y, z), (0.62, y, z), 0.06, v.GRAPHITE, lod, nu=(14, 10, 6)[lod])
    for s in (-1, 1):
        v.rod(b, (s * 0.62, y, z), (s * 0.7, y, z), 0.03, v.STEEL, lod, nu=(10, 8, 6)[lod])
    if lod == 0:
        for k in range(6):  # grip ribs
            xk = -0.5 + k * 0.2
            v.rod(b, (xk, y, z), (xk + 0.02, y, z), 0.066, v.RUBBER, lod, nu=14)
    return b


def build_crown_lamp(lod):
    b = kit.Builder(f"{ASSET_ID}_crown_lamp_LOD{lod}")
    v.ell(b, (0, 2.25, BACK_Z), (0.12, 0.09, 0.12), v.LENS, 2.0, 2.0, lod)
    return b


def build_lamps(lod):
    b = kit.Builder(f"{ASSET_ID}_lamps_LOD{lod}")
    for s in (-1, 1):
        for t in (-0.4, 0.3):
            v.box(b, on_slide(t, 0.16, s * (WALL_X + 0.03)), (0.012, 0.05, 0.2), v.LENS, lod, 0.004, rot_x=-SLOPE)
    return b


def main():
    pivots = {f"roller_pivot_{k}": roller_pos(k) for k in range(3)}
    pivots.update(
        {
            "flap_pivot": (0.0, 1.22, -0.77),
            "intake_anchor": (0.0, 1.95, 0.9),
            "output_anchor": (0.0, 0.98, -0.75),
            "crown_anchor": (0.0, 2.25, BACK_Z),
            "status_anchor": (0.0, 2.6, BACK_Z),
        }
    )
    pieces = {
        "chute": build_chute,
        "flap": build_flap,
        "roller": build_roller,
        "crown_lamp": build_crown_lamp,
        "lamps": build_lamps,
    }
    r.build(ASSET_ID, pieces, pivots, ao_distance=0.25)


main()
