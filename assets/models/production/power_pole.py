"""Source script: power_pole (Power Pole / relay node, M2-W7: wireless power radius origin).

A slim 3.4 m mast on a teal foot with a cross-arm of insulator discs and a hovering emitter orb in a teal ring on top. It does
not carry cables (power is wireless inside a radius); the runtime draws the radius ring on the ground. 0.9 x 3.6 x 0.9 m.
Game frame: +Y up, origin = ground point under the mast.

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    body   foot, mast, collars, cross-arm, insulators
    emit   emitter orb + ring (pivot emitter_pivot: spin about Y; runtime: emissive teal, pulse on transfer)
    lamps  status light (lens/amber)
Empties: emitter_pivot, power_anchor (emitter centre, wireless radius origin), status_anchor.

    blender --background --python assets/models/production/power_pole.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import production_lib as p  # noqa: E402

v = p.v
kit = p.kit

ASSET_ID = "power_pole"
EMIT_Y = 3.45


def build_body(lod):
    b = kit.Builder(f"{ASSET_ID}_body_LOD{lod}")
    nu = (20, 12, 8)[lod]
    v.tube(b, [(0, 0.0, 0), (0, 0.12, 0), (0, 0.22, 0)], [0.4, 0.38, 0.12], v.TEAL_DEEP, lod, (False, False), nu=nu)
    v.tube(b, [(0, 0.2, 0), (0, 1.8, 0), (0, 3.1, 0)], [0.09, 0.07, 0.055], v.IVORY, lod, (False, False), nu=(14, 10, 6)[lod])
    for y in (0.6, 1.4, 2.3):  # collars
        v.rod(b, (0, y, 0), (0, y + 0.05, 0), 0.1 - y * 0.012, v.TEAL, lod, nu=(14, 10, 6)[lod])
    v.rod(b, (0, 3.0, 0), (0, 3.2, 0), 0.075, v.STEEL, lod, nu=(14, 10, 6)[lod])
    v.rod(b, (-0.42, 2.85, 0), (0.42, 2.85, 0), 0.03, v.GRAPHITE, lod, nu=(10, 8, 6)[lod])  # cross-arm
    if lod < 2:
        for s in (-1, 1):
            for k in range(2 if lod == 0 else 1):
                y = 2.85 + 0.0
                v.rod(b, (s * (0.33 + 0.08 * k), y, 0), (s * (0.33 + 0.08 * k), y + 0.12, 0), 0.055 - 0.01 * k, v.IVORY, lod, nu=(12, 8, 6)[lod])
    v.rod(b, (0, 3.2, 0), (0, 3.34, 0), 0.04, v.STEEL, lod, nu=(10, 8, 6)[lod])  # emitter stalk
    if lod == 0:
        for k in range(3):
            a = k * 2.0 * math.pi / 3.0
            v.rod(b, (math.cos(a) * 0.3, 0.22, math.sin(a) * 0.3), (math.cos(a) * 0.3, 0.25, math.sin(a) * 0.3), 0.03, v.STEEL, lod, nu=8)
    return b


def build_emit(lod):
    b = kit.Builder(f"{ASSET_ID}_emit_LOD{lod}")
    v.ell(b, (0, EMIT_Y, 0), (0.1, 0.1, 0.1), v.TEAL, 2.0, 2.0, lod)
    nu, nv = (32, 8) if lod == 0 else (20, 6) if lod == 1 else (12, 4)
    b.add_torus(v.P(0, EMIT_Y, 0), 0.19, 0.016, v.TEAL, 0, nu, nv)
    return b


def build_lamps(lod):
    b = kit.Builder(f"{ASSET_ID}_lamps_LOD{lod}")
    v.ell(b, (0.0, 1.2, 0.075), (0.02, 0.02, 0.012), v.AMBER, 2.0, 2.0, lod)
    return b


def main():
    pivots = {
        "emitter_pivot": (0.0, EMIT_Y, 0.0),
        "power_anchor": (0.0, EMIT_Y, 0.0),
        "status_anchor": (0.0, 3.9, 0.0),
    }
    p.build(ASSET_ID, {"body": build_body, "emit": build_emit, "lamps": build_lamps}, pivots, ao_distance=0.12)


main()
