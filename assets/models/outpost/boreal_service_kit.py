"""Source script: boreal_service_kit (Outpost Boreal hardware kit part 2, M1-W6-T05).

Three pieces in one GLB, built with the same kitbash library and Brightside trim sheet v1 UV layout as
boreal_hero_kit (part 1), so at runtime they share the hero kit's trim material and textures (the loader swaps the
placeholder material for the hero material; this GLB carries no textures):

  requisitions_desk  kiosk counter with a tilted screen and a tool display rack behind it (art-direction 7.2)
  ops_console        faceted curved screen wall (5 panels, department colour bands) over a sloped control desk (7.2)
  motor_pool         garage with an open roll-up door, fleet number "01", interior work lights (7.2)

Each piece is `<piece>_LOD0..2` (pivot = ground centre, +X = the piece's front: where the custodian stands to use it,
the garage door) plus anchor empties (`<piece>_<anchor>`). Safety yellow only on grab rails, hazard edges and the
door's moving bottom bar (<= 10 %). Original procedural asset for Clean The Moon!; no external meshes or textures.

    blender --background --python assets/models/outpost/boreal_service_kit.py -- --out <raw.glb> --report <json> --texdir <dir>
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

ASSET_ID = "boreal_service_kit"
CLASS = "outpostModule"
UP = (0.0, 0.0, 1.0)
V_BANDS = {0: 0.4, 1: 0.15, 2: 0.1}  # lower than part 1: these pieces are large and mostly flat panels


def T(x, y, z):
    return Matrix.Translation((x, y, z))


def RZ(angle):
    return Matrix.Rotation(angle, 4, "Z")


def RY(angle):
    return Matrix.Rotation(angle, 4, "Y")


def vertical(origin):
    return kitlib.frame_x(origin, UP)


# -------------------------------------------------------------------------------------- Requisitions Desk

DESK_TOP = 1.06


def requisitions_desk(kit, lod, anchors):
    d = kit.detail
    # Counter: plinth, ivory body, teal corner posts, ivory top, front accent band with a status strip.
    kit.box((1.00, 2.60, 0.12), T(0, 0, 0.06), "graphite", bevel=0.02)
    kit.box((0.80, 2.40, 0.88), T(0, 0, 0.56), "panel", bevel=0.03)
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            kit.box((0.14, 0.14, 0.92), T(sx * 0.40, sy * 1.20, 0.58), "teal", bevel=0.03)
    kit.box((0.04, 2.26, 0.14), T(0.41, 0, 0.20), "teal_deep", bevel=0.01)
    kit.box((1.00, 2.60, 0.06), T(0, 0, DESK_TOP - 0.03), "ivory", bevel=0.02)
    kit.box((0.03, 2.20, 0.10), T(0.415, 0, 0.86), "teal", bevel=0.01)
    kit.box((0.02, 1.80, 0.025), T(0.432, 0, 0.86), "emit_teal", bevel=0.004)
    if d["bolts"]:
        for k in range(5):
            y = -0.9 + 0.45 * k
            kit.bolt(kitlib.frame_x((0.40, y, 0.36), (1.0, 0.0, 0.0)), radius=0.016, height=0.014)
    # Yellow grab rail along the customer edge (safety colour: grab rails only).
    kit.tube([(0.50, -1.05, 0.70), (0.60, -1.05, 0.70), (0.60, 1.05, 0.70), (0.50, 1.05, 0.70)], 0.022, "yellow", corner=0.06)

    # Tilted screen on a steel stand, facing the customer (+X), top leaning back.
    kit.beam((-0.15, 0.55, DESK_TOP), (-0.15, 0.55, 1.40), 0.08, 0.08, "steel", bevel=0.01, up=(1.0, 0.0, 0.0))
    frame = T(-0.10, 0.55, 1.62) @ RY(-0.35)
    kit.box((0.07, 0.84, 0.56), frame, "teal_deep", bevel=0.02)
    kit.box((0.015, 0.74, 0.46), frame @ T(0.04, 0, 0), "glass", bevel=0.004)
    kit.box((0.01, 0.62, 0.06), frame @ T(0.05, 0, 0.14), "emit_teal", bevel=0.003)
    kit.box((0.01, 0.30, 0.04), frame @ T(0.05, -0.16, -0.02), "emit_amber", bevel=0.003)
    anchors.append(("screen", (frame @ Vector((0.05, 0.0, 0.0))).to_3d()))
    # Card reader / small keypad block on the counter.
    kit.box((0.22, 0.30, 0.08), T(0.20, -0.65, DESK_TOP + 0.04), "graphite", bevel=0.015)
    kit.box((0.02, 0.18, 0.02), T(0.30, -0.65, DESK_TOP + 0.07), "emit_teal", bevel=0.003)

    # Tool display rack behind the counter: two teal posts, ivory back board, header sign, shelf, four peg slots.
    rx = -0.78
    for sy in (-1.0, 1.0):
        kit.box((0.12, 0.12, 2.40), T(rx, sy * 1.12, 1.20), "teal", bevel=0.025)
        kit.box((0.36, 0.30, 0.08), T(rx, sy * 1.12, 0.04), "graphite", bevel=0.015)
    kit.box((0.06, 2.12, 1.20), T(rx - 0.02, 0, 1.62), "panel", bevel=0.02)
    kit.box((0.16, 2.40, 0.26), T(rx, 0, 2.40), "teal_deep", bevel=0.03)
    kit.box((0.02, 2.00, 0.09), T(rx + 0.085, 0, 2.40), "emit_teal", bevel=0.004)
    kit.box((0.18, 2.36, 0.06), T(rx, 0, 2.56), "ivory", bevel=0.015)
    kit.box((0.32, 2.12, 0.03), T(rx + 0.15, 0, 1.06), "steel", bevel=0.008)
    for k in range(4):
        y = -0.78 + 0.52 * k
        kit.box((0.20, 0.04, 0.04), T(rx + 0.11, y, 2.02), "steel", bevel=0.008)
        kit.box((0.02, 0.36, 0.03), T(rx + 0.015, y, 1.16), "emit_teal" if k < 2 else "emit_amber", bevel=0.003)
        anchors.append((f"rack_{k}", Vector((rx + 0.12, y, 1.60))))
    anchors.append(("interact", Vector((1.00, 0.0, 0.0))))


# -------------------------------------------------------------------------------------------- Ops Console

ARC_CX = 1.6  # arc centre (where the user stands, roughly)
ARC_R = 2.6
PANELS = 5
PANEL_STEP = math.radians(24.0)
SCREEN_Z = 2.05


def ops_console(kit, lod, anchors):
    d = kit.detail
    # Platform: teal-deep plinth, deck top, hazard step edge at the front.
    kit.box((2.90, 5.00, 0.12), T(-0.15, 0, 0.06), "teal_deep", bevel=0.025)
    kit.box((2.70, 4.80, 0.04), T(-0.15, 0, 0.14), "ivory", bevel=0.01)
    kit.box((0.14, 4.20, 0.03), T(1.20, 0, 0.165), "hazard", bevel=0.006)

    width = 2.0 * ARC_R * math.sin(PANEL_STEP * 0.5) + 0.02
    for i in range(PANELS):
        a = (i - (PANELS - 1) * 0.5) * PANEL_STEP
        base = T(ARC_CX - ARC_R * math.cos(a), ARC_R * math.sin(a), 0.0) @ RZ(-a)
        # Rear ivory shell, graphite bezel, smoked glass face.
        kit.box((0.26, width, 1.44), base @ T(-0.18, 0, SCREEN_Z), "panel", bevel=0.03)
        kit.box((0.10, width - 0.02, 1.30), base @ T(0.0, 0, SCREEN_Z), "graphite", bevel=0.02)
        kit.box((0.02, width - 0.12, 1.16), base @ T(0.06, 0, SCREEN_Z), "glass", bevel=0.004)
        # Department colour band across the top and a little Promotions Board node tree.
        band = "emit_teal" if i % 2 == 0 else "emit_amber"
        kit.box((0.01, width - 0.20, 0.07), base @ T(0.075, 0, SCREEN_Z + 0.48), band, bevel=0.003)
        nodes = ((0.0, 0.22), (-0.28, -0.05), (0.28, -0.05), (-0.28, -0.32), (0.0, -0.32), (0.28, -0.32))
        for k, (ny, nz) in enumerate(nodes if d["greebles"] else nodes[:3]):
            kit.box((0.01, 0.14, 0.10), base @ T(0.075, ny, SCREEN_Z + nz), "emit_teal" if k % 3 else "emit_amber", bevel=0.0)
        # Teal frame caps and the support pillar.
        kit.box((0.42, width + 0.02, 0.08), base @ T(-0.10, 0, SCREEN_Z + 0.74), "ivory", bevel=0.02)
        kit.box((0.42, width + 0.02, 0.10), base @ T(-0.10, 0, SCREEN_Z - 0.74), "teal_deep", bevel=0.02)
        kit.box((0.18, 0.34, SCREEN_Z - 0.79 - 0.16), base @ T(-0.20, 0, 0.16 + (SCREEN_Z - 0.79 - 0.16) * 0.5), "teal", bevel=0.025)
        anchors.append((f"screen_{i}", (base @ Vector((0.08, 0.0, SCREEN_Z))).to_3d()))
    # Brightside header over the middle panel.
    head = T(ARC_CX - ARC_R, 0, SCREEN_Z + 1.02)
    kit.box((0.20, 2.40, 0.40), head, "ivory", bevel=0.03)
    kit.box((0.02, 2.10, 0.10), head @ T(0.11, 0, 0.0), "emit_teal", bevel=0.004)

    # Sloped control desk in front of the wall.
    kit.box((0.60, 2.20, 0.80), T(-0.05, 0, 0.16 + 0.40), "panel", bevel=0.03)
    kit.box((0.04, 2.10, 0.12), T(0.26, 0, 0.30), "teal_deep", bevel=0.01)
    top = T(-0.05, 0, 1.00) @ RY(0.26)
    kit.box((0.66, 2.26, 0.06), top, "teal_deep", bevel=0.015)
    for r in range(2):
        for c in range(6 if d["greebles"] else 3):
            n = 6 if d["greebles"] else 3
            y = -0.80 + 1.60 * c / (n - 1)
            kit.box((0.08, 0.12, 0.02), top @ T(0.12 - 0.20 * r, y, 0.035), "emit_teal" if (r + c) % 2 else "emit_amber", bevel=0.0)
    if d["bolts"]:
        for sy in (-1.0, 1.0):
            kit.bolt(kitlib.frame_x((0.25, sy * 0.95, 0.70), (1.0, 0.0, 0.0)), radius=0.016, height=0.014)
    # Yellow grab rail along the desk front edge.
    kit.tube([(0.26, -1.00, 0.86), (0.36, -1.00, 0.86), (0.36, 1.00, 0.86), (0.26, 1.00, 0.86)], 0.02, "yellow", corner=0.05)
    anchors.append(("interact", Vector((1.10, 0.0, 0.17))))


# --------------------------------------------------------------------------------------------- Motor Pool

GX, GY = 3.5, 3.0  # half extents of the garage shell
WALL_H = 3.6
FLOOR = 0.18
DOOR_W, DOOR_H = 4.0, 3.0


def motor_pool(kit, lod, anchors):
    d = kit.detail
    # Foundation, interior floor, front apron with a hazard threshold.
    kit.box((2 * GX + 0.6, 2 * GY + 0.6, FLOOR), T(0, 0, FLOOR * 0.5), "teal_deep", bevel=0.03)
    kit.box((2 * GX - 0.4, 2 * GY - 0.4, 0.04), T(0, 0, FLOOR + 0.02), "deck", bevel=0.01)
    kit.box((2.40, 5.00, 0.08), T(GX + 1.40, 0, 0.04), "deck", bevel=0.02)
    kit.box((0.16, DOOR_W, 0.03), T(GX, 0, FLOOR + 0.015), "hazard", bevel=0.006)

    # Walls (ivory panels): back, two sides, front piers either side of the door and the lintel.
    zc = FLOOR + WALL_H * 0.5
    kit.box((0.20, 2 * GY, WALL_H), T(-GX + 0.1, 0, zc), "panel", bevel=0.03)
    for sy in (-1.0, 1.0):
        kit.box((2 * GX, 0.20, WALL_H), T(0, sy * (GY - 0.1), zc), "panel", bevel=0.03)
        pier = GY - DOOR_W * 0.5
        kit.box((0.20, pier, WALL_H), T(GX - 0.1, sy * (DOOR_W * 0.5 + pier * 0.5), zc), "panel", bevel=0.03)
    lintel_h = WALL_H - DOOR_H
    kit.box((0.20, DOOR_W, lintel_h), T(GX - 0.1, 0, FLOOR + DOOR_H + lintel_h * 0.5), "panel", bevel=0.03)

    # Teal frame: corner and mid-side columns, door jambs, waist band.
    for x, y in ((GX, GY), (GX, -GY), (-GX, GY), (-GX, -GY), (0.0, GY), (0.0, -GY), (-GX, 0.0)):
        kit.box((0.30, 0.30, WALL_H + 0.2), T(x, y, FLOOR + (WALL_H + 0.2) * 0.5), "teal", bevel=0.03)
    for sy in (-1.0, 1.0):
        kit.box((0.28, 0.24, DOOR_H + 0.1), T(GX + 0.02, sy * (DOOR_W * 0.5 + 0.08), FLOOR + (DOOR_H + 0.1) * 0.5), "teal", bevel=0.025)
        kit.box((0.04, 0.16, 1.10), T(GX + 0.17, sy * (DOOR_W * 0.5 + 0.08), FLOOR + 0.60), "hazard", bevel=0.006)
        kit.box((2 * GX - 0.3, 0.06, 0.16), T(0, sy * (GY + 0.02), FLOOR + 0.9), "teal_deep", bevel=0.012)
    kit.box((0.06, 2 * GY - 0.3, 0.16), T(-GX - 0.02, 0, FLOOR + 0.9), "teal_deep", bevel=0.012)

    # Roof slab with a teal fascia, vents and a front Brightside sign.
    roof_z = FLOOR + WALL_H + 0.125
    kit.box((2 * GX + 0.4, 2 * GY + 0.4, 0.25), T(0, 0, roof_z), "ivory", bevel=0.04)
    for sy in (-1.0, 1.0):
        kit.box((2 * GX + 0.6, 0.12, 0.30), T(0, sy * (GY + 0.26), roof_z), "teal", bevel=0.02)
    for sx in (-1.0, 1.0):
        kit.box((0.12, 2 * GY + 0.6, 0.30), T(sx * (GX + 0.26), 0, roof_z), "teal", bevel=0.02)
    if d["greebles"]:
        for k in range(3):
            kit.box((0.60, 0.60, 0.22), T(-1.8 + 1.2 * k, -1.4, roof_z + 0.23), "teal_deep", bevel=0.02)
            kit.box((0.50, 0.04, 0.12), T(-1.8 + 1.2 * k, -1.1, roof_z + 0.26), "graphite", bevel=0.006)
    sign = T(GX - 0.4, 0, roof_z + 0.55)
    kit.box((0.16, 3.20, 0.80), sign, "ivory", bevel=0.03)
    kit.box((0.18, 3.30, 0.10), sign @ T(0, 0, -0.42), "teal", bevel=0.015)
    kit.box((0.02, 2.80, 0.16), sign @ T(0.09, 0, 0.12), "emit_teal", bevel=0.004)
    kit.box((0.02, 1.60, 0.08), sign @ T(0.09, 0, -0.16), "teal_deep", bevel=0.004)
    for sy in (-1.0, 1.0):
        kit.box((0.10, 0.10, 0.50), T(GX - 0.5, sy * 1.3, roof_z + 0.3), "steel", bevel=0.01)

    # Lintel sign plate and the roll-up door: drum housing inside above the opening, the open door's yellow bottom
    # bar (a moving part: safety yellow) just below it. animation rolls it down/up from the `door` anchor.
    kit.box((0.04, DOOR_W - 0.2, 0.40), T(GX + 0.02, 0, FLOOR + DOOR_H + lintel_h * 0.5), "teal_deep", bevel=0.01)
    kit.box((0.02, DOOR_W - 0.6, 0.07), T(GX + 0.045, 0, FLOOR + DOOR_H + lintel_h * 0.5), "emit_teal", bevel=0.004)
    kit.disc(-DOOR_W * 0.5, DOOR_W * 0.5, 0.26, "teal_deep", kitlib.frame_x((GX - 0.45, 0, FLOOR + DOOR_H + 0.2), (0.0, 1.0, 0.0)), chamfer=0.02, segs=d["small"])
    kit.box((0.06, DOOR_W - 0.05, 0.30), T(GX - 0.25, 0, FLOOR + DOOR_H - 0.05), "steel", bevel=0.01)
    kit.box((0.08, DOOR_W - 0.05, 0.07), T(GX - 0.25, 0, FLOOR + DOOR_H - 0.24), "yellow", bevel=0.015)
    for sy in (-1.0, 1.0):
        kit.box((0.10, 0.08, DOOR_H), T(GX - 0.25, sy * (DOOR_W * 0.5 - 0.02), FLOOR + DOOR_H * 0.5), "steel", bevel=0.01)
    anchors.append(("door", Vector((GX - 0.25, 0.0, FLOOR + DOOR_H - 0.24))))

    # Fleet number "01" (graphite stencil blocks) on the right pier.
    fy = DOOR_W * 0.5 + (GY - DOOR_W * 0.5) * 0.5
    plate = T(GX + 0.01, fy, FLOOR + 2.3)
    kit.box((0.03, 0.70, 0.70), plate, "teal_deep", bevel=0.01)
    for dy, dz, sy, sz in ((-0.20, 0.0, 0.05, 0.42), (0.0, 0.0, 0.05, 0.42), (-0.10, 0.19, 0.25, 0.05), (-0.10, -0.19, 0.25, 0.05)):
        kit.box((0.02, sy, sz), plate @ T(0.02, dy - 0.0, dz), "graphite", bevel=0.004)
    kit.box((0.02, 0.05, 0.42), plate @ T(0.02, 0.18, 0.0), "graphite", bevel=0.004)

    # Exterior floods over the apron and an amber status beacon.
    for k, sy in enumerate((-1.0, 1.0)):
        housing = T(GX + 0.38, sy * 1.6, roof_z - 0.25)
        kit.box((0.30, 0.50, 0.16), housing, "graphite", bevel=0.02)
        kit.box((0.20, 0.42, 0.02), housing @ T(0.0, 0, -0.085), "emit_warm", bevel=0.004)
        anchors.append((f"flood_{k}", (housing @ Vector((0.0, 0.0, -0.1))).to_3d()))
    kit.disc(0.0, 0.10, 0.10, "graphite", vertical((GX - 0.2, GY - 0.2, roof_z + 0.125)), chamfer=0.01)
    kit.disc(0.0, 0.12, 0.08, "emit_amber", vertical((GX - 0.2, GY - 0.2, roof_z + 0.225)), chamfer=0.03)
    anchors.append(("beacon", Vector((GX - 0.2, GY - 0.2, roof_z + 0.40))))

    # Interior: three ceiling work-light strips, back-wall tool board, workbench, tyre stack.
    ceil = FLOOR + WALL_H - 0.06
    for k, x in enumerate((-1.8, 0.0, 1.8)):
        kit.box((0.34, 4.20, 0.08), T(x, 0, ceil), "graphite", bevel=0.01)
        kit.box((0.24, 4.00, 0.02), T(x, 0, ceil - 0.05), "emit_warm", bevel=0.004)
        anchors.append((f"lamp_{k}", Vector((x, 0.0, ceil - 0.08))))
    kit.box((0.05, 3.20, 1.30), T(-GX + 0.23, 0.6, FLOOR + 1.6), "teal_deep", bevel=0.01)
    if d["greebles"]:
        for k in range(5):
            kit.box((0.08, 0.04, 0.50), T(-GX + 0.28, -0.6 + 0.6 * k, FLOOR + 1.6), "steel", bevel=0.006)
    kit.box((0.70, 2.00, 0.06), T(-GX + 0.6, -1.7, FLOOR + 0.92), "steel", bevel=0.012)
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            kit.box((0.06, 0.06, 0.88), T(-GX + 0.6 + sx * 0.28, -1.7 + sy * 0.9, FLOOR + 0.44), "graphite", bevel=0.01)
    for k in range(3):
        kit.ring(0.0, 0.22, 0.18, 0.36, "graphite", vertical((1.8, -2.3, FLOOR + 0.22 * k)), chamfer=0.03, segs=d["small"])
    anchors.append(("bay", Vector((0.0, 0.0, FLOOR + 0.04))))
    anchors.append(("interact", Vector((GX + 1.4, 0.0, 0.08))))


PIECES = (
    ("requisitions_desk", requisitions_desk, (10000, 5000, 2500)),
    ("ops_console", ops_console, (12000, 6000, 3000)),
    ("motor_pool", motor_pool, (18000, 9000, 4500)),
)


def placeholder_material():
    """Named stand-in for trim_boreal_v1: vertex AO wired to base colour (so COLOR_0 exports), no images.
    The client replaces it with the hero kit's trim material (one material, one texture set per outpost)."""
    material = bpy.data.materials.new("trim_boreal_v1")
    material.use_nodes = True
    nodes, links = material.node_tree.nodes, material.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    ao = nodes.new("ShaderNodeVertexColor")
    links.new(ao.outputs["Color"], bsdf.inputs["Base Color"])
    return material


