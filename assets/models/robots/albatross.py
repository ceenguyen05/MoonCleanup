"""Source script: albatross (Albatross robot, M2-W5-T01/T05 model, art-direction 6.2).

A 1.2 m ivory spindle body with a teal sensor slit, long narrow solar-panel wings (3.2 m span, two hinged sections per
side), four telescoping landing legs, a belly claw that carries a strapped 20 kg Bale, cold-gas puff nozzles (belly + aft +
four attitude nozzles) and a crown state light on a short mast. No gliding in vacuum: the runtime folds the wings for the
hop and unfolds them as panels on landing. Game frame: +Z forward, +Y up, +X right, origin = ground point under the body.

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    body          spindle, nose, tail, belly plate, claw housing, top deck, shoulders, outriggers, nozzles
    bale          strapped dust bale (pivot bale_pivot: hide when the claw is empty)
    crown_lamp    state light dome (runtime: emissive colour per art-direction 6.3)
    wing_inner    ONE inner wing section, modelled at wing_pivot_l; instanced at wing_pivot_l/r (r mirrored in X)
    wing_outer    ONE outer wing section, modelled at wing_mid_pivot_l; instanced at wing_mid_pivot_l/r (child of the
                  wing pivot on its side; r mirrored in X)
    landing_leg   ONE telescoping leg + foot pad, modelled at landing_leg_pivot_fl; instanced at fl/fr/rl/rr
    claw          ONE claw arm + jaw plate, modelled at claw_pivot_l; instanced at claw_pivot_l/r (r mirrored in X)
Empties: wing_pivot_l/r (shoulders: fold about Z/X), wing_mid_pivot_l/r (elbows), landing_leg_pivot_fl/fr/rl/rr (hips,
rotate X to retract), claw_pivot_l/r (rotate about Z to open/close), bale_pivot, crown_anchor, sensor_anchor,
thruster_anchor_down, thruster_anchor_aft, thruster_anchor_fl/fr/rl/rr (attitude nozzles; direction = outward).

    blender --background --python assets/models/robots/albatross.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import robot_lib as r  # noqa: E402

v = r.v
kit = r.kit

ASSET_ID = "albatross"
WING_Y = 0.97
WING_Z = 0.05
CHORD = 0.54
SHOULDER_X = 0.27
ELBOW_X = 0.95
TIP_X = 1.6
LEG_X = 0.3
LEG_Z = 0.35
LEG_HIP_Y = 0.74
CLAW_X = 0.13
CLAW_Y = 0.66
BALE_Y = 0.45
BALE_H = 0.17


def wing_pivot(s):
    return (s * SHOULDER_X, WING_Y, WING_Z)


def elbow_pivot(s):
    return (s * ELBOW_X, WING_Y, WING_Z)


def leg_pivots():
    return {
        f"landing_leg_pivot_{fb}{lr}": (sx * LEG_X, LEG_HIP_Y, sz * LEG_Z)
        for fb, sz in (("f", 1), ("r", -1))
        for lr, sx in (("l", -1), ("r", 1))
    }


def build_body(lod):
    b = kit.Builder(f"{ASSET_ID}_body_LOD{lod}")
    v.ell(b, (0, 0.9, 0.0), (0.22, 0.19, 0.5), v.IVORY, 2.2, 2.2, lod)
    v.ell(b, (0, 0.9, 0.45), (0.14, 0.12, 0.22), v.IVORY, 2.2, 2.2, lod)  # nose
    v.ell(b, (0, 0.92, -0.5), (0.09, 0.07, 0.25), v.IVORY, 2.2, 2.2, lod)  # tail
    v.box(b, (0, 0.93, 0.695), (0.09, 0.012, 0.02), v.TEAL, lod, 0.004)  # sensor slit
    v.box(b, (0, 0.73, 0.0), (0.19, 0.03, 0.4), v.TEAL_DEEP, lod, 0.015)  # belly plate
    v.box(b, (0, 0.7, 0.0), (0.14, 0.04, 0.12), v.GRAPHITE, lod, 0.015)  # claw housing
    v.box(b, (0, 1.085, -0.05), (0.16, 0.01, 0.38), v.TEAL_DEEP, lod, 0.004)  # top deck
    for s in (-1, 1):
        v.box(b, (s * 0.24, WING_Y, WING_Z), (0.05, 0.05, 0.12), v.TEAL, lod, 0.012)  # shoulder housings
        v.ell(b, wing_pivot(s), (0.04, 0.04, 0.04), v.GRAPHITE, 2.0, 2.0, lod)
    # Outrigger arms from the hull to each landing-leg hip.
    for pos in leg_pivots().values():
        v.rod(b, (0.15 * (1 if pos[0] > 0 else -1), 0.8, pos[2]), pos, 0.03, v.STEEL, lod, (True, True), 1, nu=(10, 8, 6)[lod])
        v.ell(b, pos, (0.045, 0.045, 0.045), v.TEAL, 2.0, 2.0, lod)
    # Crown mast.
    v.rod(b, (0, 1.08, -0.3), (0, 1.17, -0.3), 0.02, v.STEEL, lod)
    # Cold-gas nozzles: belly (down), aft (hop thrust) and four attitude nozzles.
    v.rod(b, (0, 0.72, -0.35), (0, 0.66, -0.35), 0.06, v.GRAPHITE, lod, nu=(14, 10, 6)[lod])
    v.rod(b, (0, 0.66, -0.35), (0, 0.64, -0.35), 0.035, v.AMBER, lod, nu=(12, 8, 6)[lod])
    v.rod(b, (0, 0.9, -0.72), (0, 0.9, -0.8), 0.05, v.GRAPHITE, lod, nu=(14, 10, 6)[lod])
    v.rod(b, (0, 0.9, -0.8), (0, 0.9, -0.82), 0.03, v.AMBER, lod, nu=(12, 8, 6)[lod])
    for sx in (-1, 1):
        for sz in (-1, 1):
            v.rod(b, (sx * 0.2, 0.9, sz * 0.4), (sx * 0.28, 0.9, sz * 0.4), 0.025, v.GRAPHITE, lod, nu=(10, 8, 6)[lod])
    return b


def build_bale(lod):
    b = kit.Builder(f"{ASSET_ID}_bale_LOD{lod}")
    v.box(b, (0, BALE_Y, 0), (BALE_H, BALE_H, BALE_H), v.DUST, lod, 0.015)
    for z in (-0.07, 0.07):  # steel straps wrapped round the cube
        v.box(b, (0, BALE_Y, z), (BALE_H + 0.005, BALE_H + 0.005, 0.014), v.STEEL, lod, 0.003)
    return b


def build_crown_lamp(lod):
    b = kit.Builder(f"{ASSET_ID}_crown_lamp_LOD{lod}")
    v.ell(b, (0, 1.2, -0.3), (0.06, 0.04, 0.06), v.LENS, 2.0, 2.0, lod)
    return b


def build_wing_inner(lod):
    b = kit.Builder(f"{ASSET_ID}_wing_inner_LOD{lod}")
    x0, x1 = -SHOULDER_X - 0.03, -ELBOW_X
    r.panel(b, x0, x1, WING_Y, WING_Z, CHORD, lod)
    v.rod(b, (x0, WING_Y, WING_Z + CHORD / 2), (x1, WING_Y, WING_Z + CHORD / 2), 0.02, v.STEEL, lod, nu=(10, 8, 6)[lod])
    v.rod(b, (x0 + 0.02, WING_Y, WING_Z), (x0 - 0.03, WING_Y, WING_Z), 0.05, v.GRAPHITE, lod, nu=(12, 8, 6)[lod])  # shoulder hinge
    v.ell(b, elbow_pivot(-1), (0.035, 0.035, 0.035), v.TEAL, 2.0, 2.0, lod)
    return b


def build_wing_outer(lod):
    b = kit.Builder(f"{ASSET_ID}_wing_outer_LOD{lod}")
    r.panel(b, -ELBOW_X, -TIP_X, WING_Y, WING_Z, CHORD, lod)
    v.rod(b, (-ELBOW_X, WING_Y, WING_Z + CHORD / 2), (-TIP_X, WING_Y, WING_Z + CHORD / 2), 0.02, v.STEEL, lod, nu=(10, 8, 6)[lod])
    v.box(b, (-TIP_X, WING_Y, WING_Z), (0.02, 0.025, CHORD / 2), v.TEAL, lod, 0.008)  # tip cap
    return b


def build_landing_leg(lod):
    b = kit.Builder(f"{ASSET_ID}_landing_leg_LOD{lod}")
    x, y, z = -LEG_X, LEG_HIP_Y, LEG_Z
    v.rod(b, (x, y, z), (x, 0.45, z), 0.04, v.GRAPHITE, lod, (True, False), 1, nu=(12, 8, 6)[lod])
    v.rod(b, (x, 0.45, z), (x, 0.06, z), 0.028, v.STEEL, lod, (False, False), 1, nu=(10, 8, 6)[lod])
    v.ell(b, (x, 0.025, z), (0.1, 0.025, 0.1), v.GRAPHITE, 2.4, 2.4, lod)  # foot pad
    v.ell(b, (x, 0.45, z), (0.05, 0.03, 0.05), v.TEAL, 2.0, 2.0, lod)  # telescope collar
    return b


def build_claw(lod):
    b = kit.Builder(f"{ASSET_ID}_claw_LOD{lod}")
    pts = [(-CLAW_X, CLAW_Y, 0), (-0.2, 0.55, 0), (-0.2, 0.35, 0), (-0.15, 0.27, 0)]
    r.limb(b, pts, [0.03, 0.025, 0.025, 0.02], v.GRAPHITE, lod)
    v.box(b, (-0.2, 0.42, 0), (0.012, 0.14, 0.1), v.STEEL, lod, 0.004)  # jaw plate
    v.ell(b, pts[-1], (0.022, 0.022, 0.022), v.TEAL, 2.0, 2.0, lod)
    return b


def main():
    pivots = {
        "wing_pivot_l": wing_pivot(-1),
        "wing_pivot_r": wing_pivot(1),
        "wing_mid_pivot_l": elbow_pivot(-1),
        "wing_mid_pivot_r": elbow_pivot(1),
        **leg_pivots(),
        "claw_pivot_l": (-CLAW_X, CLAW_Y, 0.0),
        "claw_pivot_r": (CLAW_X, CLAW_Y, 0.0),
        "bale_pivot": (0.0, BALE_Y, 0.0),
        "crown_anchor": (0.0, 1.2, -0.3),
        "sensor_anchor": (0.0, 0.93, 0.7),
        "thruster_anchor_down": (0.0, 0.64, -0.35),
        "thruster_anchor_aft": (0.0, 0.9, -0.82),
        "thruster_anchor_fl": (-0.28, 0.9, 0.4),
        "thruster_anchor_fr": (0.28, 0.9, 0.4),
        "thruster_anchor_rl": (-0.28, 0.9, -0.4),
        "thruster_anchor_rr": (0.28, 0.9, -0.4),
    }
    pieces = {
        "body": build_body,
        "bale": build_bale,
        "crown_lamp": build_crown_lamp,
        "wing_inner": build_wing_inner,
        "wing_outer": build_wing_outer,
        "landing_leg": build_landing_leg,
        "claw": build_claw,
    }
    r.build(ASSET_ID, pieces, pivots, ao_distance=0.2)


main()
