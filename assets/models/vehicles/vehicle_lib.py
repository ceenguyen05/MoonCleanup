"""Shared helpers for the M2-W3 vehicle scripts (carryall.py, bulldust.py, behemoth.py).

Same method as trundle.py: procedural headless-Blender modelling in the game frame (+Z forward, +Y up, +X right, origin =
chassis ground point), colours from the Brightside PBR palette (art-direction 5.1) baked into COLOR_0 as linear albedo x
vertex AO, one vertex-colour material, no textures. Blender's exporter maps Blender (x, y, z) -> glTF (x, z, -y), which `P`
inverts. Meshes are exported as `<piece>_LOD<n>` (vertices in the asset frame); pivots, seats and anchors are empties.

Original procedural code for Clean The Moon!; no external meshes.
"""

import itertools
import math
import os
import sys

sys.dont_write_bytecode = True  # keep __pycache__ out of the repo
sys.path.insert(
    0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "tools", "asset-pipeline", "src", "blender")
)

import bpy  # noqa: E402
import numpy as np  # noqa: E402

import ctm_blockout as kit  # noqa: E402
import ctm_lib as lib  # noqa: E402

(IVORY, TEAL, TEAL_DEEP, YELLOW, GRAPHITE, STEEL, SMOKE, LENS, BRISTLE, BRISTLE_DARK, AMBER, RUBBER, DUST, GLASS) = range(14)
HEX = {
    IVORY: 0xE4DCCB, TEAL: 0x1C8C84, TEAL_DEEP: 0x0E5E5C, YELLOW: 0xF2B705, GRAPHITE: 0x2B2F34, STEEL: 0xC9CCCF,
    SMOKE: 0x3A3F46, LENS: 0xFFF4CF, BRISTLE: 0x7A6650, BRISTLE_DARK: 0x4E4233, AMBER: 0xFFB02E, RUBBER: 0x1B1E22,
    DUST: 0x4A3A30, GLASS: 0x6E8F99,
}


def P(x, y, z):
    """Game frame (x right, y up, z forward) -> Blender (z up, forward = -y)."""
    return (x, -z, y)


