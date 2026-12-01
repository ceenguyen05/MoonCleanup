"""Shared helpers for the M2-W4/W5 robot scripts (sandpiper, plover, albatross, roost, nest, bale_chute).

Same method as the vehicles: procedural headless-Blender modelling in the game frame (+Z forward, +Y up, +X right, origin =
ground point under the body), Brightside palette baked into COLOR_0 as linear albedo x vertex AO, one vertex-colour material,
no textures. This module re-exports `assets/models/vehicles/vehicle_lib.py` (primitives, palette, `build_vehicle`) and adds the
bird-robot helpers: backward-knee legs with three-toed feet, brush beaks, solar-panel wing sections.

Instanced pieces (thigh, shin, beak, wing, landing leg, pad, roller) are ONE template modelled at the left/first pivot; the
runtime clones it at every pivot sharing the name prefix (mirroring the `_r` clones where the piece is asymmetric).

Original procedural code for Clean The Moon!; no external meshes.
"""

import os
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "vehicles"))

import vehicle_lib as v  # noqa: E402

kit = v.kit
lib = v.lib


def limb(b, pts, radii, slot, lod):
    """Round-ended bar through `pts` (game frame): leg segments, arms, necks."""
    v.tube(b, pts, radii, slot, lod, caps=(True, True), nu=(12, 8, 6)[lod], cap_rings=2 if lod < 2 else 1)


def foot(b, ankle, length, spread, r, slot, lod):
    """Three toes fanning forward from the ankle (one toe at LOD2), plus a short heel spur at LOD0."""
    x, y, z = ankle
    toes = (-1.0, 0.0, 1.0) if lod < 2 else (0.0,)
    for k in toes:
        v.rod(b, (x, y, z), (x + k * spread, r, z + length), r, slot, lod, (True, True), 1, nu=(8, 6, 5)[lod])
    if lod == 0:
        v.rod(b, (x, y, z), (x, r, z - length * 0.35), r, slot, lod, (True, True), 1, nu=8)


def brush(b, center, half, lod):
    """Brush beak head: bristle block with a darker tip row and a graphite holder bar on top."""
    cx, cy, cz = center
    hx, hy, hz = half
    v.box(b, center, half, v.BRISTLE, lod, 0.008)
    if lod < 2:
        v.box(b, (cx, cy - hy * 0.55, cz), (hx * 1.01, hy * 0.5, hz * 1.01), v.BRISTLE_DARK, lod, 0.005)
    v.box(b, (cx, cy + hy + 0.006, cz), (hx * 1.04, 0.008, hz * 1.1), v.GRAPHITE, lod, 0.003)


def panel(b, x0, x1, y, zc, chord, lod):
    """Solar-panel wing section spanning x0..x1 (either order): steel frame, teal-deep cells, graphite cell lines."""
    xm, hx, hz = (x0 + x1) / 2.0, abs(x1 - x0) / 2.0, chord / 2.0
    v.box(b, (xm, y, zc), (hx, 0.02, hz), v.STEEL, lod, 0.008)
    v.box(b, (xm, y + 0.005, zc), (hx - 0.02, 0.018, hz - 0.02), v.TEAL_DEEP, lod, 0.004)
    if lod == 0:
        n = max(2, int(hx * 2 / 0.16))
        for i in range(1, n):
            x = xm - hx + 0.02 + (2 * hx - 0.04) * i / n
            v.box(b, (x, y + 0.0235, zc), (0.004, 0.002, hz - 0.025), v.GRAPHITE, lod, 0.0)
        v.box(b, (xm, y + 0.0235, zc), (hx - 0.025, 0.002, 0.004), v.GRAPHITE, lod, 0.0)


def ring_points(count, radius, y, start=0.0):
    """Points on a circle in the XZ plane, k = 0 at +Z (clockwise seen from above), as game-frame tuples."""
    import math

    return [
        (radius * math.sin(start + 2.0 * math.pi * k / count), y, radius * math.cos(start + 2.0 * math.pi * k / count))
        for k in range(count)
    ]


def build(asset_id, pieces, pivots, ao_distance):
    """Build, bake and export one robot (pieces: {name: fn(lod) -> Builder}; pivots: {name: (x, y, z)} game frame)."""
    return v.build_vehicle(asset_id, pieces, pivots, ao_distance=ao_distance)
