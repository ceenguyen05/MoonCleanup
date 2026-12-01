"""Source script: bead_kiln (Bead Kiln, M2-W7, art-direction 7.2: ceramic-white drum with an orange glowing sight window).

A horizontal ceramic drum (1.7 m across, 1.8 m long) on a teal cradle with roller pairs, a feed hopper on top, a hinged front
door carrying the hot-glass sight window, and an output chute dropping Glass Beads into a tray. 2.6 x 3.0 x 3.6 m.
Game frame: +Z = front (door and output), +Y up, +X right, origin = ground point under the drum centre.

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    base     plinth, cradle, roller pairs, side control box, output chute and tray
    drum     ceramic shell + steel hoops + rear end plate (pivot drum_pivot: spin about Z, 5 rpm with 2 s ramps)
    door     front door and hinge (pivot door_pivot: rotate about Y, hinge on the +X side)
    window   orange hot-glass sight window (child of door_pivot; runtime: emissive orange, bloom-disciplined)
    hopper   feed hopper and funnel
    lamps    status lights (lens)
Empties: drum_pivot, door_pivot, window_anchor (glow light position), intake_anchor (hopper mouth), output_anchor (chute
mouth, bead trickle origin), tray_anchor, status_anchor.

    blender --background --python assets/models/production/bead_kiln.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import production_lib as p  # noqa: E402

v = p.v
kit = p.kit

ASSET_ID = "bead_kiln"
DY = 1.45  # drum axis height
DR = 0.85  # drum radius
ZB, ZF = -0.9, 0.9  # drum back / front


def build_base(lod):
    b = kit.Builder(f"{ASSET_ID}_base_LOD{lod}")
    v.box(b, (0, 0.14, 0.2), (1.25, 0.14, 1.7), v.TEAL_DEEP, lod, 0.03)  # plinth
    for sz in (-0.55, 0.55):  # cradle blocks and roller pairs
        v.box(b, (0, 0.45, sz), (0.85, 0.17, 0.14), v.IVORY, lod, 0.035)
        for sx in (-1, 1):
            v.rod(b, (sx * 0.55, 0.64, sz - 0.1), (sx * 0.55, 0.64, sz + 0.1), 0.1, v.STEEL, lod, nu=(14, 10, 6)[lod])
    v.box(b, (1.0, 0.7, -0.6), (0.2, 0.45, 0.3), v.IVORY, lod, 0.035)  # control box
    v.box(b, (1.0, 0.95, -0.3), (0.12, 0.12, 0.01), v.GRAPHITE, lod, 0.004)
    v.box(b, (1.0, 0.78, -0.3), (0.12, 0.02, 0.01), v.TEAL, lod, 0.004)
    # Output chute and bead tray at the front.
    p.slab(b, (0, 0.62, 1.3), (0.24, 0.03, 0.4), v.STEEL, lod, 0.01, pitch=-0.5)
    v.box(b, (0, 0.34, 1.62), (0.45, 0.16, 0.34), v.TEAL, lod, 0.02)
    v.box(b, (0, 0.46, 1.62), (0.4, 0.02, 0.3), v.GRAPHITE, lod, 0.006)
    if lod < 2:
        for sx in (-1, 1):  # exhaust stacks at the back
            v.rod(b, (sx * 0.5, 2.1, -1.1), (sx * 0.5, 2.7, -1.1), 0.07, v.STEEL, lod, nu=(12, 8, 6)[lod])
            v.rod(b, (sx * 0.5, 2.7, -1.1), (sx * 0.5, 2.74, -1.1), 0.09, v.GRAPHITE, lod, nu=(12, 8, 6)[lod])
    return b


def build_drum(lod):
    b = kit.Builder(f"{ASSET_ID}_drum_LOD{lod}")
    nu = (40, 24, 14)[lod]
    v.tube(b, [(0, DY, ZB), (0, DY, ZB + 0.05), (0, DY, ZF - 0.05), (0, DY, ZF)], [DR * 0.97, DR, DR, DR * 0.97], v.IVORY, lod, (False, False), nu=nu)
    for z in (-0.65, 0.0, 0.65):  # steel hoops
        v.rod(b, (0, DY, z - 0.05), (0, DY, z + 0.05), DR + 0.025, v.STEEL, lod, nu=nu)
    v.rod(b, (0, DY, ZB - 0.04), (0, DY, ZB), DR * 0.9, v.TEAL, lod, nu=nu)  # rear end plate
    v.rod(b, (0, DY, ZB - 0.1), (0, DY, ZB - 0.04), 0.14, v.STEEL, lod, nu=(16, 10, 6)[lod])  # axle stub
    if lod < 2:  # tumbling lugs on the shell
        n = 8 if lod == 0 else 4
        for k in range(n):
            a = 2.0 * math.pi * k / n
            p.slab(b, (math.cos(a) * (DR + 0.02), DY + math.sin(a) * (DR + 0.02), 0.0), (0.03, 0.012, 0.08), v.GRAPHITE, lod, 0.004, roll=a)
    return b


def build_door(lod):
    b = kit.Builder(f"{ASSET_ID}_door_LOD{lod}")
    nu = (40, 24, 14)[lod]
    p.zdisc(b, (0, DY, ZF + 0.07), DR * 0.98, 0.12, v.IVORY, lod, nu)
    p.zdisc(b, (0, DY, ZF + 0.14), 0.4, 0.03, v.STEEL, lod, (28, 18, 10)[lod])  # window bezel
    v.rod(b, (0.86, DY - 0.5, ZF + 0.07), (0.86, DY + 0.5, ZF + 0.07), 0.06, v.STEEL, lod, nu=(12, 8, 6)[lod])  # hinge
    v.box(b, (-0.62, DY, ZF + 0.17), (0.06, 0.1, 0.04), v.YELLOW, lod, 0.01)  # latch handle
    if lod == 0:
        for a in range(8):
            r = math.radians(a * 45.0 + 22.5)
            v.rod(b, (math.cos(r) * 0.7, DY + math.sin(r) * 0.7, ZF + 0.13), (math.cos(r) * 0.7, DY + math.sin(r) * 0.7, ZF + 0.16), 0.025, v.STEEL, lod, nu=8)
    return b


def build_window(lod):
    b = kit.Builder(f"{ASSET_ID}_window_LOD{lod}")
    p.zdisc(b, (0, DY, ZF + 0.158), 0.32, 0.012, v.ORANGE, lod, (28, 18, 10)[lod])
    return b


def build_hopper(lod):
    b = kit.Builder(f"{ASSET_ID}_hopper_LOD{lod}")
    v.tube(b, [(0, DY + DR + 0.55, -0.5), (0, DY + DR + 0.1, -0.5), (0, DY + DR - 0.04, -0.5)], [0.55, 0.5, 0.18], v.IVORY, lod, (False, False), nu=(24, 14, 8)[lod])
    v.rod(b, (0, DY + DR + 0.52, -0.5), (0, DY + DR + 0.6, -0.5), 0.6, v.TEAL, lod, nu=(24, 14, 8)[lod])  # rim
    v.rod(b, (0, DY + DR + 0.6, -0.5), (0, DY + DR + 0.62, -0.5), 0.45, v.GRAPHITE, lod, nu=(24, 14, 8)[lod])  # dark mouth
    for sx in (-1, 1):  # legs down to the plinth
        v.rod(b, (sx * 0.48, DY + DR - 0.1, -0.5), (sx * 0.9, 0.28, -0.5), 0.04, v.STEEL, lod, nu=(8, 6, 6)[lod])
    return b


def build_lamps(lod):
    b = kit.Builder(f"{ASSET_ID}_lamps_LOD{lod}")
    for k, slot in enumerate((v.LENS, v.AMBER, v.LENS)):
        v.ell(b, (1.0, 1.25 + k * 0.1, -0.3), (0.025, 0.025, 0.012), slot, 2.0, 2.0, lod)
    return b


def main():
    pivots = {
        "drum_pivot": (0.0, DY, 0.0),
        "door_pivot": (0.86, DY, ZF + 0.07),
        "window_anchor": (0.0, DY, ZF + 0.2),
        "intake_anchor": (0.0, DY + DR + 0.62, -0.5),
        "output_anchor": (0.0, 0.7, 1.15),
        "tray_anchor": (0.0, 0.5, 1.62),
        "status_anchor": (0.0, 3.3, 0.0),
    }
    pieces = {
        "base": build_base,
        "drum": build_drum,
        "door": build_door,
        "window": build_window,
        "hopper": build_hopper,
        "lamps": build_lamps,
    }
    p.build(ASSET_ID, pieces, pivots, ao_distance=0.3)


main()
