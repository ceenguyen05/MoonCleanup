"""Source script: field_gate (Field Gate, M2-W6, art-direction 7.2: portable Receiving Gate with a scanner ring).

A free-standing arch you drop at the end of a Glide Rail away from an outpost: two ivory posts on teal feet, a crown beam with a
small solar sprig and a beacon mast, a grated deck, and a scanner ring that flashes teal per puck. 3.4 x 2.0 x 3.7 m.
Game frame: +Z = flow direction (pucks come from -Z), +Y up, +X right, origin = ground point under the ring.

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    body       deck, feet, posts, crown beam, solar sprig, beacon mast, guide fins
    ring_emit  scanner ring (pivot ring_pivot; runtime: emissive teal, scaled/pulsed per puck)
    lamps      beacon bulb and status lights (lens)
Empties: ring_pivot (ring centre), input_anchor (rail end under the gate), output_anchor, beacon_anchor, status_anchor.

    blender --background --python assets/models/production/field_gate.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import production_lib as p  # noqa: E402

v = p.v
kit = p.kit

ASSET_ID = "field_gate"
RING_Y = 1.25
POST_X = 1.5


def build_body(lod):
    b = kit.Builder(f"{ASSET_ID}_body_LOD{lod}")
    v.box(b, (0, 0.05, 0.0), (1.3, 0.05, 1.0), v.GRAPHITE, lod, 0.02)  # grated deck
    for s in (-1, 1):
        v.box(b, (s * 1.3, 0.1, 0.0), (0.03, 0.1, 1.0), v.YELLOW, lod, 0.01)  # deck kerbs
        v.box(b, (s * POST_X, 0.12, 0.0), (0.3, 0.12, 0.55), v.TEAL_DEEP, lod, 0.025)  # feet
        v.box(b, (s * POST_X, 1.35, 0.0), (0.14, 1.23, 0.24), v.IVORY, lod, 0.03)  # posts
        v.box(b, (s * POST_X, 1.1, 0.25), (0.1, 0.5, 0.012), v.TEAL, lod, 0.004)  # post stripe
    v.box(b, (0, 2.62, 0.0), (1.64, 0.14, 0.3), v.IVORY, lod, 0.035)  # crown beam
    v.box(b, (0, 2.52, 0.0), (1.4, 0.03, 0.32), v.TEAL, lod, 0.01)
    # Little solar sprig on the beam plus the beacon mast.
    p.solar_panel(b, (-0.55, 2.98, 0.0), (0.9, 0.55), lod, pitch=-0.45, cells=(3, 2))
    v.rod(b, (-0.55, 2.76, 0.0), (-0.55, 2.9, -0.1), 0.03, v.STEEL, lod, nu=(8, 6, 6)[lod])
    v.rod(b, (POST_X, 2.76, 0.0), (POST_X, 3.55, 0.0), 0.035, v.STEEL, lod, nu=(10, 8, 6)[lod])
    if lod < 2:
        for k in range(3):
            v.rod(b, (POST_X, 3.0 + k * 0.18, 0.0), (POST_X, 3.03 + k * 0.18, 0.0), 0.06, v.TEAL, lod, nu=10)
    # Guide fins funnel pucks toward the ring.
    for s in (-1, 1):
        p.slab(b, (s * 0.95, 0.15, -1.0), (0.025, 0.07, 0.35), v.TEAL, lod, 0.008, yaw=s * 0.35)
    # Ring brackets: four steel pads where the ring meets the posts and beam.
    if lod < 2:
        for a in (0.0, 90.0, 180.0, 270.0):
            r = math.radians(a)
            v.box(b, (math.sin(r) * 1.06, RING_Y + math.cos(r) * 1.06, 0.0), (0.05, 0.05, 0.1), v.STEEL, 2, 0)
    return b


def build_ring(lod):
    b = kit.Builder(f"{ASSET_ID}_ring_emit_LOD{lod}")
    p.zring(b, (0, RING_Y, 0), 1.0, 0.045, v.TEAL, lod)
    return b


def build_lamps(lod):
    b = kit.Builder(f"{ASSET_ID}_lamps_LOD{lod}")
    v.ell(b, (POST_X, 3.62, 0.0), (0.09, 0.09, 0.09), v.LENS, 2.0, 2.0, lod)
    for s in (-1, 1):
        v.ell(b, (s * 0.9, 2.52, 0.34), (0.05, 0.04, 0.02), v.AMBER, 2.0, 2.0, lod)
    return b


def main():
    pivots = {
        "ring_pivot": (0.0, RING_Y, 0.0),
        "input_anchor": (0.0, 0.1, -1.0),
        "output_anchor": (0.0, 0.1, 1.0),
        "beacon_anchor": (POST_X, 3.62, 0.0),
        "status_anchor": (0.0, 3.1, 0.0),
    }
    p.build(ASSET_ID, {"body": build_body, "ring_emit": build_ring, "lamps": build_lamps}, pivots)


main()
