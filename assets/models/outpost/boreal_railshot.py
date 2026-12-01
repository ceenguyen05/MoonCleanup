"""Source script: boreal_railshot (Outpost Boreal Railshot launcher, VM-10, art-direction 7.2).

A 60 m inclined coil rail on an A-frame truss, built with the same kitbash library and Brightside trim sheet v1 UV
layout as boreal_hero_kit, so at runtime the static parts share the hero kit's trim material (the loader swaps the
placeholder `trim_boreal_v1`; this GLB carries no textures). The coil glow bands carry their own material
(`railshot_coil_glow`) so the client can light each coil in sequence.

One hierarchy, pivot = launcher foot on the ground, +X = launch heading (horizontal), Z up in Blender (Y up in glTF).
Every named part below is an empty (the driver moves it) holding mesh children `<part>_LOD0..2` (coils: `_LOD0` only),
inside the outpostRailshot budget (40k / 20k / 10k triangles per level, tools/asset-pipeline/src/budgets/budgets.ts). The geometry matches the machine driver (apps/client/src/visuals/outpost/machines.ts):
rail incline 20 deg, rail origin 1.0 m above the foot, 60 m long, 12 coils at s = 3 + i * 54 / 11, legs at
s = 8, 18, 28, 38, 48, 57. Node names (the driver looks them up):

  railshot                 root empty (foot)
    railshot_base          static: pad, loader pit, breech pedestal, A-frame legs, power cabinets, rails, beacon
    railshot_loader        lift deck in the loader pit (moves up with the next sled)
    railshot_rail          the inclined rail (pivot at the rail origin, local +X along the rail): girder, guide rails,
                           lower truss chord and lattice, coil flanges
      railshot_coil_00..11 charge coil glow bands (local +X = rail axis), material railshot_coil_glow
      railshot_breech      breech block at s = -0.9 (recoils along local -X)
      railshot_cradle      the sled carrier at s = 0 (slides along local +X by s metres)
      railshot_muzzle      muzzle collar at s = 60 (kicks on exit)
      railshot_muzzle_tip  anchor empty (sled exit point)
    railshot_vent          anchor empty (cradle cold-gas vent at the breech)

Original procedural asset for Clean The Moon!; no external meshes or textures.

    blender --background --python assets/models/outpost/boreal_railshot.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.dont_write_bytecode = True  # keep __pycache__ out of the repo

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "tools", "asset-pipeline", "src", "blender"))

import bmesh  # noqa: E402
import bpy  # noqa: E402
from mathutils import Matrix, Vector  # noqa: E402

import ctm_kit as kitlib  # noqa: E402
import ctm_lib as lib  # noqa: E402
import ctm_trim as trim  # noqa: E402

ASSET_ID = "boreal_railshot"
CLASS = "outpostRailshot"
# Per exported LOD0..2: (kit detail level (ctm_kit.DETAIL), vertex-AO loop step in m or None, coil-flange segments or
# None). The 60 m base and rail start one detail level down with coarser AO loops and flanges (their long boxes, tubes
# and 24 flange rings dominate the count); the small moving parts keep full detail at LOD0. Coils: one level (the
# client instances coil 0's LOD0 geometry for all 12).
BASE_LEVELS = ((1, 1.2, None), (2, None, None), (2, None, None))
RAIL_LEVELS = ((1, 2.0, 24), (1, 8.0, 16), (2, None, 12))
SMALL_LEVELS = ((0, None, None), (1, None, None), (2, None, None))
COIL_LEVELS = ((1, None, None),)

RAIL_ANGLE = math.radians(20.0)
RAIL_LEN = 60.0
RAIL_BASE = 1.0
COILS = 12
LEGS = (8.0, 18.0, 28.0, 38.0, 48.0, 57.0)
CA, SA = math.cos(RAIL_ANGLE), math.sin(RAIL_ANGLE)
# Rail-local section (X along the rail, Z perpendicular up, Y sideways); the sled line is z = 0.
GIRDER_TOP, GIRDER_BOT = -0.90, -1.60
CHORD_Z = -2.70
COIL_R_IN, COIL_R_OUT = 0.70, 0.86
GIRDER_START = 3.2


def T(x, y, z):
    return Matrix.Translation((x, y, z))


def RY(angle):
    return Matrix.Rotation(angle, 4, "Y")


def coil_s(i):
    return 3.0 + i * (RAIL_LEN - 6.0) / (COILS - 1)


def rail_world(s, z=0.0):
    """Blender-space (x, z) of the rail-local point (s, *, z)."""
    return s * CA - z * SA, RAIL_BASE + s * SA + z * CA


def axis_x(x, y=0.0, z=0.0):
    """Lathe frame: local X (the lathe axis) along the rail-local X."""
    return T(x, y, z)


# ------------------------------------------------------------------------------------------- static base


def base(kit):
    d = kit.detail
    # Foundation pad around the breech and loader, deck top, hazard edge at the launch end.
    kit.box((7.0, 5.2, 0.22), T(0.6, 0, 0.11), "teal_deep", bevel=0.03)
    kit.box((6.6, 4.8, 0.04), T(0.6, 0, 0.24), "deck", bevel=0.01)
    kit.box((0.16, 4.6, 0.03), T(3.95, 0, 0.255), "hazard", bevel=0.006)
    kit.box((0.16, 4.6, 0.03), T(-2.75, 0, 0.255), "hazard", bevel=0.006)
    # Loader pit frame around a 1.7 x 0.9 opening (the next sled rises out of it at x = 0).
    for sy in (-1.0, 1.0):
        kit.box((2.3, 0.30, 0.50), T(0, sy * 0.60, 0.25 + 0.25), "teal", bevel=0.025)
        kit.box((2.1, 0.04, 0.03), T(0, sy * 0.76, 0.62), "emit_amber", bevel=0.004)
    kit.box((0.30, 1.50, 0.50), T(1.0, 0, 0.5), "teal", bevel=0.025)  # front wall (the breech closes the back)
    kit.box((1.70, 0.90, 0.04), T(0, 0, 0.02), "graphite", bevel=0.01)  # pit floor shadow
    # Lift guide posts at the pit corners.
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            kit.box((0.10, 0.10, 1.10), T(sx * 0.95, sy * 0.55, 0.80), "steel", bevel=0.012)
    # Breech pedestal: plinth under the first metres of rail (the girder starts at s = 3.2).
    px, pz = rail_world(GIRDER_START, GIRDER_BOT)
    kit.box((1.4, 1.6, pz + 0.1), T(px - 0.2, 0, (pz + 0.1) * 0.5), "panel", bevel=0.03)
    kit.box((1.5, 1.7, 0.10), T(px - 0.2, 0, pz + 0.05), "teal", bevel=0.02)
    # A-frame legs under the truss chord, splayed with height, with cross braces and foot pads.
    for s in LEGS:
        lx, top = rail_world(s, CHORD_Z - 0.09)
        top += 0.05
        spread = 0.9 + 0.12 * top
        for sy in (-1.0, 1.0):
            kit.beam((lx, sy * spread, 0.25), (lx, sy * 0.45, top), 0.34, 0.34, "teal", bevel=0.03, up=(1.0, 0.0, 0.0))
            kit.box((0.9, 0.9, 0.25), T(lx, sy * spread, 0.125), "graphite", bevel=0.03)
            if d["bolts"]:
                for bx2 in (-0.3, 0.3):
                    kit.bolt(kitlib.frame_x((lx + bx2, sy * spread, 0.25), (0.0, 0.0, 1.0)), radius=0.03, height=0.03)
        kit.box((0.5, 1.4, 0.30), T(lx, 0, top - 0.10), "teal_deep", bevel=0.03)  # saddle under the girder
        braces = max(1, int(top / 5.0))
        for k in range(1, braces + 1):
            z = top * k / (braces + 1)
            w = spread + (0.45 - spread) * ((z - 0.25) / (top - 0.25))
            kit.box((0.18, 2.0 * w, 0.18), T(lx, 0, z), "steel", bevel=0.015)
            if k < braces:
                z2 = top * (k + 1) / (braces + 1)
                w2 = spread + (0.45 - spread) * ((z2 - 0.25) / (top - 0.25))
                kit.beam((lx, -w, z), (lx, w2, z2), 0.10, 0.10, "steel", bevel=0.01, up=(1.0, 0.0, 0.0))
    # Power cabinets beside the breech (charge capacitors), cable trays to the rail.
    for k, sy in enumerate((-1.0, 1.0)):
        cy = sy * 1.85
        kit.box((1.6, 0.8, 1.6), T(-0.6, cy, 0.24 + 0.80), "panel", bevel=0.03)
        kit.box((1.7, 0.9, 0.08), T(-0.6, cy, 0.24 + 1.64), "teal", bevel=0.02)
        kit.box((0.04, 0.6, 0.12), T(-0.6, cy - sy * 0.41, 1.30), "teal_deep", bevel=0.008)
        kit.box((0.02, 0.5, 0.05), T(-0.6, cy - sy * 0.425, 1.30), "emit_teal", bevel=0.003)
        for j in range(3):
            kit.box((0.30, 0.02, 0.06), T(-1.05 + 0.45 * j, cy - sy * 0.41, 0.70), "emit_amber" if j == k else "graphite", bevel=0.003)
        kit.tube([(0.2, cy - sy * 0.4, 1.6), (0.9, cy - sy * 0.4, 1.6), (1.6, sy * 0.62, 1.1)], 0.07, "graphite", corner=0.3)
    # Yellow safety rail around the loader pit's open sides (safety colour: grab rails only).
    for sy in (-1.0, 1.0):
        kit.tube([(-1.4, sy * 1.1, 0.24), (-1.4, sy * 1.1, 1.20), (1.4, sy * 1.1, 1.20), (1.4, sy * 1.1, 0.24)], 0.03, "yellow", corner=0.08)
    # Status beacon on the left cabinet.
    kit.disc(0.0, 0.12, 0.12, "graphite", kitlib.frame_x((-0.6, -1.85, 1.92), (0.0, 0.0, 1.0)), chamfer=0.01)
    kit.disc(0.0, 0.16, 0.09, "emit_amber", kitlib.frame_x((-0.6, -1.85, 2.04), (0.0, 0.0, 1.0)), chamfer=0.03)


def loader(kit):
    # Lift deck (origin = deck top centre) with a yellow leading edge and two cradle chocks.
    kit.box((1.55, 0.78, 0.07), T(0, 0, -0.035), "graphite", bevel=0.012)
    kit.box((1.55, 0.05, 0.05), T(0, 0.37, -0.02), "yellow", bevel=0.01)
    kit.box((1.55, 0.05, 0.05), T(0, -0.37, -0.02), "yellow", bevel=0.01)
    kit.box((0.10, 0.08, 0.38), T(0, 0, -0.26), "steel", bevel=0.01)  # ram


# ------------------------------------------------------------------------------------------ inclined rail


def rail(kit):
    d = kit.detail
    length = RAIL_LEN - GIRDER_START
    mid = GIRDER_START + length * 0.5
    gz = (GIRDER_TOP + GIRDER_BOT) * 0.5
    gh = GIRDER_TOP - GIRDER_BOT
    # Box girder (teal deep) with an ivory top cap and a teal side band.
    kit.box((length, 1.10, gh), T(mid, 0, gz), "teal_deep", bevel=0.03)
    kit.box((length, 1.16, 0.08), T(mid, 0, GIRDER_TOP + 0.02), "ivory", bevel=0.02)
    for sy in (-1.0, 1.0):
        kit.box((length - 0.4, 0.03, 0.14), T(mid, sy * 0.565, gz), "teal", bevel=0.008)
    # Breech section: sloped block from the pedestal to the girder (the first metres of rail).
    kit.box((GIRDER_START + 0.6, 1.10, gh + 0.2), T((GIRDER_START - 0.6) * 0.5, 0, gz - 0.1), "panel", bevel=0.03)
    # Guide rails the cradle rides on (inside the coils), on a web plate down to the girder. They start past the loader
    # pit (the next sled rises out of it into the breech).
    r0, r1 = 0.8, RAIL_LEN + 0.5
    rl, rm = r1 - r0, (r0 + r1) * 0.5
    for sy in (-1.0, 1.0):
        kit.box((rl, 0.10, 0.10), T(rm, sy * 0.28, -0.26), "steel", bevel=0.012)
    kit.box((rl, 0.08, -GIRDER_TOP - 0.30), T(rm, 0, (GIRDER_TOP - 0.30) * 0.5), "graphite", bevel=0.01)
    kit.box((rl, 0.64, 0.06), T(rm, 0, -0.33), "graphite", bevel=0.01)  # rail bed
    # Lower truss chord and lattice (the "truss" of art-direction 7.2); starts where it clears the ground.
    t0, t1 = 6.5, RAIL_LEN - 1.5
    for sy in (-1.0, 1.0):
        kit.tube([(t0, sy * 0.45, CHORD_Z), (t1, sy * 0.45, CHORD_Z)], 0.09, "steel", corner=0.0)
    bays = int((t1 - t0) / 3.0)
    for k in range(bays + 1):
        x = t0 + (t1 - t0) * k / bays
        for sy in (-1.0, 1.0):
            kit.beam((x, sy * 0.45, CHORD_Z), (x, sy * 0.50, GIRDER_BOT), 0.08, 0.08, "steel", bevel=0.008, up=(1.0, 0.0, 0.0))
            if k < bays:
                x2 = t0 + (t1 - t0) * (k + 1) / bays
                lo, hi = (x, x2) if k % 2 == 0 else (x2, x)
                kit.beam((lo, sy * 0.45, CHORD_Z), (hi, sy * 0.50, GIRDER_BOT), 0.07, 0.07, "steel", bevel=0.008, up=(0.0, 0.0, 1.0))
        kit.box((0.08, 0.98, 0.08), T(x, 0, CHORD_Z), "steel", bevel=0.008)
    # Cable conduit along the girder's left side.
    kit.tube([(0.0, -0.66, gz - 0.1), (RAIL_LEN - 1.0, -0.66, gz - 0.1)], 0.06, "graphite", corner=0.0)
    # Coil flanges (teal) either side of every glow band, with a mount block down to the girder.
    for i in range(COILS):
        s = coil_s(i)
        for a0, a1 in ((-0.24, -0.14), (0.14, 0.24)):
            kit.ring(s + a0, s + a1, COIL_R_IN - 0.04, 0.98, "teal", axis_x(0.0), chamfer=0.012, segs=kit.flange_segs, inner=True)
        kit.box((0.48, 0.70, 0.20), T(s, 0, GIRDER_TOP - 0.02 + 0.10 - 0.06), "teal_deep", bevel=0.02)
        if d["bolts"]:
            for sy in (-1.0, 1.0):
                kit.bolt(kitlib.frame_x((s, sy * 0.36, GIRDER_TOP + 0.14), (0.0, 0.0, 1.0)), radius=0.025, height=0.02)
    # Hazard bands on the girder near the breech, end stop at the muzzle side.
    kit.box((0.30, 1.18, 0.03), T(GIRDER_START + 0.4, 0, GIRDER_TOP + 0.075), "hazard", bevel=0.006)
    kit.box((0.6, 1.2, gh + 0.2), T(RAIL_LEN - 0.3, 0, gz - 0.1), "panel", bevel=0.03)


def coil(kit):
    # Glow band around the bore (origin = coil centre on the rail axis, lathe axis = rail-local X).
    kit.ring(-0.12, 0.12, COIL_R_IN, COIL_R_OUT, "emit_teal", axis_x(0.0), chamfer=0.01, inner=True)


def breech(kit):
    d = kit.detail
    kit.box((1.0, 1.20, 1.0), T(0, 0, 0), "teal_deep", bevel=0.04)
    kit.box((0.12, 1.26, 1.06), T(0.45, 0, 0), "graphite", bevel=0.02)
    kit.ring(0.50, 0.62, 0.36, 0.52, "steel", axis_x(0.0), chamfer=0.012, inner=True)
    kit.box((0.8, 0.02, 0.10), T(-0.05, 0.61, 0.25), "emit_teal", bevel=0.004)
    kit.box((0.8, 0.02, 0.10), T(-0.05, -0.61, 0.25), "emit_teal", bevel=0.004)
    kit.tube([(-0.30, 0.62, -0.20), (-0.30, 0.74, -0.20), (0.20, 0.74, -0.20), (0.20, 0.62, -0.20)], 0.025, "yellow", corner=0.05)
    if d["bolts"]:
        for sy in (-1.0, 1.0):
            for sz in (-1.0, 1.0):
                kit.bolt(kitlib.frame_x((0.51, sy * 0.48, sz * 0.38), (1.0, 0.0, 0.0)), radius=0.03, height=0.025)


def cradle(kit):
    # Sled carrier, 1.3 x 0.46 x 0.42 around the rail line (origin = its centre on the sled line).
    kit.box((1.10, 0.44, 0.30), T(-0.05, 0, 0.04), "ivory", bevel=0.03)
    kit.box((0.30, 0.40, 0.24), T(0.62, 0, 0.02) @ RY(0.35), "teal", bevel=0.03)  # nose wedge
    kit.box((1.20, 0.46, 0.06), T(0, 0, -0.15), "graphite", bevel=0.012)  # skid plate on the guide rails
    kit.box((0.04, 0.42, 0.08), T(-0.61, 0, 0.04), "teal_deep", bevel=0.008)
    kit.box((0.02, 0.30, 0.04), T(-0.635, 0, 0.04), "emit_amber", bevel=0.003)  # tail light
    kit.box((0.70, 0.02, 0.06), T(0.0, 0.225, 0.08), "emit_teal", bevel=0.003)
    kit.box((0.70, 0.02, 0.06), T(0.0, -0.225, 0.08), "emit_teal", bevel=0.003)
    kit.box((0.36, 0.30, 0.06), T(-0.15, 0, 0.21), "teal_deep", bevel=0.01)  # cargo hatch


def muzzle(kit):
    # Collar (origin = s 60 on the rail axis): flared teal ring, ivory sleeve, glow lip, flare vanes.
    kit.ring(-0.40, 0.90, 0.66, 1.02, "panel", axis_x(0.0), chamfer=0.02, inner=True)
    kit.ring(0.90, 1.20, 0.70, 1.18, "teal", axis_x(0.0), chamfer=0.02, inner=True)
    kit.ring(1.20, 1.26, 0.74, 1.10, "emit_teal", axis_x(0.0), chamfer=0.005, inner=True)
    kit.ring(-0.50, -0.40, 0.66, 1.06, "teal_deep", axis_x(0.0), chamfer=0.01, inner=True)
    for k in range(4):
        a = math.pi * 0.25 + k * math.pi * 0.5
        y, z = math.cos(a) * 1.10, math.sin(a) * 1.10
        frame = T(0.30, y, z) @ Matrix.Rotation(a, 4, "X")
        kit.box((1.0, 0.26, 0.06), frame, "graphite", bevel=0.01)  # local Y is radial after the X rotation


# ---------------------------------------------------------------------------------------------- assembly


def placeholder_material():
    """Named stand-in for trim_boreal_v1 (vertex AO -> base colour so COLOR_0 exports); the client swaps it."""
    material = bpy.data.materials.new("trim_boreal_v1")
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    ao = nodes.new("ShaderNodeVertexColor")
    links.new(ao.outputs["Color"], bsdf.inputs["Base Color"])
    return material


def coil_material():
    material = bpy.data.materials.new("railshot_coil_glow")
    material.use_nodes = True
    bsdf = material.node_tree.nodes.get("Principled BSDF")
    teal = (0.035, 0.75, 0.65, 1.0)
    bsdf.inputs["Base Color"].default_value = (0.02, 0.12, 0.11, 1.0)
    bsdf.inputs["Emission Color"].default_value = teal
    bsdf.inputs["Emission Strength"].default_value = 0.3
    bsdf.inputs["Roughness"].default_value = 0.4
    return material


def main():
    args = lib.cli_args()
    steps = lib.Steps()
    lib.reset_scene()
    lib.ensure_world(0.8)
    sheet = trim.TrimSheet(trim.STRIPS_V1)
    trim_mat = placeholder_material()
    glow_mat = coil_material()

    def empty(name, parent=None, matrix=None):
        obj = bpy.data.objects.new(name, None)
        bpy.context.scene.collection.objects.link(obj)
        if parent is not None:
            obj.parent = parent
        if matrix is not None:
            obj.matrix_basis = matrix
        return obj

    def part(name, build, levels, parent, matrix, material, v_bands=0.15):
        """Driver empty `name` (rest transform) with one mesh child `<name>_LOD<n>` per kit detail level in `levels`."""
        holder = empty(name, parent, matrix)
        lods, shares = [], None
        for n, (lod, ao_step, flange_segs) in enumerate(levels):
            kit = kitlib.Kit(sheet, lod, v_bands=v_bands, ao_step=ao_step)
            kit.flange_segs = flange_segs
            build(kit)
            if n == 0:
                shares = kit.area_shares()
            obj = kit.to_object(f"{name}_LOD{n}")
            lib.triangulate(obj)
            lib.shade(obj, sharp_angle_deg=50.0, weighted=True)
            lib.assign_material(obj, material)
            obj["ctm_piece"] = ASSET_ID
            obj["ctm_class"] = CLASS
            obj.parent = holder
            obj.matrix_basis = Matrix.Identity(4)
            lods.append(obj)
        return holder, lods, shares

    root = empty("railshot")
    holders, trim_meshes, glow_meshes, shares = [], [], [], {}

    def add(name, build, levels, parent, matrix, material, v_bands=0.15, key=None):
        holder, lods, part_shares = part(name, build, levels, parent, matrix, material, v_bands)
        holders.append(holder)
        (glow_meshes if material is glow_mat else trim_meshes).extend(lods)
        if key is not None:
            shares[key] = part_shares
        return holder

    add("railshot_base", base, BASE_LEVELS, root, Matrix.Identity(4), trim_mat, key="base")
    add("railshot_loader", loader, SMALL_LEVELS, root, T(0, 0, 0.0), trim_mat)
    rail_matrix = T(0, 0, RAIL_BASE) @ RY(-RAIL_ANGLE)
    rail_obj = add("railshot_rail", rail, RAIL_LEVELS, root, rail_matrix, trim_mat, key="rail")
    for i in range(COILS):
        # One level: the client draws the 12 coils as one InstancedMesh of coil 0's LOD0 geometry.
        add(f"railshot_coil_{i:02d}", coil, COIL_LEVELS, rail_obj, T(coil_s(i), 0, 0), glow_mat, v_bands=0.0)
    for name, build, at in (("railshot_breech", breech, -0.9), ("railshot_cradle", cradle, 0.0), ("railshot_muzzle", muzzle, RAIL_LEN)):
        add(name, build, SMALL_LEVELS, rail_obj, T(at, 0, 0), trim_mat)
    anchors = [
        empty("railshot_muzzle_tip", rail_obj, T(RAIL_LEN + 1.3, 0, 0)),
        empty("railshot_vent", root, T(-0.9, 0, 0.7)),
    ]
    steps.mark("geometry")

    bpy.context.view_layer.update()
    ground_bm = bmesh.new()
    bmesh.ops.create_grid(ground_bm, x_segments=1, y_segments=1, size=80.0)
    ground = lib.object_from_bmesh("ctm_ground", ground_bm)
    meshes = trim_meshes + glow_meshes
    for obj in trim_meshes:
        for other in meshes:
            other.hide_render = other is not obj
        lib.bake_vertex_ao(obj, samples=24)
    for obj in meshes:
        obj.hide_render = False
    bpy.data.objects.remove(ground)
    steps.mark("vertex AO bake")

    raw_bytes = lib.export_glb(args.out, [root] + holders + meshes + anchors, vertex_color=True)
    steps.mark("glTF export")
    triangles = {obj.name: lib.triangle_count(obj) for obj in meshes}
    lod_totals = [sum(t for name, t in triangles.items() if name.endswith(f"_LOD{n}")) for n in range(3)]
    metrics = {
        "id": ASSET_ID,
        "class": CLASS,
        "triangles": triangles,
        "totalTriangles": sum(triangles.values()),
        "lodTriangles": lod_totals,
        "paletteAreaShares": shares,
        "materials": 2,
        "textures": 0,
        "rawGlbBytes": raw_bytes,
        "steps": steps.items,
        "blenderSeconds": steps.total(),
    }
    lib.write_report(args.report, metrics)
    print(f"[ctm] {ASSET_ID}: LOD triangles {lod_totals}; raw {raw_bytes} bytes, {steps.total()}s")


main()
