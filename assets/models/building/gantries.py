"""Source script: building_gantries (Gantries, M2-W8 build pieces A, art-direction 7.3).

Catwalks are 1.2 m wide with the walking surface at y = 0 (origin at the footprint centre; beams hang below, y < 0), running
along X. Every junction is built on a 1.2 m centre cell with arms out to +-L/2 (L = 2 or 4): straight = two arms, corner = -X and
+Z arms, T = -X, +X, +Z, cross = all four. Stairs rise 0.5 m per metre of run along +X (origin on the low landing surface at
the footprint centre, rises to y = L/2 at x = +L/2); ladders and posts stand on y = 0; the bridge is an 8 m truss; the spiral
stair climbs 3.2 m anticlockwise around a column at the origin.

Meshes (each <piece>_LOD0..2): gantry_catwalk_straight/corner/t/cross_{2m,4m}, gantry_stairs_{2m,4m}, gantry_ladder_{2m,4m}
(2 m / 4 m tall), gantry_post_{2m,4m,6m,8m}, gantry_landing_{2m,4m}, gantry_bridge_8m, gantry_spiral_stairs.
Empties: <piece>__a / __b (catwalk run ends), stairs __bottom / __top, ladder __bottom / __top, post __top, spiral __bottom / __top.

    blender --background --python assets/models/building/gantries.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import building_lib as bl  # noqa: E402

kit, v = bl.kit, bl.v
ASSET_ID = "building_gantries"
W = 1.2
HALF = W / 2


def walk_rect(b, x0, x1, z0, z1, sides, lod):
    """Catwalk cell: ivory plate (top at y = 0), graphite edge beams on `sides`, ribs under it, teal edge strips on top."""
    cx, cz = (x0 + x1) / 2, (z0 + z1) / 2
    hx, hz = (x1 - x0) / 2, (z1 - z0) / 2
    v.box(b, (cx, -0.025, cz), (hx, 0.025, hz), bl.IVORY, lod, 0.0)
    for side in sides:
        if side in ("z-", "z+"):
            z = z0 + 0.04 if side == "z-" else z1 - 0.04
            v.box(b, (cx, -0.15, z), (hx, 0.1, 0.04), bl.GRAPHITE, lod, 0.01)
            if lod < 2:
                zs = z0 + 0.1 if side == "z-" else z1 - 0.1
                v.box(b, (cx, 0.004, zs), (hx, 0.004, 0.016), bl.TEAL, lod, 0.0)
        else:
            x = x0 + 0.04 if side == "x-" else x1 - 0.04
            v.box(b, (x, -0.15, cz), (0.04, 0.1, hz), bl.GRAPHITE, lod, 0.01)
            if lod < 2:
                xs = x0 + 0.1 if side == "x-" else x1 - 0.1
                v.box(b, (xs, 0.004, cz), (0.016, 0.004, hz), bl.TEAL, lod, 0.0)
    if lod < 2:  # cross ribs under the plate along the longer direction
        long_x = hx >= hz
        span = (x1 - x0) if long_x else (z1 - z0)
        count = max(1, int(span / 1.0))
        for k in range(count):
            t = (k + 0.5) / count
            if long_x:
                v.box(b, (x0 + (x1 - x0) * t, -0.085, cz), (0.03, 0.035, hz - 0.08), bl.GRAPHITE, lod, 0.005)
            else:
                v.box(b, (cx, -0.085, z0 + (z1 - z0) * t), (hx - 0.08, 0.035, 0.03), bl.GRAPHITE, lod, 0.005)


def catwalk(length, arms):
    """`arms`: subset of '-x', '+x', '-z', '+z' around the centre cell."""

    def fn(lod):
        b = kit.Builder("catwalk")
        half = length / 2
        # Centre cell: beams only on edges that have no arm.
        sides = [s for s, a in (("x-", "-x"), ("x+", "+x"), ("z-", "-z"), ("z+", "+z")) if a not in arms]
        walk_rect(b, -HALF, HALF, -HALF, HALF, sides, lod)
        for arm in arms:
            if half <= HALF + 1e-6:
                continue
            if arm == "-x":
                walk_rect(b, -half, -HALF, -HALF, HALF, ["z-", "z+"], lod)
            elif arm == "+x":
                walk_rect(b, HALF, half, -HALF, HALF, ["z-", "z+"], lod)
            elif arm == "+z":
                walk_rect(b, -HALF, HALF, HALF, half + 0.0, ["x-", "x+"], lod)
            else:
                walk_rect(b, -HALF, HALF, -half, -HALF, ["x-", "x+"], lod)
        return b

    return fn


def stairs(length):
    rise = length * 0.5
    steps = int(round(length / 0.4))

    def fn(lod):
        b = kit.Builder("stairs")
        x0 = -length / 2
        run = length / steps
        for i in range(steps):
            top = rise / steps * (i + 1)
            xs = x0 + run * i
            v.box(b, (xs + run / 2, top - 0.025, 0.0), (run / 2, 0.025, 0.55), bl.IVORY, lod, 0.004)
            if lod < 2:
                v.box(b, (xs + 0.03, top + 0.004, 0.0), (0.016, 0.004, 0.55), bl.TEAL, lod, 0.0)
            if lod == 0:  # open riser plate
                v.box(b, (xs + 0.02, top - rise / steps / 2, 0.0), (0.012, rise / steps / 2 - 0.02, 0.5), bl.GRAPHITE, lod, 0.0)
        step = rise / steps
        for s in (-1, 1):
            z0, z1 = (0.55, 0.6) if s > 0 else (-0.6, -0.55)
            profile = [(x0, step - 0.03), (-x0 - run, rise - 0.03), (-x0, rise - 0.03), (-x0, rise - 0.33), (x0, step - 0.33)]
            bl.prism(b, profile, "z", z0, z1, bl.GRAPHITE)
        return b

    return fn


def ladder(height):
    def fn(lod):
        b = kit.Builder("ladder")
        top = height + 0.9
        nu = (10, 8, 6)[lod]
        for s in (-1, 1):
            v.rod(b, (s * 0.25, 0.0, 0.0), (s * 0.25, top, 0.0), 0.025, bl.STEEL, lod, nu=nu)
        count = int(height / 0.3)
        for k in range(count):
            y = 0.3 * (k + 1)
            v.rod(b, (-0.25, y, 0.0), (0.25, y, 0.0), 0.016, bl.STEEL, lod, nu=(8, 6, 4)[lod])
        if lod < 2:
            for y in [0.15 + 1.0 * k for k in range(int(top))]:
                for s in (-1, 1):
                    v.box(b, (s * 0.25, y, -0.09), (0.02, 0.03, 0.09), bl.GRAPHITE, lod, 0.004)
            for s in (-1, 1):  # yellow grab handles above the landing
                v.rod(b, (s * 0.25, height + 0.1, 0.0), (s * 0.25, top, 0.0), 0.027, bl.YELLOW, lod, nu=nu)
        return b

    return fn


def post(height):
    def fn(lod):
        b = kit.Builder("post")
        v.box(b, (0, 0.015, 0), (0.2, 0.015, 0.2), bl.STEEL, lod, 0.005)
        v.box(b, (0, height / 2, 0), (0.08, height / 2, 0.08), bl.GRAPHITE, lod, 0.012)
        v.box(b, (0, height + 0.02, 0), (0.1, 0.02, 0.1), bl.STEEL, lod, 0.008)
        if lod < 2:
            v.box(b, (0, 0.45, 0), (0.0825, 0.06, 0.0825), bl.YELLOW, lod, 0.004)  # hazard band
            v.box(b, (0, height - 0.12, 0), (0.0825, 0.012, 0.0825), bl.TEAL, lod, 0.003)  # glow band
            for k in range(1, int(height // 2) + (0 if height % 2 == 0 else 1)):
                if 2.0 * k < height - 0.2:
                    v.box(b, (0, 2.0 * k, 0), (0.1, 0.03, 0.1), bl.STEEL, lod, 0.006)
        if lod == 0:
            for sx in (-1, 1):
                for sz in (-1, 1):
                    v.box(b, (sx * 0.15, 0.036, sz * 0.15), (0.015, 0.008, 0.015), bl.STEEL, lod, 0.002)
        return b

    return fn


def landing(size):
    def fn(lod):
        b = kit.Builder("landing")
        h = size / 2
        walk_rect(b, -h, h, -h, h, ["x-", "x+", "z-", "z+"], lod)
        return b

    return fn


def bridge(lod):
    b = kit.Builder("bridge")
    length = 8.0
    walk_rect(b, -length / 2, length / 2, -HALF, HALF, ["z-", "z+"], lod)
    nu = (8, 6, 4)[lod]
    bays = 8
    for s in (-1, 1):
        z = s * (HALF - 0.04)
        v.rod(b, (-length / 2, 1.0, z), (length / 2, 1.0, z), 0.04, bl.STEEL, lod, nu=nu)
        for k in range(bays + 1):
            x = -length / 2 + length * k / bays
            v.rod(b, (x, -0.05, z), (x, 1.0, z), 0.03, bl.GRAPHITE, lod, nu=nu)
            if k < bays and lod < 2:
                x2 = x + length / bays
                a, c = ((x, -0.05, z), (x2, 1.0, z)) if k % 2 == 0 else ((x, 1.0, z), (x2, -0.05, z))
                v.rod(b, a, c, 0.02, bl.GRAPHITE, lod, nu=nu)
    return b


SPIRAL_STEPS = 16
SPIRAL_RISE = 0.2


def spiral(lod):
    b = kit.Builder("spiral")
    r_in, r_out = 0.14, 1.25
    top_y = SPIRAL_STEPS * SPIRAL_RISE
    v.rod(b, (0, 0.0, 0), (0, top_y + 1.0, 0), 0.12, bl.GRAPHITE, lod, nu=(16, 10, 6)[lod])
    rail_pts = []
    for i in range(SPIRAL_STEPS):
        a0 = 2 * math.pi * i / SPIRAL_STEPS
        a1 = 2 * math.pi * (i + 1) / SPIRAL_STEPS + 0.03
        y = SPIRAL_RISE * (i + 1)
        outline = [(r_in * math.cos(a0), r_in * math.sin(a0)), (r_out * math.cos(a0), r_out * math.sin(a0)),
                   (r_out * math.cos(a1), r_out * math.sin(a1)), (r_in * math.cos(a1), r_in * math.sin(a1))]
        bl.prism(b, outline, "y", y - 0.05, y, bl.GRAPHITE, cap_top=bl.IVORY)
        am = (a0 + a1) / 2
        px, pz = 1.2 * math.cos(am), 1.2 * math.sin(am)
        rail_pts.append((px, y + 1.0, pz))
        if lod < 2:
            v.rod(b, (px, y, pz), (px, y + 1.0, pz), 0.015, bl.STEEL, lod, nu=(8, 6, 4)[lod])
            if lod == 0:
                v.box(b, ((r_out - 0.04) * math.cos(a0 + 0.02), y + 0.004, (r_out - 0.04) * math.sin(a0 + 0.02)), (0.02, 0.004, 0.18), bl.TEAL, lod, 0.0, rot_x=0.0)
    v.rail(b, rail_pts, 0.025, bl.STEEL, lod)
    return b


def main():
    pieces, anchors = {}, {}
    arms = {"straight": ("-x", "+x"), "corner": ("-x", "+z"), "t": ("-x", "+x", "+z"), "cross": ("-x", "+x", "+z", "-z")}
    for kind, a in arms.items():
        for length in (2, 4):
            name = f"gantry_catwalk_{kind}_{length}m"
            pieces[name] = (catwalk(float(length), a), False)
            anchors[f"{name}__a"] = (-length / 2, 0.0, 0.0)
            anchors[f"{name}__b"] = (length / 2 if "+x" in a else 0.0, 0.0, length / 2 if "+z" in a and "+x" not in a else 0.0)
    for length in (2, 4):
        name = f"gantry_stairs_{length}m"
        pieces[name] = (stairs(float(length)), True)
        anchors[f"{name}__bottom"] = (-length / 2, 0.0, 0.0)
        anchors[f"{name}__top"] = (length / 2, length * 0.5, 0.0)
        name = f"gantry_ladder_{length}m"
        pieces[name] = (ladder(float(length)), False)
        anchors[f"{name}__bottom"] = (0.0, 0.0, 0.0)
        anchors[f"{name}__top"] = (0.0, float(length), 0.0)
        name = f"gantry_landing_{length}m"
        pieces[name] = (landing(float(length)), False)
    for height in (2, 4, 6, 8):
        name = f"gantry_post_{height}m"
        pieces[name] = (post(float(height)), False)
        anchors[f"{name}__top"] = (0.0, float(height), 0.0)
    pieces["gantry_bridge_8m"] = (bridge, False)
    anchors["gantry_bridge_8m__a"] = (-4.0, 0.0, 0.0)
    anchors["gantry_bridge_8m__b"] = (4.0, 0.0, 0.0)
    pieces["gantry_spiral_stairs"] = (spiral, False)
    anchors["gantry_spiral_stairs__bottom"] = (1.2, 0.0, 0.0)
    anchors["gantry_spiral_stairs__top"] = (1.2 * math.cos(2 * math.pi), SPIRAL_STEPS * SPIRAL_RISE, 0.0)
    bl.build_kit(ASSET_ID, pieces, anchors)


main()
