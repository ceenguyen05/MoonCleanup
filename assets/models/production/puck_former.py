"""Source script: puck_former (Puck Former, M2-W6, art-direction 7.2: hopper + press with a smoked window).

A teal-footed ivory press: a rear hopper (smoked side windows) feeds a die under a four-post crosshead; the ram stamps the
Brightside logo on each Dust Puck, then a pusher shoves it out the front (+Z) onto a Glide Rail. 2.2 x 3.0 x 2.6 m.
Game frame: +Z = output side, +Y up, +X right, origin = ground point under the press die.

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    body     plinth, frame posts, crosshead, die bed, hopper, output lip, vents
    press    ram rod + stamp plate (pivot press_pivot: translate Y down 0.2 m, 1.6 s cycle, art animation-spec)
    pusher   eject plate (pivot pusher_pivot: translate +Z 0.5 m)
    window   smoked hopper windows (runtime: translucent glass)
    lamps    status lights (lens)
Empties: press_pivot, pusher_pivot, puck_anchor (die top centre), input_anchor (hopper mouth), output_anchor (rail start),
status_anchor.

    blender --background --python assets/models/production/puck_former.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import production_lib as p  # noqa: E402

v = p.v
kit = p.kit

ASSET_ID = "puck_former"
PZ = 0.2  # press centre z


def build_body(lod):
    b = kit.Builder(f"{ASSET_ID}_body_LOD{lod}")
    v.box(b, (0, 0.14, 0.2), (1.1, 0.14, 1.5), v.TEAL_DEEP, lod, 0.025)  # plinth
    v.box(b, (0, 0.5, 0.2), (0.95, 0.22, 1.35), v.IVORY, lod, 0.04)  # lower cabinet
    v.box(b, (0, 0.74, 0.2), (0.98, 0.03, 1.38), v.TEAL, lod, 0.01)  # trim band
    v.box(b, (0, 0.98, PZ), (0.5, 0.12, 0.5), v.STEEL, lod, 0.02)  # die bed
    v.box(b, (0, 1.1, PZ), (0.4, 0.015, 0.4), v.GRAPHITE, lod, 0.006)  # die face
    for sx in (-1, 1):  # four-post frame (two posts per side)
        for sz in (-1, 1):
            v.box(b, (sx * 0.8, 1.45, PZ + sz * 0.55), (0.09, 0.7, 0.09), v.IVORY, lod, 0.02)
    v.box(b, (0, 2.22, PZ), (0.95, 0.17, 0.72), v.IVORY, lod, 0.04)  # crosshead
    v.box(b, (0, 2.42, PZ), (0.6, 0.03, 0.4), v.TEAL, lod, 0.01)
    # Output lip toward the rail, with a yellow chevron bar.
    v.box(b, (0, 0.34, 1.78), (0.34, 0.06, 0.2), v.STEEL, lod, 0.015)
    v.box(b, (0, 0.4, 1.9), (0.3, 0.012, 0.04), v.YELLOW, lod, 0.004)
    # Hopper behind the press: tapered body, rim, feed funnel into the die.
    v.box(b, (0, 1.45, -0.95), (0.8, 0.55, 0.5), v.IVORY, lod, 0.04)
    v.box(b, (0, 2.08, -0.95), (0.9, 0.06, 0.58), v.TEAL, lod, 0.02)
    p.slab(b, (0, 1.12, -0.5), (0.5, 0.05, 0.4), v.STEEL, lod, 0.01, pitch=0.55)  # feed ramp to the die
    v.tube(b, [(0, 2.1, -0.95), (0, 2.5, -0.95)], [0.55, 0.55], v.GRAPHITE, lod, (False, False), nu=(24, 14, 8)[lod])
    v.tube(b, [(0, 2.5, -0.95), (0, 2.58, -0.95)], [0.58, 0.58], v.TEAL, lod, (False, False), nu=(24, 14, 8)[lod])
    if lod < 2:
        for sx in (-1, 1):  # vents and rivets
            for i in range(4):
                v.box(b, (sx * 0.992, 0.5, -0.5 + i * 0.28), (0.006, 0.1, 0.05), v.GRAPHITE, lod, 0.003)
    if lod == 0:
        for sx in (-1, 1):
            for sz in (-1, 1):
                v.rod(b, (sx * 0.8, 2.4, PZ + sz * 0.3), (sx * 0.8, 2.44, PZ + sz * 0.3), 0.03, v.STEEL, lod, nu=8)
    return b


def build_press(lod):
    b = kit.Builder(f"{ASSET_ID}_press_LOD{lod}")
    v.rod(b, (0, 1.6, PZ), (0, 2.1, PZ), 0.1, v.STEEL, lod, nu=(16, 10, 6)[lod])  # ram rod up into the crosshead
    v.box(b, (0, 1.42, PZ), (0.38, 0.1, 0.38), v.GRAPHITE, lod, 0.02)  # stamp plate
    v.box(b, (0, 1.32, PZ), (0.36, 0.015, 0.36), v.TEAL, lod, 0.006)  # logo face (stamps the puck top)
    if lod < 2:
        for sx in (-1, 1):
            v.rod(b, (sx * 0.3, 1.5, PZ), (sx * 0.3, 2.1, PZ), 0.025, v.STEEL, lod, nu=8)
    return b


def build_pusher(lod):
    b = kit.Builder(f"{ASSET_ID}_pusher_LOD{lod}")
    v.box(b, (0, 1.14, PZ - 0.5), (0.34, 0.07, 0.03), v.YELLOW, lod, 0.01)
    v.rod(b, (0, 1.14, PZ - 0.5), (0, 1.14, PZ - 0.95), 0.03, v.STEEL, lod, nu=(10, 8, 6)[lod])
    return b


def build_window(lod):
    b = kit.Builder(f"{ASSET_ID}_window_LOD{lod}")
    for sx in (-1, 1):
        v.box(b, (sx * 0.82, 1.5, -0.95), (0.012, 0.28, 0.32), v.SMOKE, lod, 0.004)
    return b


def build_lamps(lod):
    b = kit.Builder(f"{ASSET_ID}_lamps_LOD{lod}")
    for sx in (-1, 1):
        v.ell(b, (sx * 0.9, 2.25, PZ + 0.74), (0.05, 0.04, 0.03), v.LENS, 2.0, 2.0, lod)
    v.ell(b, (0, 0.62, 1.86), (0.06, 0.04, 0.02), v.AMBER, 2.0, 2.0, lod)
    return b


def main():
    pivots = {
        "press_pivot": (0.0, 1.6, PZ),
        "pusher_pivot": (0.0, 1.14, PZ - 0.5),
        "puck_anchor": (0.0, 1.12, PZ),
        "input_anchor": (0.0, 2.6, -0.95),
        "output_anchor": (0.0, 0.4, 1.95),
        "status_anchor": (0.0, 2.9, PZ),
    }
    p.build(
        ASSET_ID,
        {"body": build_body, "press": build_press, "pusher": build_pusher, "window": build_window, "lamps": build_lamps},
        pivots,
    )


main()