def lin(c):
    c = c / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _nu(big, lod):
    nu, nv = (24, 12) if big > 0.6 else (16, 8) if big > 0.2 else (12, 6) if big > 0.06 else (8, 4)
    if lod == 1:
        return max(8, nu // 2), max(4, nv // 2)
    if lod >= 2:
        return max(6, nu // 3), max(3, nv // 3)
    return nu, nv


def ell(b, center, half, slot, e_h=2.0, e_v=2.0, lod=0, z_range=None):
    """Superellipsoid with half extents in the game frame (x, y, z)."""
    nu, nv = _nu(max(half), lod)
    b.add_superellipsoid(P(*center), (half[0], half[2], half[1]), slot, 0, e_h, e_v, nu, nv, z_range=z_range)


def rod(b, a, c, r, slot, lod, caps=(False, False), cap_rings=2, nu=None):
    """Round bar from `a` to `c` (game frame); flat ends unless `caps` asks for hemispheres."""
    n = nu if nu is not None else (16, 10, 6)[lod]
    b.add_tube([P(*a), P(*c)], [r, r], slot, 0, n, cap_rings, 1.0, caps)


def tube(b, pts, radii, slot, lod, caps=(False, False), nu=None, cap_rings=1):
    n = nu if nu is not None else (24, 14, 8)[lod]
    b.add_tube([P(*p) for p in pts], radii, slot, 0, n, cap_rings, 1.0, caps)


def rail(b, pts, r, slot, lod, corner=0.0):
    """Polyline of round bars with a hemispherical joint ball at each bend (grab rails, cages)."""
    for i in range(len(pts) - 1):
        rod(b, pts[i], pts[i + 1], r, slot, lod, (False, False), nu=(10, 8, 6)[lod])
    if lod < 2:
        for p in pts[1:-1]:
            ell(b, p, (r * 1.02, r * 1.02, r * 1.02), slot, 2.0, 2.0, 2)


def box(b, center, half, slot, lod=0, bevel=0.03, rot_x=0.0):
    """Chamfered box (hard 45-degree bevel; LOD2 = plain 8-vertex box). `rot_x` rotates about the game X axis."""
    hx, hy, hz = half
    c = min(bevel, hx * 0.45, hy * 0.45, hz * 0.45) if lod < 2 else 0.0
    signs = list(itertools.product((-1, 1), repeat=3))
    verts, faces = [], []
    if c <= 1e-6:
        verts = [(sx * hx, sy * hy, sz * hz) for sx, sy, sz in signs]
        idx = {s: i for i, s in enumerate(signs)}
        for axis in range(3):
            for side in (-1, 1):
                a1, a2 = [k for k in range(3) if k != axis]
                ring = []
                for p, q in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                    s = [0, 0, 0]
                    s[axis], s[a1], s[a2] = side, p, q
                    ring.append(idx[tuple(s)])
                faces.append(ring)
    else:
        dims = (hx, hy, hz)
        corner_vert = {}  # (corner sign tuple, axis) -> vertex index
        for s in signs:
            for axis in range(3):
                v = [s[k] * (dims[k] if k == axis else dims[k] - c) for k in range(3)]
                corner_vert[(s, axis)] = len(verts)
                verts.append(tuple(v))
        for axis in range(3):
            a1, a2 = [k for k in range(3) if k != axis]
            for side in (-1, 1):
                ring = []
                for p, q in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                    s = [0, 0, 0]
                    s[axis], s[a1], s[a2] = side, p, q
                    ring.append(corner_vert[(tuple(s), axis)])
                faces.append(ring)
        for s in signs:  # edge bevels: one per pair of corners differing in a single sign
            for axis in range(3):
                if s[axis] != -1:
                    continue
                t = list(s)
                t[axis] = 1
                t = tuple(t)
                a1, a2 = [k for k in range(3) if k != axis]
                faces.append([corner_vert[(s, a1)], corner_vert[(t, a1)], corner_vert[(t, a2)], corner_vert[(s, a2)]])
        for s in signs:
            faces.append([corner_vert[(s, 0)], corner_vert[(s, 1)], corner_vert[(s, 2)]])
    # Orient every face outward (convex shape centred on the origin) so the shell winding is consistent.
    fixed = []
    for face in faces:
        pts = [verts[i] for i in face]
        n = np.zeros(3)
        for i in range(len(pts)):
            a, bb = np.array(pts[i]), np.array(pts[(i + 1) % len(pts)])
            n += np.cross(a, bb)
        centroid = np.mean(np.array(pts), axis=0)
        fixed.append(list(reversed(face)) if float(np.dot(n, centroid)) < 0.0 else face)
    ca, sa = math.cos(rot_x), math.sin(rot_x)
    out = []
    for x, y, z in verts:
        y2, z2 = y * ca - z * sa, y * sa + z * ca
        out.append(P(x + center[0], y2 + center[1], z2 + center[2]))
    b._append(out, fixed, slot, 0, True)


def ring_of_boxes(b, center, radius, count, half, slot, lod, bevel=0.02, phase=0.0):
    """Boxes around an X-axis wheel (cleats, treads, bolts): local Y is radial, half = (x, radial, tangential)."""
    for k in range(count):
        a = phase + 2.0 * math.pi * k / count
        c = (center[0], center[1] + math.cos(a) * radius, center[2] + math.sin(a) * radius)
        box(b, c, half, slot, lod, bevel, rot_x=a)


def bake_palette(obj, phase_alpha=None):
    """COLOR_0 (slot, AO, part) -> linear palette albedo x AO, alpha 1."""
    mesh = obj.data
    layer = mesh.color_attributes["Col"]
    n = len(mesh.loops)
    cols = np.empty(n * 4, np.float32)
    layer.data.foreach_get("color", cols)
    cols = cols.reshape(n, 4)
    slots = np.rint(cols[:, 0] * kit.SLOT_SCALE).astype(int)
    table = np.zeros((16, 3), np.float32)
    for slot, hexv in HEX.items():
        table[slot] = (lin((hexv >> 16) & 255), lin((hexv >> 8) & 255), lin(hexv & 255))
    ao = cols[:, 1:2]
    out = np.ones((n, 4), np.float32)
    out[:, :3] = table[slots] * ao
    layer.data.foreach_set("color", out.ravel())
    mesh.update()


def build_vehicle(asset_id, pieces, pivots, ao_distance=0.2, lods=3, extra_report=None):
    """Build, bake and export one vehicle.

    pieces: {piece_name: fn(lod) -> Builder}; pivots: {name: (x, y, z)} in the game frame.
    """
    args = lib.cli_args()
    steps = lib.Steps()
    lib.reset_scene()
    lib.ensure_world(ao_distance=ao_distance)
    material = kit.flat_material(asset_id)
    objects = {}
    for piece, fn in pieces.items():
        for lod in range(lods):
            b = fn(lod)
            obj = b.to_object(f"{piece}_LOD{lod}", material)
            kit.shade_smooth(obj, 50.0)
            objects[(piece, lod)] = obj
    steps.mark("geometry")
    for lod in range(lods):
        # Bake each level against the same level of the other pieces only (coincident LOD copies would shade each other).
        for (piece, l), obj in objects.items():
            obj.hide_render = l != lod
        for (piece, l), obj in objects.items():
            if l == lod:
                kit.bake_ao_into_green(obj, samples=24 if lod == 0 else 12, floor=0.55)
    for obj in objects.values():
        obj.hide_render = False
        bake_palette(obj)
    steps.mark("vertex AO + palette")
    sockets = [kit.add_socket(name, P(*pos)) for name, pos in pivots.items()]
    size = kit.export_glb(args.out, list(objects.values()) + sockets)
    steps.mark("export")
    low, top = [1e9] * 3, [-1e9] * 3
    for (piece, lod), obj in objects.items():
        if lod != 0:
            continue
        lo, hi = lib.bounds(obj)
        low = [min(low[i], lo[i]) for i in range(3)]
        top = [max(top[i], hi[i]) for i in range(3)]
    tri = {p: [lib.triangle_count(objects[(p, l)]) for l in range(lods)] for p in pieces}
    report = {
        "asset": asset_id,
        "placeholder": False,
        "sizeM_blender_xyz": [round(top[i] - low[i], 4) for i in range(3)],
        "pieceTriangles": tri,
        "lodTotals": [sum(v[l] for v in tri.values()) for l in range(lods)],
        "pivots": list(pivots),
        "rawBytes": size,
        "steps": steps.items,
        "totalSeconds": steps.total(),
    }
    if extra_report:
        report.update(extra_report)
    lib.write_report(args.report, report)
    print(f"[ctm] {asset_id}: LOD totals {report['lodTotals']} size(blender xyz) {report['sizeM_blender_xyz']}", flush=True)
    return report
