"""Source script: building_panels (Panels, M2-W8 build pieces B, art-direction 7.3).

Wall panels are 2.5 m tall and 0.2 m deep (z in +-0.1), width W = 2 or 4 m along X, origin = bottom centre on the ground. An
ivory 0.16 m core between graphite frame posts and a steel kick plate, teal glow strips on the posts (the Glow finish lights
them). Snapped neighbours abut exactly at x = +-W/2 (no gaps).

Meshes (each <piece>_LOD0..2): panel_solid_{2m,4m}; panel_porthole_{2m,4m} (+ `_glass` pane meshes, runtime renders them
translucent); panel_archway_{2m,4m} (open doorway, 1.2 m / 2.4 m wide x 2.0 m tall); panel_louvre_{2m,4m} (angled slats);
panel_shine_display_4m (frame, recess, status lamp) and panel_shine_display_screen_4m (a flat 2.7 x 1.3 m quad facing +Z at
z = 0.012; the runtime drives it with the Shine readout texture using planar UVs from the vertex positions).
Empties: <piece>__base (bottom centre), panel_shine_display_4m__screen_centre.

    blender --background --python assets/models/building/panels.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import building_lib as bl  # noqa: E402

kit, v = bl.kit, bl.v
ASSET_ID = "building_panels"
H = 2.5
CORE = 0.08  # half thickness of the ivory core
FRAME = 0.1  # half thickness of the posts and caps


def octagon(cx, cy, size):
    """Regular octagon inscribed in a square of side `size` centred at (cx, cy)."""
    a = size / (1 + math.sqrt(2))
    k = a / math.sqrt(2)
    h = size / 2
    pts = [(-h + k, -h), (h - k, -h), (h, -h + k), (h, h - k), (h - k, h), (-h + k, h), (-h, h - k), (-h, -h + k)]
    return [(cx + x, cy + y) for x, y in pts]


def wall_body(b, width, openings, lod, core=bl.IVORY):
    """Core slab with rectangular through-openings (x0, x1, y0, y1), openings in a single row sorted by x."""
    hw = width / 2
    cursor = -hw
    for x0, x1, y0, y1 in sorted(openings):
        if x0 > cursor + 1e-6:
            v.box(b, ((cursor + x0) / 2, H / 2, 0.0), ((x0 - cursor) / 2, H / 2, CORE), core, lod, 0.0)
        if y0 > 1e-6:
            v.box(b, ((x0 + x1) / 2, y0 / 2, 0.0), ((x1 - x0) / 2, y0 / 2, CORE), core, lod, 0.0)
        if y1 < H - 1e-6:
            v.box(b, ((x0 + x1) / 2, (y1 + H) / 2, 0.0), ((x1 - x0) / 2, (H - y1) / 2, CORE), core, lod, 0.0)
        cursor = x1
    if cursor < hw - 1e-6:
        v.box(b, ((cursor + hw) / 2, H / 2, 0.0), ((hw - cursor) / 2, H / 2, CORE), core, lod, 0.0)


def frame(b, width, lod, mullions=()):
    """Graphite end posts, top cap, steel kick plate, teal glow strips on both faces."""
    hw = width / 2
    for s in (-1, 1):
        v.box(b, (s * (hw - 0.05), H / 2, 0.0), (0.05, H / 2, FRAME), bl.GRAPHITE, lod, 0.01)
    v.box(b, (0.0, H - 0.03, 0.0), (hw - 0.1, 0.03, FRAME), bl.GRAPHITE, lod, 0.008)
    v.box(b, (0.0, 0.1, 0.0), (hw - 0.1, 0.1, FRAME - 0.006), bl.STEEL, lod, 0.008)
    for x in mullions:
        v.box(b, (x, H / 2, 0.0), (0.04, H / 2, FRAME - 0.004), bl.GRAPHITE, lod, 0.008)
    if lod < 2:
        for s in (-1, 1):
            for z in (-1, 1):
                v.box(b, (s * (hw - 0.13), H / 2, z * (FRAME + 0.003)), (0.01, H / 2 - 0.3, 0.003), bl.TEAL, lod, 0.0)


def solid(width):
    def fn(lod):
        b = kit.Builder("panel")
        wall_body(b, width, [], lod)
        frame(b, width, lod, mullions=(0.0,) if width > 2.5 else ())
        if lod < 2:  # horizontal joint seams
            for y in (1.0, 1.9):
                v.box(b, (0.0, y, 0.0), (width / 2 - 0.1, 0.012, FRAME - 0.012), bl.GRAPHITE, lod, 0.003)
        return b

    return fn


def porthole_centres(width):
    return [0.0] if width < 2.5 else [-1.0, 1.0]


def porthole(width, glass=False):
    size, cy = 0.9, 1.45

    def fn(lod):
        b = kit.Builder("porthole")
        centres = porthole_centres(width)
        if glass:
            for cx in centres:
                bl.prism(b, octagon(cx, cy, size - 0.02), "z", -0.012, 0.012, bl.GLASS)
            return b
        wall_body(b, width, [(cx - size / 2, cx + size / 2, cy - size / 2, cy + size / 2) for cx in centres], lod)
        for cx in centres:
            a = size / (1 + math.sqrt(2))
            k = a / math.sqrt(2)
            h = size / 2
            corners = [((-h, -h), (1, 1)), ((h, -h), (-1, 1)), ((h, h), (-1, -1)), ((-h, h), (1, -1))]
            for (px, py), (sx, sy) in corners:  # fill the square's corners outside the octagon
                tri = [(cx + px, cy + py), (cx + px + sx * k, cy + py), (cx + px, cy + py + sy * k)]
                bl.prism(b, tri, "z", -CORE, CORE, bl.IVORY)
            ring_o = octagon(cx, cy, size + 0.16)
            ring_i = octagon(cx, cy, size - 0.02)
            bl.ring_strip(b, ring_o, ring_i, "z", FRAME - 0.002, FRAME + 0.0, bl.STEEL)
            bl.ring_strip(b, ring_o, ring_i, "z", -FRAME - 0.0, -FRAME + 0.002, bl.STEEL)
        frame(b, width, lod, mullions=(0.0,) if width > 2.5 else ())
        return b

    return fn


def archway(width):
    ow = 1.2 if width < 2.5 else 2.4
    oh, k = 2.0, 0.3

    def fn(lod):
        b = kit.Builder("arch")
        hw = ow / 2
        wall_body(b, width, [(-hw, hw, 0.0, oh)], lod)
        for s in (-1, 1):  # chamfer fillers
            tri = [(s * hw, oh), (s * hw, oh - k), (s * (hw - k), oh)]
            bl.prism(b, tri, "z", -CORE, CORE, bl.IVORY)
        inner = [(-hw, 0.06), (hw, 0.06), (hw, oh - k), (hw - k, oh), (-hw + k, oh), (-hw, oh - k)]
        outer = bl.inset(inner, -0.07)
        bl.ring_strip(b, outer, inner, "z", FRAME - 0.004, FRAME, bl.GRAPHITE)
        bl.ring_strip(b, outer, inner, "z", -FRAME, -FRAME + 0.004, bl.GRAPHITE)
        if lod < 2:
            v.box(b, (0.0, oh - 0.015, 0.0), (hw - k, 0.012, FRAME), bl.TEAL, lod, 0.0)  # glow strip under the lintel
        frame(b, width, lod, mullions=())
        return b

    return fn


def louvre(width):
    y0, y1 = 0.6, 2.35
    ax = width / 2 - 0.15

    def fn(lod):
        b = kit.Builder("louvre")
        wall_body(b, width, [(-ax, ax, y0, y1)], lod)
        count = (12, 8, 4)[lod]
        pitch = (y1 - y0) / count
        for i in range(count):
            v.box(b, (0.0, y0 + pitch * (i + 0.5), 0.0), (ax - 0.01, 0.05, 0.012), bl.STEEL, lod, 0.004, rot_x=-0.6)
        rect_o = [(-ax - 0.05, y0 - 0.05), (ax + 0.05, y0 - 0.05), (ax + 0.05, y1 + 0.05), (-ax - 0.05, y1 + 0.05)]
        rect_i = [(-ax, y0), (ax, y0), (ax, y1), (-ax, y1)]
        bl.ring_strip(b, rect_o, rect_i, "z", FRAME - 0.004, FRAME, bl.GRAPHITE)
        bl.ring_strip(b, rect_o, rect_i, "z", -FRAME, -FRAME + 0.004, bl.GRAPHITE)
        frame(b, width, lod, mullions=(0.0,) if width > 2.5 else ())
        return b

    return fn


SHINE = (-1.4, 1.4, 0.7, 2.1)


def shine_display(lod):
    b = kit.Builder("shine")
    x0, x1, y0, y1 = SHINE
    wall_body(b, 4.0, [(x0, x1, y0, y1)], lod)
    v.box(b, (0.0, (y0 + y1) / 2, -0.05), ((x1 - x0) / 2, (y1 - y0) / 2, 0.03), bl.SMOKE, lod, 0.0)  # recess back plate
    rect_i = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
    rect_o = bl.inset(rect_i, -0.07)
    bl.ring_strip(b, rect_o, rect_i, "z", FRAME - 0.004, FRAME, bl.GRAPHITE)
    bl.ring_strip(b, rect_o, rect_i, "z", -FRAME, -FRAME + 0.004, bl.GRAPHITE)
    bl.ring_strip(b, bl.inset(rect_i, 0.0), bl.inset(rect_i, 0.03), "z", 0.0, 0.012, bl.TEAL)  # glow bezel inside the recess
    v.box(b, (1.2, 0.5, FRAME + 0.004), (0.05, 0.02, 0.006), bl.AMBER, lod, 0.002)  # DOT status lamp
    frame(b, 4.0, lod, mullions=())
    return b


def shine_screen(lod):
    b = kit.Builder("screen")
    x0, x1, y0, y1 = SHINE
    v.box(b, (0.0, (y0 + y1) / 2, 0.006), ((x1 - x0) / 2 - 0.03, (y1 - y0) / 2 - 0.03, 0.006), bl.LENS, lod, 0.0)
    return b


def main():
    pieces, anchors = {}, {}
    for w in (2, 4):
        pieces[f"panel_solid_{w}m"] = (solid(float(w)), False)
        pieces[f"panel_porthole_{w}m"] = (porthole(float(w)), False)
        pieces[f"panel_porthole_{w}m_glass"] = (porthole(float(w), glass=True), False)
        pieces[f"panel_archway_{w}m"] = (archway(float(w)), False)
        pieces[f"panel_louvre_{w}m"] = (louvre(float(w)), False)
    pieces["panel_shine_display_4m"] = (shine_display, False)
    pieces["panel_shine_display_screen_4m"] = (shine_screen, False)
    for name in list(pieces):
        if not name.endswith("_glass") and "screen" not in name:
            anchors[f"{name}__base"] = (0.0, 0.0, 0.0)
    anchors["panel_shine_display_4m__screen_centre"] = (0.0, 1.4, 0.012)
    bl.build_kit(ASSET_ID, pieces, anchors)


main()
