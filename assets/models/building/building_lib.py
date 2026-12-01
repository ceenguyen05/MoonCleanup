"""Shared helpers for the M2-W8 building-piece scripts (decks.py, gantries.py, rails.py, panels.py).

Same method as the vehicle scripts (vehicle_lib.py, which this reuses for palette, P(), boxes, rods and ellipsoids):
procedural headless-Blender modelling in the game frame (+Z forward, +Y up, +X right), the Brightside palette baked into
COLOR_0 as linear albedo x vertex AO, one vertex-colour material, no textures, no UVs. A kit GLB holds many pieces as
`<piece>_LOD0..2` meshes that all sit at the origin (each piece is modelled around its own origin, like the vehicle LODs);
the runtime clones them by name. Empties are anchors/pivots named `<piece>__<anchor>`.

Palette slot semantics for the runtime finish materials (Brushed, Tread, Mesh, Glow, Chevron; art-direction 7.3):
    IVORY      main walking surface / panel skin    -> finish pattern + tint
    GRAPHITE   structural frame, beams, posts       -> always dark steel
    STEEL      rails, bezels, hardware              -> bright metal
    TEAL       edge/glow strip                      -> emissive in the Glow finish
    YELLOW     hazard detail (grab bars, bands)
    GLASS      window panes (separate `<piece>_glass` meshes, runtime renders translucent)
    LENS       lamp lens (separate `<piece>_lens` mesh, emissive at night)

Original procedural code for Clean The Moon!; no external meshes.
"""

import math
import os
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "vehicles"))

import numpy as np  # noqa: E402

import vehicle_lib as v  # noqa: E402

kit = v.kit
lib = v.lib
bpy = v.bpy
P = v.P

IVORY, TEAL, TEAL_DEEP, YELLOW, GRAPHITE, STEEL, SMOKE, LENS, AMBER, GLASS = (
    v.IVORY, v.TEAL, v.TEAL_DEEP, v.YELLOW, v.GRAPHITE, v.STEEL, v.SMOKE, v.LENS, v.AMBER, v.GLASS,
)


# ------------------------------------------------------------------------------------------- low-level


def _newell(pts):
    n = np.zeros(3)
    for i in range(len(pts)):
        n += np.cross(pts[i], pts[(i + 1) % len(pts)])
    return n


def emit(b, verts, faces, slots, desired=None):
    """Append faces over shared `verts` (game frame). Winding is fixed per face: against `desired[i]` (a vector) when
    given, else outward from the shell centroid (convex solids only)."""
    pts = np.array(verts, dtype=float)
    centre = pts.mean(axis=0)
    base = len(b.verts)
    b.verts.extend(P(*p) for p in verts)
    for i, face in enumerate(faces):
        fp = pts[list(face)]
        n = _newell(fp)
        want = np.array(desired[i], dtype=float) if desired is not None and desired[i] is not None else fp.mean(axis=0) - centre
        order = list(reversed(face)) if float(np.dot(n, want)) < 0.0 else list(face)
        b.faces.append([base + k for k in order])
        b.face_slot.append(slots[i] if isinstance(slots, (list, tuple)) else slots)
        b.face_part.append(0)
    b.shells.append({"slot": slots if not isinstance(slots, (list, tuple)) else -1, "part": 0, "faces": len(faces)})


def inset(poly, d):
    """Convex polygon [(a, b)...] moved inward by `d` (negative = outward); vertex count preserved."""
    n = len(poly)
    area = sum(poly[i][0] * poly[(i + 1) % n][1] - poly[(i + 1) % n][0] * poly[i][1] for i in range(n))
    sign = 1.0 if area > 0 else -1.0
    lines = []
    for i in range(n):
        (x0, y0), (x1, y1) = poly[i], poly[(i + 1) % n]
        dx, dy = x1 - x0, y1 - y0
        length = math.hypot(dx, dy)
        nx, ny = -dy / length * sign, dx / length * sign  # inward normal
        lines.append(((x0 + nx * d, y0 + ny * d), (dx, dy)))
    out = []
    for i in range(n):
        (p, dp), (q, dq) = lines[i - 1], lines[i]
        det = dp[0] * dq[1] - dp[1] * dq[0]
        if abs(det) < 1e-9:
            out.append(q)
            continue
        t = ((q[0] - p[0]) * dq[1] - (q[1] - p[1]) * dq[0]) / det
        out.append((p[0] + dp[0] * t, p[1] + dp[1] * t))
    return out


