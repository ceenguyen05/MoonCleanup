"""Source script: static_rake (T5 Static Rake, production, M2-W2-T03).

Electrostatic comb (naming bible T5; art-direction 5.3 "comb head with teal emitter tines, faint blue crackle"):
brushed steel shaft with a graphite grip sleeve and a steel side handle for the off hand, a teal charge coil above
the head, an ivory comb housing with a teal stripe on a graphite spine, and a row of steel tines with teal emitter
tips. 1.0 m wide (the sim contact width, tools.json `widthM`). The blue crackle is VFX, not geometry. Modelled in the
hold-world frame (ctm_production.HOLD_DEG) like the Bristle and Lane Brooms. Original procedural asset.

    blender --background --python assets/models/tools/static_rake.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import os
import sys

sys.dont_write_bytecode = True  # keep __pycache__ out of the repo
sys.path.insert(
    0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "tools", "asset-pipeline", "src", "blender")
)

from mathutils import Vector  # noqa: E402

import ctm_blockout as kit  # noqa: E402
import ctm_production as prod  # noqa: E402

ASSET_ID = "static_rake"
SUIT, BELLOWS, GRAPHITE, STEEL, HAZARD = 0, 1, 2, 3, 4
NAMES = {SUIT: "ivory", BELLOWS: "teal", GRAPHITE: "graphite", STEEL: "steel", HAZARD: "hazard"}
G = prod.HOLD_GROUND_Z
HALF_W = 0.5
HEAD = (0.12, -0.5, G + 0.1)  # comb housing centre (x toward the body centre, -y forward)
TOP = (-0.045, 0.13, 0.29)


def lerp(a, b, t):
    return tuple(a[i] + (b[i] - a[i]) * t for i in range(3))


def ring_matrix(direction):
    """Rotation that turns the torus axis (local Z) onto `direction`."""
    return Vector(direction).to_track_quat("Z", "Y").to_matrix().to_4x4()


def build(lod):
    b = kit.Builder(f"{ASSET_ID}_LOD{lod}")
    nu = (24, 10, 6)[lod]
    o = (0.0, 0.0, 0.0)
    joint = (HEAD[0], HEAD[1] + 0.014, HEAD[2] + 0.045)
    shaft_dir = tuple(joint[i] - TOP[i] for i in range(3))
    # Shaft (steel) through the grip at the origin down to the head joint.
    b.add_tube([TOP, o, joint], [0.015, 0.015, 0.015], STEEL, 0, nu, 1, 1.0, (False, False))
    if lod < 2:
        # Graphite grip sleeve at the top, a second sleeve at the main grip.
        b.add_tube([lerp(TOP, o, -0.06), TOP], [0.018, 0.018], GRAPHITE, 0, nu, (2, 1)[lod], 1.0, (True, False))
        b.add_tube([lerp(o, joint, -0.07), lerp(o, joint, 0.07)], [0.018, 0.018], GRAPHITE, 0, nu, 1, 1.0, (True, True))
    if lod == 0:
        # Off-hand side handle: a short steel stub with a graphite knob, a third of the way down.
        root = lerp(o, joint, 0.33)
        tip = (root[0] - 0.11, root[1] + 0.02, root[2] + 0.03)
        b.add_tube([root, tip], [0.011, 0.012], STEEL, 0, 12, 1, 1.0, (False, False))
        b.add_superellipsoid(tip, (0.022, 0.02, 0.02), GRAPHITE, 0, 3.0, 3.0, 12, 6)
        b.add_superellipsoid(root, (0.022, 0.022, 0.022), STEEL, 0, 3.0, 3.0, 12, 6)
    # Teal charge coil above the head: graphite core collar wound with teal rings.
    if lod < 2:
        b.add_tube([lerp(o, joint, 0.84), lerp(o, joint, 0.95)], [0.024, 0.024], GRAPHITE, 0, nu, 1, 1.0, (True, True))
    if lod == 0:
        for t in (0.86, 0.9, 0.94):
            b.add_torus(lerp(o, joint, t), 0.026, 0.0055, BELLOWS, 0, 20, 6, (1.0, 1.0), ring_matrix(shaft_dir))
    else:
        b.add_tube([lerp(o, joint, 0.86), lerp(o, joint, 0.93)], [0.028, 0.028], BELLOWS, 0, nu, 1, 1.0, (False, False))
    # Comb housing: ivory shell on a graphite spine, teal stripe along the front, steel saddle at the joint.
    b.add_superellipsoid(HEAD, (HALF_W, 0.042, 0.03), SUIT, 0, 8.0, 4.0, (32, 12, 6)[lod], (6, 4, 4)[lod])
    if lod < 2:
        b.add_superellipsoid((HEAD[0], HEAD[1], HEAD[2] - 0.03), (HALF_W - 0.01, 0.03, 0.014), GRAPHITE, 0, 8.0, 4.0, (24, 10)[lod], 4)
        b.add_superellipsoid((HEAD[0], HEAD[1] - 0.04, HEAD[2] + 0.006), (HALF_W - 0.06, 0.004, 0.009), BELLOWS, 0, 8.0, 4.0, (16, 8)[lod], 4)
        b.add_superellipsoid((joint[0], joint[1], joint[2] - 0.012), (0.034, 0.03, 0.026), STEEL, 0, 3.0, 3.0, (12, 8)[lod], (6, 4)[lod])
        # Safety-yellow end caps (small, under the hazard palette share).
        for side in (-1, 1):
            b.add_superellipsoid(
                (HEAD[0] + side * (HALF_W + 0.004), HEAD[1], HEAD[2]), (0.012, 0.046, 0.034), HAZARD, 0, 4.0, 4.0, (10, 6)[lod], 4
            )
    top_z, tip_z = HEAD[2] - 0.035, G + 0.022
    if lod == 0:
        # Tines: steel prongs with teal emitter tips just above the ground.
        count = 17
        for i in range(count):
            x = HEAD[0] - HALF_W + 0.03 + (2 * HALF_W - 0.06) * i / (count - 1)
            b.add_tube([(x, HEAD[1], top_z), (x, HEAD[1] - 0.012, tip_z)], [0.0065, 0.005], STEEL, 0, 6, 1, 1.0, (False, False))
            b.add_superellipsoid((x, HEAD[1] - 0.013, tip_z - 0.004), (0.009, 0.009, 0.013), BELLOWS, 0, 2.4, 2.4, 6, 4)
    else:
        # Mid/far LOD: one steel comb slab and one teal emitter strip.
        mid_z = (top_z + tip_z) * 0.5
        half_h = (top_z - tip_z) * 0.5
        n = (8, 6)[lod - 1]
        b.add_superellipsoid((HEAD[0], HEAD[1] - 0.006, mid_z), (HALF_W - 0.03, 0.006, half_h), STEEL, 0, 8.0, 4.0, n, 4)
        b.add_superellipsoid((HEAD[0], HEAD[1] - 0.013, tip_z - 0.004), (HALF_W - 0.03, 0.009, 0.012), BELLOWS, 0, 8.0, 4.0, n, 4)
    return b


prod.tool_main(ASSET_ID, build, NAMES, lambda: [kit.add_socket("socket_contact", (HEAD[0], HEAD[1], G))], hold_frame=True, ao_distance=0.08)
