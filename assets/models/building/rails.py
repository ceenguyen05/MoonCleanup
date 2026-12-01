"""Source script: building_rails (Rails & Railings = Handrails, plus the Lamp Pylon and the Brightside banner; M2-W8 pieces B).

Everything stands on y = 0 at its own origin (footprint centre; the grab bar is centred on its wall mount at y = 0).
Handrails run along X, 1.0 m tall (top rail), rails at z = 0.

Meshes (each <piece>_LOD0..2): handrail_2m, handrail_4m, handrail_corner_post, handrail_swing_gate (hinge post + latch post),
handrail_swing_gate_leaf (the swinging leaf, baked about handrail_swing_gate__hinge: rotate about +Y), handrail_end_post,
handrail_grab_bar, lamp_pylon, lamp_pylon_lens (emissive lens, runtime lights it at night), brightside_banner (pole, base, arm),
brightside_banner_cloth (subdivided cloth, pivot brightside_banner__cloth_pivot at its top centre; runtime waves it).
Empties: handrail_swing_gate__hinge, lamp_pylon__light_anchor, brightside_banner__cloth_pivot, handrail_*__top.

    blender --background --python assets/models/building/rails.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import building_lib as bl  # noqa: E402

kit, v = bl.kit, bl.v
ASSET_ID = "building_rails"
RAIL_H = 1.0


def post_at(b, x, z, h, lod, slot=None, half=0.04):
    v.box(b, (x, h / 2, z), (half, h / 2, half), slot if slot is not None else bl.GRAPHITE, lod, 0.008)
    if lod < 2:
        v.ell(b, (x, h + 0.015, z), (half * 1.1, 0.025, half * 1.1), bl.STEEL, 3.0, 3.0, lod)
        v.box(b, (x, 0.012, z), (half * 1.8, 0.012, half * 1.8), bl.STEEL, lod, 0.004)


def handrail(length):
    def fn(lod):
        b = kit.Builder("handrail")
        h = length / 2
        nu = (12, 8, 6)[lod]
        xs = [-h + 0.04, h - 0.04]
        if length > 2.5:
            xs.insert(1, 0.0)
        for x in xs:
            post_at(b, x, 0.0, RAIL_H, lod)
        v.rod(b, (xs[0], RAIL_H - 0.02, 0.0), (xs[-1], RAIL_H - 0.02, 0.0), 0.025, bl.STEEL, lod, nu=nu)
        v.rod(b, (xs[0], 0.5, 0.0), (xs[-1], 0.5, 0.0), 0.016, bl.STEEL, lod, nu=(10, 6, 4)[lod])
        v.box(b, (0.0, 0.05, 0.0), (h - 0.08, 0.05, 0.012), bl.IVORY, lod, 0.004)  # toe board
        if lod < 2:
            v.box(b, (0.0, 0.103, 0.0), (h - 0.08, 0.004, 0.014), bl.TEAL, lod, 0.0)  # glow strip
        return b

    return fn


def corner_post(lod):
    b = kit.Builder("corner")
    post_at(b, 0, 0, RAIL_H + 0.05, lod, half=0.05)
    if lod < 2:
        v.box(b, (0, 0.5, 0), (0.052, 0.025, 0.052), bl.STEEL, lod, 0.004)
        v.box(b, (0, 0.18, 0), (0.052, 0.04, 0.052), bl.YELLOW, lod, 0.004)
    return b


def end_post(lod):
    b = kit.Builder("end")
    post_at(b, 0, 0, RAIL_H, lod, half=0.05)
    nu = (12, 8, 6)[lod]
    v.rod(b, (0.0, RAIL_H - 0.02, 0.0), (0.3, RAIL_H - 0.02, 0.0), 0.025, bl.STEEL, lod, (False, True), nu=nu)
    v.rod(b, (0.0, 0.5, 0.0), (0.3, 0.5, 0.0), 0.016, bl.STEEL, lod, (False, True), nu=(10, 6, 4)[lod])
    if lod < 2:
        v.box(b, (0, 0.18, 0), (0.052, 0.04, 0.052), bl.TEAL, lod, 0.004)
    return b


def gate_posts(lod):
    b = kit.Builder("gate")
    post_at(b, -0.5, 0.0, RAIL_H, lod, half=0.05)
    post_at(b, 0.5, 0.0, RAIL_H, lod, half=0.05)
    if lod < 2:
        v.box(b, (0.46, 0.6, 0.0), (0.012, 0.03, 0.02), bl.YELLOW, lod, 0.003)  # latch plate
        v.box(b, (-0.46, 0.25, 0.0), (0.012, 0.03, 0.02), bl.STEEL, lod, 0.003)  # hinge knuckles
        v.box(b, (-0.46, 0.85, 0.0), (0.012, 0.03, 0.02), bl.STEEL, lod, 0.003)
    return b


def gate_leaf(lod):
    b = kit.Builder("leaf")
    nu = (10, 6, 4)[lod]
    x0, x1 = -0.44, 0.44
    for y, r, slot in ((RAIL_H - 0.04, 0.025, bl.YELLOW), (0.55, 0.018, bl.STEEL), (0.12, 0.018, bl.STEEL)):
        v.rod(b, (x0, y, 0.0), (x1, y, 0.0), r, slot, lod, nu=nu)
    for x in (x0, x1):
        v.rod(b, (x, 0.12, 0.0), (x, RAIL_H - 0.04, 0.0), 0.02, bl.GRAPHITE, lod, nu=nu)
    if lod < 2:
        v.rod(b, (x0, 0.12, 0.0), (x1, RAIL_H - 0.04, 0.0), 0.012, bl.GRAPHITE, lod, nu=(8, 6, 4)[lod])
    return b


def grab_bar(lod):
    b = kit.Builder("grab")
    v.rod(b, (-0.3, 0.0, 0.09), (0.3, 0.0, 0.09), 0.02, bl.YELLOW, lod, (True, True), nu=(12, 8, 6)[lod])
    for x in (-0.24, 0.24):
        v.rod(b, (x, 0.0, 0.0), (x, 0.0, 0.09), 0.012, bl.STEEL, lod, nu=(8, 6, 4)[lod])
        v.box(b, (x, 0.0, 0.004), (0.03, 0.03, 0.004), bl.GRAPHITE, lod, 0.003)
    return b


PYLON_H = 4.0


def lamp_pylon(lod):
    b = kit.Builder("pylon")
    v.box(b, (0, 0.02, 0), (0.45, 0.02, 0.45), bl.STEEL, lod, 0.01)
    v.tube(b, [(0, 0.04, 0), (0, 0.7, 0), (0, PYLON_H, 0)], [0.16, 0.085, 0.06], bl.GRAPHITE, lod)
    if lod < 2:
        v.rod(b, (0, 0.3, 0), (0, 0.42, 0), 0.172, bl.YELLOW, lod, nu=(16, 10, 6)[lod])  # hazard band
        v.rod(b, (0, 1.2, 0), (0, 1.26, 0), 0.085, bl.TEAL, lod, nu=(16, 10, 6)[lod])  # glow ring
    v.ell(b, (0, PYLON_H + 0.12, 0), (0.3, 0.1, 0.3), bl.IVORY, 2.4, 2.4, lod)
    v.rod(b, (0, PYLON_H + 0.03, 0), (0, PYLON_H + 0.07, 0), 0.31, bl.GRAPHITE, lod, nu=(20, 12, 8)[lod])
    return b


def lamp_lens(lod):
    b = kit.Builder("lens")
    v.ell(b, (0, PYLON_H + 0.01, 0), (0.26, 0.035, 0.26), bl.LENS, 2.2, 2.2, lod)
    return b


def banner(lod):
    b = kit.Builder("banner")
    v.box(b, (0, 0.02, 0), (0.15, 0.02, 0.15), bl.STEEL, lod, 0.008)
    v.rod(b, (0, 0.04, 0), (0, 3.8, 0), 0.035, bl.GRAPHITE, lod, nu=(12, 8, 6)[lod])
    v.rod(b, (-0.95, 3.64, 0.0), (0.95, 3.64, 0.0), 0.022, bl.STEEL, lod, (True, True), nu=(10, 6, 4)[lod])
    if lod < 2:
        v.ell(b, (0, 3.84, 0), (0.05, 0.05, 0.05), bl.YELLOW, 2.0, 2.0, lod)
        v.box(b, (0, 0.5, 0), (0.05, 0.03, 0.05), bl.YELLOW, lod, 0.004)
    return b


def cloth(lod):
    b = kit.Builder("cloth")
    top, bottom, half = 3.6, 1.2, 0.8
    ny = (12, 6, 2)[lod]
    nx = (4, 2, 1)[lod]
    z0, z1 = -0.008, 0.008
    bl.slab_grid(b, -half, -half + 0.2, bottom, top, z0, z1, 1, ny, bl.TEAL)
    bl.slab_grid(b, half - 0.2, half, bottom, top, z0, z1, 1, ny, bl.TEAL)
    bl.slab_grid(b, -half + 0.2, half - 0.2, bottom, top, z0, z1, nx, ny, bl.IVORY)
    bl.slab_grid(b, -half, half, top - 0.1, top, z0 - 0.002, z1 + 0.002, 1, 1, bl.GRAPHITE)
    if lod < 2:
        bl.slab_grid(b, -0.3, 0.3, 2.3, 2.9, z0 - 0.002, z1 + 0.002, 2, 4, bl.YELLOW)
    return b


def main():
    pieces = {
        "handrail_2m": (handrail(2.0), False),
        "handrail_4m": (handrail(4.0), False),
        "handrail_corner_post": (corner_post, False),
        "handrail_swing_gate": (gate_posts, False),
        "handrail_swing_gate_leaf": (gate_leaf, False),
        "handrail_end_post": (end_post, False),
        "handrail_grab_bar": (grab_bar, False),
        "lamp_pylon": (lamp_pylon, True),
        "lamp_pylon_lens": (lamp_lens, False),
        "brightside_banner": (banner, False),
        "brightside_banner_cloth": (cloth, False),
    }
    anchors = {
        "handrail_2m__top": (0.0, RAIL_H, 0.0),
        "handrail_4m__top": (0.0, RAIL_H, 0.0),
        "handrail_corner_post__top": (0.0, RAIL_H + 0.05, 0.0),
        "handrail_end_post__top": (0.0, RAIL_H, 0.0),
        "handrail_swing_gate__hinge": (-0.46, 0.0, 0.0),
        "lamp_pylon__light_anchor": (0.0, PYLON_H - 0.1, 0.0),
        "brightside_banner__cloth_pivot": (0.0, 3.6, 0.0),
    }
    bl.build_kit(ASSET_ID, pieces, anchors)


main()