def _lift(pt2, axis, a):
    """2-D point + axis coordinate -> game xyz. axis 'y': pt=(x, z); 'z': pt=(x, y); 'x': pt=(z, y)."""
    if axis == "y":
        return (pt2[0], a, pt2[1])
    if axis == "z":
        return (pt2[0], pt2[1], a)
    return (a, pt2[1], pt2[0])


def _axis_vec(axis, s):
    return {"y": (0, s, 0), "z": (0, 0, s), "x": (s, 0, 0)}[axis]


def prism(b, outline, axis, a0, a1, side, cap_top=None, cap_bottom=None, edge_slots=None):
    """Convex polygon extruded along `axis` from a0 to a1 (closed solid)."""
    n = len(outline)
    verts = [_lift(p, axis, a0) for p in outline] + [_lift(p, axis, a1) for p in outline]
    faces = [list(range(n)), list(range(n, 2 * n))]
    slots = [cap_bottom if cap_bottom is not None else side, cap_top if cap_top is not None else side]
    for i in range(n):
        faces.append([i, (i + 1) % n, n + (i + 1) % n, n + i])
        slots.append(edge_slots[i] if edge_slots is not None else side)
    emit(b, verts, faces, slots)


def chamfer_slab(b, outline, y0, y1, side, top, lod, chamfer=0.03):
    """Deck slab: walls, 45-degree top chamfer, flat top. LOD2 = plain prism."""
    c = chamfer if lod < 2 else 0.0
    if c <= 1e-6:
        prism(b, outline, "y", y0, y1, side, cap_top=top)
        return
    n = len(outline)
    ring = inset(outline, c)
    verts = [(x, y0, z) for x, z in outline] + [(x, y1 - c, z) for x, z in outline] + [(x, y1, z) for x, z in ring]
    faces = [list(range(n)), list(range(2 * n, 3 * n))]
    slots = [side, top]
    for i in range(n):
        j = (i + 1) % n
        faces.append([i, j, n + j, n + i])
        slots.append(side)
        faces.append([n + i, n + j, 2 * n + j, 2 * n + i])
        slots.append(side)
    emit(b, verts, faces, slots)


def ring_strip(b, outer, inner, axis, a0, a1, slot):
    """Raised ring between two n-point outlines (outer, inner) from a0 to a1: front annulus + outer and inner walls."""
    n = len(outer)
    verts = [_lift(p, axis, a1) for p in outer] + [_lift(p, axis, a1) for p in inner]
    verts += [_lift(p, axis, a0) for p in outer] + [_lift(p, axis, a0) for p in inner]
    cx = sum(p[0] for p in outer) / n
    cy = sum(p[1] for p in outer) / n
    faces, desired = [], []
    for i in range(n):
        j = (i + 1) % n
        faces.append([i, j, n + j, n + i])
        desired.append(_axis_vec(axis, 1))
        faces.append([i, j, 2 * n + j, 2 * n + i])  # outer wall
        mid = ((outer[i][0] + outer[j][0]) / 2 - cx, (outer[i][1] + outer[j][1]) / 2 - cy)
        desired.append(_lift(mid, axis, 0))
        faces.append([n + i, n + j, 3 * n + j, 3 * n + i])  # inner wall (faces the hole)
        mid2 = ((inner[i][0] + inner[j][0]) / 2 - cx, (inner[i][1] + inner[j][1]) / 2 - cy)
        d2 = _lift(mid2, axis, 0)
        desired.append((-d2[0], -d2[1], -d2[2]))
    emit(b, verts, faces, slot, desired)


