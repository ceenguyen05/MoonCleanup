"""Source script: ion_curtain (T6 Ion Curtain, production, M2-W2-T03).

Emitter bar projecting a collection field (naming bible T6; art-direction 5.3 "~1 m emitter bar, two teal nodes,
shimmering field plane"): steel shaft with graphite sleeves and an off-hand side handle, a steel Y-yoke, a graphite
emitter bar with an ivory centre housing (teal stripe, hazard tab), and two teal emitter nodes on ivory pods at the
bar ends, each with a steel downward nozzle. The bar spans the sim contact width (tools.json `widthM` 1.4 m wins
over the ~1 m of art-direction, as the Lane Broom precedent). It floats a hand-width above the ground: the field plane
between the nodes is VFX, not geometry. Modelled in the hold-world frame (ctm_production.HOLD_DEG). Original
procedural asset.

    blender --background --python assets/models/tools/ion_curtain.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.dont_write_bytecode = True  # keep __pycache__ out of the repo
sys.path.insert(
    0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "tools", "asset-pipeline", "src", "blender")
)

from mathutils import Matrix  # noqa: E402

import ctm_blockout as kit  # noqa: E402
import ctm_production as prod  # noqa: E402

ASSET_ID = "ion_curtain"
SUIT, BELLOWS, GRAPHITE, STEEL, HAZARD = 0, 1, 2, 3, 4
NAMES = {SUIT: "ivory", BELLOWS: "teal", GRAPHITE: "graphite", STEEL: "steel", HAZARD: "hazard"}
G = prod.HOLD_GROUND_Z
HALF_W = 0.7
BAR = (0.15, -0.56, G + 0.17)  # emitter bar centre (x toward the body centre, -y forward)
TOP = (-0.045, 0.13, 0.29)
ROT_Y = Matrix.Rotation(math.radians(90.0), 4, "Y")


def lerp(a, b, t):
    return tuple(a[i] + (b[i] - a[i]) * t for i in range(3))


def build(lod):
    b = kit.Builder(f"{ASSET_ID}_LOD{lod}")
    nu = (24, 10, 6)[lod]
    o = (0.0, 0.0, 0.0)
    joint = (BAR[0], BAR[1] + 0.03, BAR[2] + 0.13)
    # Shaft through the grip at the origin to the yoke joint.
    b.add_tube([TOP, o, joint], [0.0155, 0.0155, 0.0155], STEEL, 0, nu, 1, 1.0, (False, False))
    if lod < 2:
        b.add_tube([lerp(TOP, o, -0.06), TOP], [0.0185, 0.0185], GRAPHITE, 0, nu, (2, 1)[lod], 1.0, (True, False))
    if lod == 0:
        b.add_tube([lerp(o, joint, -0.07), lerp(o, joint, 0.07)], [0.0185, 0.0185], GRAPHITE, 0, nu, 1, 1.0, (True, True))
        root = lerp(o, joint, 0.34)
        tip = (root[0] - 0.11, root[1] + 0.02, root[2] + 0.03)
        b.add_tube([root, tip], [0.011, 0.012], STEEL, 0, 12, 1, 1.0, (False, False))
        b.add_superellipsoid(tip, (0.022, 0.02, 0.02), GRAPHITE, 0, 3.0, 3.0, 12, 6)
        b.add_superellipsoid(root, (0.022, 0.022, 0.022), STEEL, 0, 3.0, 3.0, 12, 6)
    # Y-yoke: hub at the joint, two struts down to the bar.
    if lod < 2:
        b.add_superellipsoid(joint, (0.03, 0.03, 0.03), STEEL, 0, 3.0, 3.0, (12, 6)[lod], (6, 4)[lod])
    for side in (-1, 1):
        foot = (BAR[0] + side * 0.24, BAR[1], BAR[2] + 0.02)
        pts = [joint, lerp(joint, foot, 0.5), foot] if lod < 2 else [joint, foot]
        b.add_tube(pts, [0.011, 0.01, 0.01][: len(pts)], STEEL, 0, (10, 6, 4)[lod], 1, 1.0, (False, True))
    # Emitter bar (graphite) with an ivory centre housing.
    b.add_tube(
        [(BAR[0] - HALF_W + 0.04, BAR[1], BAR[2]), (BAR[0] + HALF_W - 0.04, BAR[1], BAR[2])],
        [0.02, 0.02], GRAPHITE, 0, (16, 8, 4)[lod], (2, 1, 1)[lod], 0.8, (True, True),
    )
    b.add_superellipsoid((BAR[0], BAR[1], BAR[2] + 0.006), (0.3, 0.045, 0.036), SUIT, 0, 6.0, 4.0, (24, 12, 6)[lod], (6, 4, 3)[lod])
    if lod < 2:
        b.add_superellipsoid((BAR[0], BAR[1] - 0.044, BAR[2] + 0.01), (0.26, 0.004, 0.008), BELLOWS, 0, 8.0, 4.0, (16, 8)[lod], 4)
    if lod == 0:
        b.add_superellipsoid((BAR[0] + 0.21, BAR[1] - 0.042, BAR[2] - 0.016), (0.028, 0.006, 0.01), HAZARD, 0, 4.0, 4.0, 8, 4)
        # Vent ribs along the bar between housing and nodes.
        for side in (-1, 1):
            for k in range(3):
                x = BAR[0] + side * (0.38 + 0.07 * k)
                b.add_torus((x, BAR[1], BAR[2]), 0.021, 0.0035, STEEL, 0, 10, 4, (1.0, 0.8), ROT_Y)
    # Emitter nodes: ivory pod, teal node sphere, teal ring, steel nozzle aimed at the ground.
    for side in (-1, 1):
        cx = BAR[0] + side * (HALF_W - 0.02)
        if lod < 2:
            b.add_superellipsoid((cx, BAR[1], BAR[2]), (0.05, 0.05, 0.05), SUIT, 0, 3.0, 3.0, (16, 8)[lod], (8, 4)[lod])
        node_half = (0.038, 0.038, 0.038) if lod < 2 else (0.05, 0.05, 0.05)
        b.add_superellipsoid((cx, BAR[1] - 0.012, BAR[2] + 0.02), node_half, BELLOWS, 0, 2.0, 2.0, (14, 8, 6)[lod], (7, 4, 3)[lod])
        if lod == 0:
            b.add_torus((cx, BAR[1], BAR[2] - 0.02), 0.048, 0.007, BELLOWS, 0, 16, 6)
            b.add_superellipsoid((cx + side * 0.052, BAR[1], BAR[2] + 0.004), (0.006, 0.03, 0.03), HAZARD, 0, 4.0, 4.0, 8, 4)
        if lod < 2:
            b.add_tube(
                [(cx, BAR[1], BAR[2] - 0.035), (cx, BAR[1], BAR[2] - 0.095)], [0.022, 0.013], STEEL, 0, (12, 6)[lod], 1, 1.0,
                (False, True),
            )
    return b


def sockets():
    """Contact on the ground under the bar; the two nozzle tips anchor the field-plane VFX."""
    nozzle_z = BAR[2] - 0.1
    return [
        kit.add_socket("socket_contact", (BAR[0], BAR[1], G)),
        kit.add_socket("socket_field_l", (BAR[0] - (HALF_W - 0.02), BAR[1], nozzle_z)),
        kit.add_socket("socket_field_r", (BAR[0] + (HALF_W - 0.02), BAR[1], nozzle_z)),
    ]


prod.tool_main(ASSET_ID, build, NAMES, sockets, hold_frame=True, ao_distance=0.08)
