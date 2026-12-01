"""Source script: glide_rail (Glide Rail family, M2-W6, art-direction 7.2: low maglev rail, teal emitter strip, rounded ends).

Three modular templates the client instances along the rail graph: a 2 m straight, a Fork (one stem, two 22 degree branches;
a Join is the Fork turned 180 degrees about Y) and a Stop (a short straight with a raised stop plate). Every template is
0.5 m wide, 0.19 m tall and runs along +Z (flow direction). Each piece sits at its own x offset (named `<piece>_pivot`) so the
AO bake keeps them apart; the client bakes each mesh relative to that pivot.

Meshes (each as <piece>_LOD0..2): straight, straight_emit, fork, fork_emit, stop, stop_emit, stop_bar.
    *_emit    teal emitter strips (runtime: emissive teal, brighter as a puck passes)
    stop_bar  the stop plate (pivot stop_bar_pivot: rotate about X to lower it when released)
Empties (rail connector frames, +Z = flow): straight_pivot, straight_in/out; fork_pivot, fork_in, fork_out_l, fork_out_r;
stop_pivot, stop_in, stop_bar_pivot.

    blender --background --python assets/models/production/glide_rail.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import production_lib as p  # noqa: E402

v = p.v
kit = p.kit

ASSET_ID = "glide_rail"
X_STRAIGHT, X_FORK, X_STOP = 0.0, 4.0, 8.0
BRANCH = math.radians(22.0)
BRANCH_LEN = 1.1
Y_BEAM = 0.1
Y_TOP = 0.165


def segment(b, x0, z0, z1, lod, yaw=0.0, emit=False):
    """One straight run from z0 to z1 at x offset x0 (rotated about its start for branches)."""
    ln = (z1 - z0) / 2.0
    zc = (z0 + z1) / 2.0
    if emit:
        p.slab(b, (x0, Y_TOP + 0.002, zc), (0.1, 0.006, max(0.05, ln - 0.1)), v.TEAL, lod, 0.002, yaw=yaw) if yaw else v.box(
            b, (x0, Y_TOP + 0.002, zc), (0.1, 0.006, max(0.05, ln - 0.1)), v.TEAL, lod, 0.002
        )
        return

    def build():
        v.box(b, (x0, Y_BEAM, zc), (0.25, 0.05, ln), v.TEAL_DEEP, lod, 0.02)
        for s in (-1, 1):
            v.box(b, (x0 + s * 0.2, Y_TOP, zc), (0.035, 0.028, max(0.05, ln - 0.06)), v.IVORY, lod, 0.01)
        for z in (z0 + 0.12, z1 - 0.12):  # connector collars and feet
            v.box(b, (x0, Y_BEAM, z), (0.27, 0.055, 0.06), v.STEEL, lod, 0.015)
            v.box(b, (x0, 0.035, z), (0.2, 0.035, 0.07), v.GRAPHITE, lod, 0.01)
        if lod == 0:
            for k in range(1, 4):
                v.box(b, (x0, Y_BEAM - 0.052, z0 + (z1 - z0) * k / 4.0), (0.18, 0.012, 0.02), v.STEEL, 2, 0)

    if yaw:
        p.xf(b, build, (x0, 0.0, z0), yaw=yaw)
    else:
        build()


def build_straight(lod, emit=False):
    b = kit.Builder(f"{ASSET_ID}_straight{'_emit' if emit else ''}_LOD{lod}")
    segment(b, X_STRAIGHT, -1.0, 1.0, lod, emit=emit)
    return b


def fork_parts(b, lod, emit):
    segment(b, X_FORK, -1.0, 0.0, lod, emit=emit)
    for s in (-1, 1):
        yaw = s * BRANCH
        # Branch starts at the origin and fans out; emit strips follow the same rotation about the origin.
        if emit:
            p.xf(
                b,
                lambda: v.box(b, (X_FORK, Y_TOP + 0.002, BRANCH_LEN / 2.0), (0.1, 0.006, BRANCH_LEN / 2.0 - 0.1), v.TEAL, lod, 0.002),
                (X_FORK, 0.0, 0.0),
                yaw=yaw,
            )
        else:
            segment(b, X_FORK, 0.0, BRANCH_LEN, lod, yaw=yaw)
    if not emit:
        v.rod(b, (X_FORK, Y_BEAM - 0.05, 0.0), (X_FORK, Y_BEAM + 0.05, 0.0), 0.3, v.TEAL_DEEP, lod, nu=(24, 14, 8)[lod])


def build_fork(lod, emit=False):
    b = kit.Builder(f"{ASSET_ID}_fork{'_emit' if emit else ''}_LOD{lod}")
    fork_parts(b, lod, emit)
    return b


def build_stop(lod, emit=False):
    b = kit.Builder(f"{ASSET_ID}_stop{'_emit' if emit else ''}_LOD{lod}")
    segment(b, X_STOP, -1.0, 0.0, lod, emit=emit)
    if not emit:
        v.box(b, (X_STOP, 0.2, -0.04), (0.25, 0.1, 0.05), v.YELLOW, lod, 0.015)  # bumper block behind the plate
        v.box(b, (X_STOP, 0.3, -0.04), (0.22, 0.01, 0.052), v.GRAPHITE, lod, 0.004)
    return b


def build_stop_bar(lod):
    b = kit.Builder(f"{ASSET_ID}_stop_bar_LOD{lod}")
    v.box(b, (X_STOP, 0.33, -0.2), (0.27, 0.17, 0.02), v.YELLOW, lod, 0.008)
    if lod < 2:
        for k in range(3):
            p.slab(b, (X_STOP - 0.14 + k * 0.14, 0.33, -0.2), (0.025, 0.17, 0.022), v.GRAPHITE, lod, 0.003, roll=0.6)
    return b


def main():
    pivots = {
        "straight_pivot": (X_STRAIGHT, 0.0, 0.0),
        "straight_in": (X_STRAIGHT, Y_TOP, -1.0),
        "straight_out": (X_STRAIGHT, Y_TOP, 1.0),
        "fork_pivot": (X_FORK, 0.0, 0.0),
        "fork_in": (X_FORK, Y_TOP, -1.0),
        "fork_out_l": (X_FORK - BRANCH_LEN * math.sin(BRANCH), Y_TOP, BRANCH_LEN * math.cos(BRANCH)),
        "fork_out_r": (X_FORK + BRANCH_LEN * math.sin(BRANCH), Y_TOP, BRANCH_LEN * math.cos(BRANCH)),
        "stop_pivot": (X_STOP, 0.0, 0.0),
        "stop_in": (X_STOP, Y_TOP, -1.0),
        "stop_bar_pivot": (X_STOP, 0.16, -0.2),
    }
    pieces = {
        "straight": build_straight,
        "straight_emit": lambda lod: build_straight(lod, True),
        "fork": build_fork,
        "fork_emit": lambda lod: build_fork(lod, True),
        "stop": build_stop,
        "stop_emit": lambda lod: build_stop(lod, True),
        "stop_bar": build_stop_bar,
    }
    p.build(ASSET_ID, pieces, pivots, ao_distance=0.15)


main()
