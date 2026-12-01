"""Source script: remote_assay (Remote Assay, M2-W6: a field Assay Counter you can place anywhere).

A teal-footed pedestal with a grated weighing deck, a tilted readout head (flip-digit window, runtime lights it) and a small
probe arm that scans over the deck, plus a whip antenna to the outpost. 1.2 x 1.6 x 1.6 m.
Game frame: +Z = front (the operator side), +Y up, +X right, origin = ground point under the deck.

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    body     feet, pedestal, deck, readout housing, antenna
    probe    scan arm + sensor head (pivot probe_pivot: yaw about Y to sweep the deck)
    screen   readout window (runtime: emissive lumen gold)
    lamps    status lights (lens)
Empties: probe_pivot, deck_anchor (deck top centre), readout_anchor, status_anchor.

    blender --background --python assets/models/production/remote_assay.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import production_lib as p  # noqa: E402

v = p.v
kit = p.kit

ASSET_ID = "remote_assay"
DECK_Y = 0.95


def build_body(lod):
    b = kit.Builder(f"{ASSET_ID}_body_LOD{lod}")
    v.box(b, (0, 0.06, 0.0), (0.6, 0.06, 0.55), v.TEAL_DEEP, lod, 0.02)  # foot plate
    v.box(b, (0, 0.5, -0.1), (0.38, 0.4, 0.28), v.IVORY, lod, 0.035)  # pedestal
    v.box(b, (0, 0.5, 0.19), (0.3, 0.3, 0.012), v.TEAL, lod, 0.004)  # front plate
    v.box(b, (0, DECK_Y - 0.03, 0.05), (0.52, 0.04, 0.4), v.STEEL, lod, 0.02)  # deck frame
    v.box(b, (0, DECK_Y, 0.05), (0.46, 0.015, 0.34), v.GRAPHITE, lod, 0.006)  # grated deck
    if lod == 0:
        for k in range(-3, 4):
            v.box(b, (k * 0.12, DECK_Y + 0.018, 0.05), (0.008, 0.005, 0.32), v.STEEL, 2, 0)
    v.box(b, (0, 1.2, -0.28), (0.34, 0.26, 0.1), v.IVORY, lod, 0.03)  # readout head, tilted back
    p.slab(b, (0, 1.22, -0.2), (0.3, 0.2, 0.04), v.TEAL, lod, 0.012, pitch=-0.42)
    v.rod(b, (0.3, 1.0, -0.3), (0.34, 1.9, -0.4), 0.012, v.GRAPHITE, lod, nu=(8, 6, 6)[lod])  # whip antenna
    v.ell(b, (0.34, 1.93, -0.4), (0.025, 0.025, 0.025), v.AMBER, 2.0, 2.0, 2)
    return b


def build_probe(lod):
    b = kit.Builder(f"{ASSET_ID}_probe_LOD{lod}")
    v.rod(b, (-0.42, DECK_Y, -0.2), (-0.42, DECK_Y + 0.5, -0.2), 0.03, v.STEEL, lod, nu=(10, 8, 6)[lod])  # mast
    v.rod(b, (-0.42, DECK_Y + 0.5, -0.2), (0.0, DECK_Y + 0.5, 0.05), 0.022, v.STEEL, lod, nu=(10, 8, 6)[lod])  # arm
    v.tube(b, [(0.0, DECK_Y + 0.5, 0.05), (0.0, DECK_Y + 0.38, 0.05), (0.0, DECK_Y + 0.3, 0.05)], [0.045, 0.045, 0.012], v.GRAPHITE, lod, (False, False), nu=(12, 8, 6)[lod])
    v.ell(b, (0.0, DECK_Y + 0.28, 0.05), (0.02, 0.012, 0.02), v.TEAL, 2.0, 2.0, lod)
    return b


def build_screen(lod):
    b = kit.Builder(f"{ASSET_ID}_screen_LOD{lod}")
    p.slab(b, (0, 1.235, -0.17), (0.26, 0.15, 0.006), v.LENS, lod, 0.002, pitch=-0.42)
    return b


def build_lamps(lod):
    b = kit.Builder(f"{ASSET_ID}_lamps_LOD{lod}")
    for s in (-1, 1):
        v.ell(b, (s * 0.26, 0.74, 0.2), (0.025, 0.025, 0.012), v.LENS, 2.0, 2.0, lod)
    return b


def main():
    pivots = {
        "probe_pivot": (-0.42, DECK_Y + 0.25, -0.2),
        "deck_anchor": (0.0, DECK_Y + 0.02, 0.05),
        "readout_anchor": (0.0, 1.22, -0.17),
        "status_anchor": (0.0, 2.1, -0.1),
    }
    p.build(
        ASSET_ID,
        {"body": build_body, "probe": build_probe, "screen": build_screen, "lamps": build_lamps},
        pivots,
    )


main()
