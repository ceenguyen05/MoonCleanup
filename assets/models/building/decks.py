"""Source script: building_decks (Deck Plates, M2-W8 build pieces A, art-direction 7.3).

One mesh per footprint SHAPE (the thickness variants t025/t050/t100 of a catalogue piece share a shape; the runtime scales Y by
thickness / 0.5 on the flat plates). Game frame: +Y up, origin = footprint bounding-box centre on the ground (y = 0 bottom);
plates are modelled at 0.5 m thick (top at y = 0.5), a chamfered ivory top with a thin teal edge strip (the Glow finish
lights it) on graphite sides. Ramps are wedges: low edge at -Z, high edge at +Z, top rising from y = 0.05; their run is the
footprint depth, their rise is depth * tan(angle) (15 deg: 1.07 m per 4 m; 30 deg: 1.15 m per 2 m) - not thickness-scaled.

Meshes (each <piece>_LOD0..2): deck_hex_s/m/l (R 1/2/4), deck_square_1m/2m/4m, deck_triangle, deck_quarter_round,
deck_ramp15_1m/2m/4m, deck_ramp30_1m/2m/4m. Empties: <piece>__top (footprint centre on the top surface; ramps: __low and
__high edge midpoints on the top surface).

    blender --background --python assets/models/building/decks.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import building_lib as bl  # noqa: E402

kit, v = bl.kit, bl.v

ASSET_ID = "building_decks"
T = 0.5
TAN15, TAN30 = math.tan(math.radians(15)), math.tan(math.radians(30))


def hex_poly(radius):
    return bl.regular_poly(6, radius, 0.0)  # flat top: vertices at (+-R, 0): width 2R, depth 1.732R


def triangle_poly():
    return [(-1.0, -0.866), (1.0, -0.866), (0.0, 0.866)]


def quarter_poly(lod):
    seg = (12, 6, 3)[lod]
    pts = [(-1.0, -1.0)]
    for k in range(seg + 1):  # quarter disc of radius 2 centred on the corner (-1, -1)
        a = math.pi / 2 * k / seg
        pts.append((-1.0 + 2.0 * math.cos(a), -1.0 + 2.0 * math.sin(a)))
    return pts


def plate(outline_fn):
    def fn(lod):
        b = kit.Builder("deck")
        outline = outline_fn(lod)
        bl.chamfer_slab(b, outline, 0.0, T, bl.GRAPHITE, bl.IVORY, lod, 0.03)
        if lod < 2:
            width = 0.045 if lod == 0 else 0.06
            bl.ring_strip(b, bl.inset(outline, 0.07), bl.inset(outline, 0.07 + width), "y", T, T + 0.012, bl.TEAL)
        return b

    return fn


def square_outline(size):
    h = size / 2
    return lambda lod: [(-h, -h), (h, -h), (h, h), (-h, h)]


def ramp(width, depth, tan):
    rise = depth * tan

    def fn(lod):
        b = kit.Builder("ramp")
        hw, hd = width / 2, depth / 2
        low_t = 0.05
        profile = [(-hd, 0.0), (hd, 0.0), (hd, rise + low_t), (-hd, low_t)]  # (z, y)
        # edges: bottom, high end, sloped top, low end
        bl.prism(b, profile, "x", -hw, hw, bl.GRAPHITE, cap_top=bl.GRAPHITE, cap_bottom=bl.GRAPHITE,
                 edge_slots=[bl.GRAPHITE, bl.GRAPHITE, bl.IVORY, bl.GRAPHITE])
        if lod < 2:
            slope = math.atan2(rise, depth)
            for s in (-1, 1):  # teal edge strips on the sloped top
                x = s * (hw - 0.06)
                cy = low_t + rise / 2 + 0.006
                length = math.hypot(depth, rise) / 2
                v.box(b, (x, cy, 0.0), (0.02, 0.006, length), bl.TEAL, lod, 0.002, rot_x=-slope)
        return b

    return fn


def main():
    pieces = {
        "deck_hex_s": (plate(lambda lod: hex_poly(1.0)), False),
        "deck_hex_m": (plate(lambda lod: hex_poly(2.0)), False),
        "deck_hex_l": (plate(lambda lod: hex_poly(4.0)), False),
        "deck_square_1m": (plate(square_outline(1.0)), False),
        "deck_square_2m": (plate(square_outline(2.0)), False),
        "deck_square_4m": (plate(square_outline(4.0)), False),
        "deck_triangle": (plate(lambda lod: triangle_poly()), False),
        "deck_quarter_round": (plate(quarter_poly), False),
    }
    anchors = {f"{name}__top": (0.0, T, 0.0) for name in pieces}
    for w in (1, 2, 4):
        for tag, depth, tan in (("15", 4.0, TAN15), ("30", 2.0, TAN30)):
            name = f"deck_ramp{tag}_{w}m"
            pieces[name] = (ramp(float(w), depth, tan), False)
            anchors[f"{name}__low"] = (0.0, 0.05, -depth / 2)
            anchors[f"{name}__high"] = (0.0, 0.05 + depth * tan, depth / 2)
    bl.build_kit(ASSET_ID, pieces, anchors)


main()
