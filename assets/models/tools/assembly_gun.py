"""Source script: assembly_gun (Assembly Gun, M2-W8 build tool; art-direction 5.3 "chunky projector, ivory/teal").

A two-handed blueprint projector: ivory body shell on a graphite chassis with a teal glow band, a rear battery pack, a
steel muzzle shroud around a teal emitter lens, a top sight rail, a yellow hazard fin and an off-hand fore-grip. The cyan
blueprint cone and the placement ghost are VFX (a UI light, allowed like Flare Beacons), not geometry: the runtime anchors
them at `socket_muzzle`. Modelled in the hold-world frame (grip at the origin, Z up, forward -Y; see ctm_production) like the
brooms. Palette slots follow the hand-tool convention of static_rake.py (ivory, teal, graphite, steel, hazard).

    blender --background --python assets/models/tools/assembly_gun.py -- --out <raw.glb> --report <json> --texdir <dir>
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

ASSET_ID = "assembly_gun"
SUIT, BELLOWS, GRAPHITE, STEEL, HAZARD = 0, 1, 2, 3, 4
NAMES = {SUIT: "ivory", BELLOWS: "teal", GRAPHITE: "graphite", STEEL: "steel", HAZARD: "hazard"}
BODY = (0.0, -0.26, 0.05)
MUZZLE_Y = -0.66
AXIS_Y = Matrix.Rotation(math.radians(90.0), 4, "X")  # torus axis Z -> body axis Y


def build(lod):
    b = kit.Builder(f"{ASSET_ID}_LOD{lod}")
    nu = (24, 8, 5)[lod]
    nv = (10, 4, 3)[lod]
    # Graphite chassis spine and the ivory body shell on top.
    b.add_superellipsoid((0.0, -0.25, 0.035), (0.045, 0.3, 0.045), GRAPHITE, 0, 4.0, 4.0, (24, 8, 5)[lod], nv)
    b.add_superellipsoid(BODY, (0.075, 0.21, 0.07), SUIT, 0, 3.4, 3.0, (32, 10, 5)[lod], (14, 5, 3)[lod])
    # Grip: graphite tube with a steel trigger guard stub and the pistol grip bulge.
    b.add_tube([(0.0, 0.02, 0.0), (0.0, 0.0, -0.09), (0.0, -0.01, -0.17)], [0.032, 0.036, 0.034], GRAPHITE, 0, nu, 2, 1.0, (True, True))
    # Rear battery pack with a teal cell window.
    b.add_superellipsoid((0.0, 0.06, 0.06), (0.06, 0.08, 0.06), GRAPHITE, 0, 3.0, 3.0, (20, 8, 5)[lod], nv)
    # Muzzle shroud, emitter lens and focusing ring.
    b.add_tube([(0.0, -0.46, 0.05), (0.0, -0.6, 0.05), (0.0, MUZZLE_Y + 0.02, 0.05)], [0.055, 0.065, 0.082], STEEL, 0, nu, 2, 1.0, (False, False))
    b.add_superellipsoid((0.0, MUZZLE_Y, 0.05), (0.07, 0.012, 0.07), BELLOWS, 0, 2.0, 2.0, (24, 8, 6)[lod], (4, 3, 3)[lod])
    if lod < 2:
        # Teal glow band around the body, focusing ring, hazard fin and sight rail.
        b.add_torus((0.0, -0.3, 0.05), 0.075, 0.007, BELLOWS, 0, (24, 8)[lod], (6, 3)[lod], (1.0, 0.95), AXIS_Y)
        b.add_torus((0.0, -0.56, 0.05), 0.07, 0.012, STEEL, 0, (24, 8)[lod], (6, 3)[lod], (1.0, 1.0), AXIS_Y)
        b.add_superellipsoid((0.0, -0.2, 0.13), (0.012, 0.16, 0.022), GRAPHITE, 0, 3.0, 3.0, (14, 6)[lod], 4)
        for side in (-1, 1):
            b.add_superellipsoid((side * 0.078, -0.14, 0.06), (0.008, 0.07, 0.03), HAZARD, 0, 3.0, 3.0, (14, 6)[lod], 4)
        # Off-hand fore-grip.
        b.add_tube([(0.0, -0.36, 0.0), (0.0, -0.36, -0.07), (0.0, -0.37, -0.12)], [0.026, 0.03, 0.03], GRAPHITE, 0, nu, 1, 1.0, (False, True))
    if lod == 0:
        for k in range(5):  # cooling fins along the top of the body
            b.add_superellipsoid((0.0, -0.1 - 0.05 * k, 0.128), (0.05, 0.012, 0.012), STEEL, 0, 3.0, 3.0, 10, 4)
        b.add_superellipsoid((0.0, 0.06, 0.1), (0.04, 0.05, 0.004), BELLOWS, 0, 3.0, 3.0, 10, 4)
    return b


prod.tool_main(
    ASSET_ID,
    build,
    NAMES,
    lambda: [kit.add_socket("socket_muzzle", (0.0, MUZZLE_Y - 0.012, 0.05)), kit.add_socket("socket_offhand", (0.0, -0.37, -0.1))],
    hold_frame=True,
    ao_distance=0.06,
)