def main():
    args = lib.cli_args()
    steps = lib.Steps()
    lib.reset_scene()
    lib.ensure_world(0.8)
    sheet = trim.TrimSheet(trim.STRIPS_V1)
    material = placeholder_material()

    meshes, empties, pieces = [], [], {}
    for piece, build, caps in PIECES:
        info = {"lodTriangles": [], "lodCaps": list(caps)}
        for lod in (0, 1, 2):
            # The garage's big wall panels get wider seams (keeps the three pieces inside the module LOD0 budget).
            kit = kitlib.Kit(sheet, lod, v_bands=V_BANDS[lod] * (0.6 if piece == "motor_pool" else 1.0))
            anchors = []
            build(kit, lod, anchors)
            if lod == 0:
                info["paletteAreaShares"] = kit.area_shares()
                for name, at in anchors:
                    empty = bpy.data.objects.new(f"{piece}_{name}", None)
                    empty.location = at
                    bpy.context.scene.collection.objects.link(empty)
                    empties.append(empty)
                info["anchors"] = {name: [round(c, 4) for c in at] for name, at in anchors}
            obj = kit.to_object(f"{piece}_LOD{lod}")
            lib.triangulate(obj)
            lib.shade(obj, sharp_angle_deg=50.0, weighted=True)
            lib.assign_material(obj, material)
            obj["ctm_lod"] = lod
            obj["ctm_piece"] = piece
            obj["ctm_class"] = CLASS
            info["lodTriangles"].append(lib.triangle_count(obj))
            meshes.append(obj)
            if lod == 0:
                low, top = lib.bounds(obj)
                info["sizeM"] = [round(top[i] - low[i], 3) for i in range(3)]
        pieces[piece] = info
    steps.mark("geometry (3 pieces x 3 LODs)")

    ground_bm = bmesh.new()
    bmesh.ops.create_grid(ground_bm, x_segments=1, y_segments=1, size=20.0)
    ground = lib.object_from_bmesh("ctm_ground", ground_bm)
    for obj in meshes:
        for other in meshes:
            other.hide_render = other is not obj
        lib.bake_vertex_ao(obj, samples=32)
    for obj in meshes:
        obj.hide_render = False
    bpy.data.objects.remove(ground)
    steps.mark("vertex AO bake")

    raw_bytes = lib.export_glb(args.out, meshes + empties, vertex_color=True)
    steps.mark("glTF export")
    metrics = {
        "id": ASSET_ID,
        "class": CLASS,
        "pieces": pieces,
        "materials": 1,
        "textures": 0,
        "rawGlbBytes": raw_bytes,
        "steps": steps.items,
        "blenderSeconds": steps.total(),
    }
    lib.write_report(args.report, metrics)
    summary = ", ".join(f"{p} {i['lodTriangles']}" for p, i in pieces.items())
    print(f"[ctm] {ASSET_ID}: {summary}; raw {raw_bytes} bytes, {steps.total()}s")


main()