def rect_poly(x0, x1, a0, a1):
    return [(x0, a0), (x1, a0), (x1, a1), (x0, a1)]


def regular_poly(sides, radius, rot=0.0):
    return [(radius * math.cos(rot + 2 * math.pi * k / sides), radius * math.sin(rot + 2 * math.pi * k / sides)) for k in range(sides)]


def slab_grid(b, x0, x1, y0, y1, z0, z1, nx, ny, slot):
    """Closed slab whose front/back faces are subdivided nx x ny (cloth that the runtime waves per vertex)."""
    verts, faces = [], []
    idx = {}

    def vid(i, j, side):
        key = (i, j, side)
        if key not in idx:
            idx[key] = len(verts)
            verts.append((x0 + (x1 - x0) * i / nx, y0 + (y1 - y0) * j / ny, z1 if side else z0))
        return idx[key]

    for side in (0, 1):
        for j in range(ny):
            for i in range(nx):
                faces.append([vid(i, j, side), vid(i + 1, j, side), vid(i + 1, j + 1, side), vid(i, j + 1, side)])
    for i in range(nx):  # top and bottom edges
        faces.append([vid(i, ny, 0), vid(i + 1, ny, 0), vid(i + 1, ny, 1), vid(i, ny, 1)])
        faces.append([vid(i, 0, 0), vid(i + 1, 0, 0), vid(i + 1, 0, 1), vid(i, 0, 1)])
    for j in range(ny):  # left and right edges
        faces.append([vid(0, j, 0), vid(0, j + 1, 0), vid(0, j + 1, 1), vid(0, j, 1)])
        faces.append([vid(nx, j, 0), vid(nx, j + 1, 0), vid(nx, j + 1, 1), vid(nx, j, 1)])
    emit(b, verts, faces, slot)


# ------------------------------------------------------------------------------------------ kit export


def build_kit(asset_id, pieces, anchors, lods=3):
    """pieces: {name: (fn(lod) -> Builder, ao: bool)}; anchors: {name: (x, y, z)} (game frame)."""
    args = lib.cli_args()
    steps = lib.Steps()
    lib.reset_scene()
    lib.ensure_world(ao_distance=0.25)
    material = kit.flat_material(asset_id)
    objects = {}
    for piece, (fn, _ao) in pieces.items():
        for lod in range(lods):
            obj = fn(lod).to_object(f"{piece}_LOD{lod}", material)
            kit.shade_smooth(obj, 40.0)
            objects[(piece, lod)] = obj
    steps.mark("geometry")
    for (piece, lod), obj in objects.items():
        if not pieces[piece][1] or lod > 1:
            continue
        for other in objects.values():
            other.hide_render = other is not obj
        kit.bake_ao_into_green(obj, samples=16 if lod == 0 else 8, floor=0.6)
    for obj in objects.values():
        obj.hide_render = False
        v.bake_palette(obj)
    steps.mark("vertex AO + palette")
    sockets = [kit.add_socket(name, P(*pos)) for name, pos in anchors.items()]
    size = kit.export_glb(args.out, list(objects.values()) + sockets)
    steps.mark("export")
    tri = {p: [lib.triangle_count(objects[(p, l)]) for l in range(lods)] for p in pieces}
    report = {
        "asset": asset_id,
        "placeholder": False,
        "pieceTriangles": tri,
        "lodTotals": [sum(t[l] for t in tri.values()) for l in range(lods)],
        "anchors": list(anchors),
        "rawBytes": size,
        "steps": steps.items,
        "totalSeconds": steps.total(),
    }
    lib.write_report(args.report, report)
    print(f"[ctm] {asset_id}: {len(pieces)} pieces, LOD totals {report['lodTotals']}", flush=True)
    return report
