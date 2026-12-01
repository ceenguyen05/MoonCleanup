"""Shared helpers for the M2-W6/W7 logistics, production and power scripts (puck_former, glide_rail, cargo_kit, field_gate,
remote_assay, bead_kiln, tile_sinterer, sun_sprig, sun_fan, heliostat, night_cell, power_pole).

Same method as the vehicles and robots: procedural headless-Blender modelling in the game frame (+Z forward = output side,
+Y up, +X right, origin = ground point under the machine), Brightside palette baked into COLOR_0 as linear albedo x vertex
AO, one vertex-colour material, no textures. This module re-exports `assets/models/vehicles/vehicle_lib.py` (primitives,
palette, `build_vehicle`), extends the palette with ORANGE (kiln hot glass) and SOLAR (cell blue), and adds a general
rotation wrapper (`xf`) plus panel/fan helpers.

Kits with several templates keep each piece at its own x offset (and name that offset as a `<piece>_pivot`) so the
per-LOD AO bake never lets coincident pieces shade each other; the client bakes every mesh relative to its pivot.

Original procedural code for Clean The Moon!; no external meshes.
"""

import math
import os
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "vehicles"))

import vehicle_lib as v  # noqa: E402

kit = v.kit
lib = v.lib

ORANGE, SOLAR = 14, 15
v.ORANGE, v.SOLAR = ORANGE, SOLAR  # scripts address every slot through `v`
v.HEX[ORANGE] = 0xFF6A1F
v.HEX[SOLAR] = 0x1B2C52


def _rot(p, about, yaw, pitch, roll):
    x, y, z = p[0] - about[0], p[1] - about[1], p[2] - about[2]
    if roll:
        c, s = math.cos(roll), math.sin(roll)
        x, y = x * c - y * s, x * s + y * c
    if pitch:
        c, s = math.cos(pitch), math.sin(pitch)
        y, z = y * c - z * s, y * s + z * c
    if yaw:
        c, s = math.cos(yaw), math.sin(yaw)
        x, z = x * c + z * s, -x * s + z * c
    return (x + about[0], y + about[1], z + about[2])


def xf(b, fn, about=(0.0, 0.0, 0.0), yaw=0.0, pitch=0.0, roll=0.0):
    """Run `fn()` (adds shells to builder `b` in the game frame) then rotate what it added about `about`.

    Order: roll about Z, pitch about X (same as v.box rot_x: positive pitch LOWERS +Z), then yaw about Y (+yaw turns +Z
    toward +X)."""
    n0 = len(b.verts)
    fn()
    for i in range(n0, len(b.verts)):
        bx, by, bz = b.verts[i]
        game = (bx, bz, -by)  # inverse of v.P
        gx, gy, gz = _rot(game, about, yaw, pitch, roll)
        b.verts[i] = v.P(gx, gy, gz)


def slab(b, center, half, slot, lod=0, bevel=0.02, yaw=0.0, pitch=0.0, roll=0.0):
    """Chamfered box with a full rotation about its own centre."""
    xf(b, lambda: v.box(b, center, half, slot, lod, bevel), center, yaw, pitch, roll)


def zring(b, center, radius, minor, slot, lod, scale=(1.0, 1.0)):
    """Torus whose axis is the game Z axis (a ring seen face-on from +Z)."""
    from mathutils import Matrix

    nu, nv = (36, 8) if lod == 0 else (24, 6) if lod == 1 else (14, 4)
    b.add_torus(v.P(*center), radius, minor, slot, 0, nu, nv, scale, Matrix.Rotation(math.pi / 2.0, 4, "X"))


def zdisc(b, center, radius, depth, slot, lod, nu=None):
    """Round plate with its axis along game Z (centre = middle of the thickness)."""
    n = nu if nu is not None else (36, 24, 14)[lod]
    v.rod(b, (center[0], center[1], center[2] - depth / 2.0), (center[0], center[1], center[2] + depth / 2.0), radius, slot, lod, nu=n)


def solar_panel(b, center, size, lod, yaw=0.0, pitch=0.0, frame=0.04, thick=0.035, cells=(4, 3)):
    """Framed solar panel: ivory frame, dark cell slab, steel cell gridlines (LOD0 only). size = (width x, length z)."""
    w, l = size[0] / 2.0, size[1] / 2.0

    def build():
        cx, cy, cz = center
        v.box(b, (cx, cy, cz), (w, thick, l), v.IVORY, lod, 0.01)
        v.box(b, (cx, cy + thick * 0.55, cz), (w - frame, thick * 0.5, l - frame), v.SOLAR, lod, 0.004)
        if lod == 0:
            top = cy + thick * 1.06
            for i in range(1, cells[0]):
                x = cx - (w - frame) + 2.0 * (w - frame) * i / cells[0]
                v.box(b, (x, top, cz), (0.006, 0.003, l - frame), v.STEEL, 2, 0)
            for j in range(1, cells[1]):
                z = cz - (l - frame) + 2.0 * (l - frame) * j / cells[1]
                v.box(b, (cx, top, z), (w - frame, 0.003, 0.006), v.STEEL, 2, 0)

    xf(b, build, center, yaw, pitch)


def build(asset_id, pieces, pivots, ao_distance=0.25):
    return v.build_vehicle(asset_id, pieces, pivots, ao_distance=ao_distance)
