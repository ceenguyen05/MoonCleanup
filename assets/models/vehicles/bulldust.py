"""Source script: bulldust (Bulldust articulated dust-scoop, M2-W3-T02, art-direction vehicle table).

Brightside's heavy cleaner: 5.5 x 2.6 x 2.4 m, two articulated bodies. The FRONT body carries the intake: a wide mouth with a
brush roller and a rubber-flap skirt (nine strips) hanging to just above the regolith. The REAR body carries the smoked
hopper, behind an open yellow roll-cage seat. A yoke and a vertical pin form the visible articulation joint. Four block-tread
wheels (staggered tread rows). Game frame: +Z forward, +Y up, +X right, origin = ground point under the joint midpoint.

Meshes (<piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    front_body    frame, shell, intake housing + lip, duct, front fenders, axle, yoke arms          (front group)
    skirt         nine rubber flap strips hanging from skirt_pivot (runtime: ripple / lift)          (front group)
    roller        intake brush roller, modelled at intake_roller_pivot (spins about X)               (front group)
    rear_body     frame, hopper, cab floor, seat, roll cage, fenders, axle, hinge tongue + pin       (rear group)
    lamps         head lamps, cage work-lamp bar, tail lamps, amber beacon
    wheel         ONE block-tread wheel + hub, modelled at wheel_pivot_fl; instanced at wheel_pivot_*
Empties: articulation_pivot (yaw the rear group about +Y here), wheel_pivot_fl/fr (front group) and rl/rr (rear group),
intake_roller_pivot, skirt_pivot (hinge line, flaps hang to -Y), seat_0 (rear group), hopper_anchor, exhaust_anchor.

    blender --background --python assets/models/vehicles/bulldust.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from mathutils import Matrix  # noqa: E402

import vehicle_lib as v  # noqa: E402

kit = v.kit

ASSET_ID = "bulldust"
WHEEL_R = 0.62
TREAD_HALF = 0.17
TRACK_X = 1.12
FRONT_AXLE_Z = 1.5
REAR_AXLE_Z = -1.65
JOINT_Z = 0.1
SKIRT_Z = 2.8
SKIRT_TOP = 0.84
ROLLER = (0.0, 0.5, 2.6)
ROLLER_R = 0.28
STRIPS = 9


def build_wheel(lod):
    b = kit.Builder(f"{ASSET_ID}_wheel_LOD{lod}")
    cx, cy, cz = -TRACK_X, WHEEL_R, FRONT_AXLE_Z
    h = TREAD_HALF
    base = WHEEL_R - 0.07
    v.tube(b, [(cx - h, cy, cz), (cx - h * 0.85, cy, cz), (cx + h * 0.85, cy, cz), (cx + h, cy, cz)], [base - 0.03, base, base, base - 0.03], v.RUBBER, lod, nu=(28, 16, 10)[lod])
    count = (14, 10, 8)[lod]
    for row, (dx, phase) in enumerate(((-h * 0.5, 0.0), (h * 0.5, math.pi / count))):
        v.ring_of_boxes(b, (cx + dx, cy, cz), base + 0.03, count, (h * 0.5 - 0.004, 0.045, 0.11), v.GRAPHITE, lod, 0.012, phase)
    v.rod(b, (cx - h - 0.01, cy, cz), (cx + h + 0.01, cy, cz), 0.3, v.STEEL, lod)
    for s in (-1, 1):
        v.rod(b, (cx + s * (h + 0.01), cy, cz), (cx + s * (h + 0.045), cy, cz), 0.15, v.YELLOW, lod)
    if lod == 0:
        for s in (-1, 1):
            v.ring_of_boxes(b, (cx + s * (h + 0.012), cy, cz), 0.23, 8, (0.014, 0.018, 0.018), v.STEEL, lod, 0.005)
    return b


def build_roller(lod):
    b = kit.Builder(f"{ASSET_ID}_roller_LOD{lod}")
    bands = (9, 5, 3)[lod]
    span = 2.2
    w = span / bands
    cx, cy, cz = ROLLER
    for k in range(bands):
        x0 = cx - span / 2 + k * w + 0.004
        v.tube(b, [(x0, cy, cz), (x0 + w - 0.008, cy, cz)], [ROLLER_R, ROLLER_R], v.BRISTLE if k % 2 == 0 else v.BRISTLE_DARK, lod, nu=(24, 14, 8)[lod])
    v.rod(b, (cx - 1.2, cy, cz), (cx + 1.2, cy, cz), 0.06, v.STEEL, lod)
    for s in (-1, 1):
        v.rod(b, (cx + s * 1.1, cy, cz), (cx + s * 1.17, cy, cz), 0.13, v.YELLOW, lod)
    return b


def build_skirt(lod):
    b = kit.Builder(f"{ASSET_ID}_skirt_LOD{lod}")
    pitch = 2.43 / STRIPS
    flap_h = 0.56
    for i in range(STRIPS):
        x = -1.215 + (i + 0.5) * pitch
        v.box(b, (x, SKIRT_TOP - flap_h / 2, SKIRT_Z), (pitch / 2 - 0.012, flap_h / 2, 0.012), v.RUBBER if i % 2 == 0 else v.SMOKE, lod, 0.006)
        if lod < 2 and i % 2 == 0:
            v.box(b, (x, SKIRT_TOP - flap_h + 0.04, SKIRT_Z + 0.003), (pitch / 2 - 0.02, 0.04, 0.012), v.YELLOW, lod, 0.004)
    return b


def build_front(lod):
    b = kit.Builder(f"{ASSET_ID}_front_body_LOD{lod}")
    v.box(b, (0, 0.82, 1.52), (0.95, 0.18, 1.2), v.TEAL_DEEP, lod, 0.03)
    v.ell(b, (0, 1.22, 1.5), (1.08, 0.42, 1.0), v.IVORY, 4.0, 4.0, lod)
    v.ell(b, (0, 1.6, 1.4), (0.86, 0.04, 0.72), v.TEAL, 4.0, 3.0, lod)
    # Intake: housing, dark mouth, lip bar the skirt hangs from, side cheeks.
    v.box(b, (0, 1.02, 2.6), (1.16, 0.3, 0.17), v.TEAL_DEEP, lod, 0.04)
    v.box(b, (0, 0.98, 2.775), (1.02, 0.22, 0.02), v.SMOKE, lod, 0.006)
    v.box(b, (0, SKIRT_TOP, 2.78), (1.22, 0.04, 0.05), v.TEAL, lod, 0.012)
    for s in (-1, 1):
        v.box(b, (s * 1.2, 0.82, 2.55), (0.04, 0.2, 0.28), v.TEAL, lod, 0.012)
        v.rod(b, (s * 1.12, ROLLER[1], ROLLER[2]), (s * 1.2, ROLLER[1], ROLLER[2]), 0.05, v.STEEL, lod)
    # Duct from the intake back toward the joint.
    v.box(b, (0, 1.72, 1.5), (0.52, 0.13, 1.0), v.SMOKE, lod, 0.04, rot_x=-0.22)
    for z in (0.7, 1.3, 1.9):
        v.box(b, (0, 1.72 + (1.5 - z) * 0.22, z), (0.56, 0.15, 0.03), v.TEAL, lod, 0.01, rot_x=-0.22)
    # Axle, diff, fenders.
    v.rod(b, (-TRACK_X, WHEEL_R, FRONT_AXLE_Z), (TRACK_X, WHEEL_R, FRONT_AXLE_Z), 0.08, v.STEEL, lod)
    v.ell(b, (0, WHEEL_R, FRONT_AXLE_Z), (0.25, 0.2, 0.24), v.GRAPHITE, 2.5, 2.5, lod)
    for s in (-1, 1):
        v.ell(b, (s * TRACK_X, 0.7, FRONT_AXLE_Z), (0.2, 0.5, 0.74), v.TEAL, 4.0, 2.4, lod, z_range=(0.0, 1.0))
    # Yoke: two arms reaching back around the hinge tongue.
    for y in (0.78, 1.32):
        v.box(b, (0, y, 0.2), (0.48, 0.06, 0.2), v.STEEL, lod, 0.015)
    # Panel louvres.
    if lod == 0:
        for s in (-1, 1):
            for i in range(4):
                v.box(b, (s * 1.085, 1.18, 1.0 + i * 0.16), (0.01, 0.14, 0.03), v.TEAL_DEEP, lod, 0.004)
    return b


def build_rear(lod):
    b = kit.Builder(f"{ASSET_ID}_rear_body_LOD{lod}")
    v.box(b, (0, 0.85, -1.4), (0.95, 0.2, 1.35), v.TEAL_DEEP, lod, 0.03)
    # Hinge tongue and vertical pin (yellow caps), the visible articulation joint.
    v.box(b, (0, 1.05, 0.0), (0.42, 0.1, 0.2), v.GRAPHITE, lod, 0.02)
    v.rod(b, (0, 0.72, JOINT_Z), (0, 1.42, JOINT_Z), 0.09, v.STEEL, lod)
    v.rod(b, (0, 1.38, JOINT_Z), (0, 1.46, JOINT_Z), 0.13, v.YELLOW, lod)
    v.rod(b, (0, 0.68, JOINT_Z), (0, 0.76, JOINT_Z), 0.13, v.YELLOW, lod)
    # Hopper: smoked body, teal ribs, ivory lid, inspection windows.
    v.box(b, (0, 1.72, -1.65), (1.1, 0.5, 1.1), v.SMOKE, lod, 0.07)
    for i in range(5):
        v.box(b, (0, 1.72, -0.95 - i * 0.35), (1.13, 0.52, 0.025), v.TEAL, lod, 0.008)
    v.box(b, (0, 2.24, -1.65), (1.0, 0.045, 1.0), v.IVORY, lod, 0.02)
    for s in (-1, 1):
        v.box(b, (s * 1.105, 1.78, -1.45), (0.012, 0.2, 0.42), v.GLASS, lod, 0.004)
    v.box(b, (0, 1.4, -2.77), (0.8, 0.3, 0.02), v.TEAL_DEEP, lod, 0.008)  # tail door
    # Axle, diff, fenders.
    v.rod(b, (-TRACK_X, WHEEL_R, REAR_AXLE_Z), (TRACK_X, WHEEL_R, REAR_AXLE_Z), 0.08, v.STEEL, lod)
    v.ell(b, (0, WHEEL_R, REAR_AXLE_Z), (0.25, 0.2, 0.24), v.GRAPHITE, 2.5, 2.5, lod)
    for s in (-1, 1):
        v.ell(b, (s * TRACK_X, 0.7, REAR_AXLE_Z), (0.2, 0.5, 0.74), v.TEAL, 4.0, 2.4, lod, z_range=(0.0, 1.0))
    # Open cab: floor, seat, controls.
    v.box(b, (0, 1.03, -0.42), (0.82, 0.04, 0.5), v.GRAPHITE, lod, 0.012)
    v.box(b, (0, 1.22, -0.5), (0.3, 0.08, 0.28), v.SMOKE, lod, 0.03)
    v.box(b, (0, 1.58, -0.78), (0.29, 0.34, 0.05), v.SMOKE, lod, 0.03)
    v.rod(b, (0, 1.1, -0.05), (0, 1.5, -0.18), 0.03, v.GRAPHITE, lod)
    b.add_torus(v.P(0, 1.55, -0.2), 0.16, 0.024, v.GRAPHITE, 0, (28, 16, 10)[lod], 6 if lod == 0 else 4, matrix=Matrix.Rotation(math.radians(60), 3, "X"))
    # Roll cage (safety yellow): four posts, top frame, side diagonals, door bars.
    top = 2.3
    for s in (-1, 1):
        for z in (0.02, -0.88):
            v.rod(b, (s * 0.78, 1.05, z), (s * 0.78, top, z), 0.03, v.YELLOW, lod, nu=(12, 8, 6)[lod])
        v.rod(b, (s * 0.78, 1.1, -0.88), (s * 0.78, top, 0.02), 0.022, v.YELLOW, lod, nu=(10, 8, 6)[lod])
        v.rod(b, (s * 0.78, 1.5, 0.02), (s * 0.78, 1.5, -0.88), 0.022, v.YELLOW, lod, nu=(10, 8, 6)[lod])
    v.rail(b, [(-0.78, top, 0.02), (0.78, top, 0.02), (0.78, top, -0.88), (-0.78, top, -0.88), (-0.78, top, 0.02)], 0.03, v.YELLOW, lod)
    v.rod(b, (-0.78, top - 0.35, -0.88), (0.78, top - 0.35, -0.88), 0.022, v.YELLOW, lod, nu=(10, 8, 6)[lod])
    return b


def build_lamps(lod):
    b = kit.Builder(f"{ASSET_ID}_lamps_LOD{lod}")
    for s in (-1, 1):
        v.box(b, (s * 0.85, 1.05, 2.78), (0.16, 0.1, 0.02), v.LENS, lod, 0.01)
        v.box(b, (s * 0.84, 1.15, -2.775), (0.12, 0.06, 0.012), v.AMBER, lod, 0.008)
    for x in (-0.55, -0.18, 0.18, 0.55):
        v.box(b, (x, 2.38, 0.03), (0.12, 0.05, 0.03), v.LENS, lod, 0.01)
    v.ell(b, (0.62, 2.4, -0.82), (0.08, 0.07, 0.08), v.AMBER, 2.0, 2.0, lod)
    return b


def main():
    pivots = {
        "articulation_pivot": (0.0, 1.05, JOINT_Z),
        "wheel_pivot_fl": (-TRACK_X, WHEEL_R, FRONT_AXLE_Z),
        "wheel_pivot_fr": (TRACK_X, WHEEL_R, FRONT_AXLE_Z),
        "wheel_pivot_rl": (-TRACK_X, WHEEL_R, REAR_AXLE_Z),
        "wheel_pivot_rr": (TRACK_X, WHEEL_R, REAR_AXLE_Z),
        "intake_roller_pivot": ROLLER,
        "skirt_pivot": (0.0, SKIRT_TOP, SKIRT_Z),
        "seat_0": (0.0, 1.3, -0.5),
        "hopper_anchor": (0.0, 1.75, -1.65),
        "exhaust_anchor": (0.0, 1.0, -2.78),
    }
    v.build_vehicle(
        ASSET_ID,
        {"front_body": build_front, "skirt": build_skirt, "roller": build_roller, "rear_body": build_rear, "lamps": build_lamps, "wheel": build_wheel},
        pivots,
        ao_distance=0.4,
    )


main()
