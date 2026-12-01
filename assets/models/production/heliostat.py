"""Source script: heliostat (Heliostat, M2-W7, art-direction 7.2: large tracking mirror-panel that follows the sun).

The big generator: a wide teal plinth, a stout pedestal with a yaw gearbox and U-yoke, and a 3.0 x 2.0 m faceted mirror panel
on an ivory back-frame with a linear tilt actuator. Slew <= 3 deg/s, updated at 2 Hz (animation-spec).
Game frame: the mirror FACES +Z at zero tilt (look-at convention), +Y up, +X right, origin = ground point under the pedestal.
Tracking: yaw_pivot.rotation.y = azimuth, tilt_pivot (child of yaw_pivot).rotation.x = -elevation.

Meshes (each as <piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    base    plinth, pedestal, yaw collar, cable cabinet
    yoke    gearbox and U-yoke arms (pivot yaw_pivot)
    frame   back-frame, ribs, tilt actuator and trunnions (pivot tilt_pivot, child of yaw_pivot)
    mirror  six mirror facets (pivot tilt_pivot; runtime: low-roughness, high-metalness material)
    lamps   status lights (lens)
Empties: yaw_pivot, tilt_pivot, mirror_anchor (mirror centre), focus_anchor (0.6 m in front of the mirror, glint origin),
status_anchor, power_anchor.

    blender --background --python assets/models/production/heliostat.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import production_lib as p  # noqa: E402

v = p.v
kit = p.kit

ASSET_ID = "heliostat"
YAW_Y = 1.6
TILT_Y = 2.4
W, H = 3.0, 2.0
HALF_W, HALF_H = W / 2.0, H / 2.0


def build_base(lod):
    b = kit.Builder(f"{ASSET_ID}_base_LOD{lod}")
    nu = (28, 16, 10)[lod]
    v.box(b, (0, 0.15, 0), (1.1, 0.15, 1.1), v.TEAL_DEEP, lod, 0.04)
    v.tube(b, [(0, 0.3, 0), (0, 0.5, 0), (0, YAW_Y - 0.1, 0)], [0.46, 0.34, 0.28], v.IVORY, lod, (False, False), nu=nu)
    v.rod(b, (0, YAW_Y - 0.14, 0), (0, YAW_Y - 0.08, 0), 0.34, v.STEEL, lod, nu=nu)
    v.box(b, (0.7, 0.55, 0.3), (0.2, 0.4, 0.22), v.IVORY, lod, 0.035)  # cable cabinet
    v.box(b, (0.7, 0.7, 0.525), (0.14, 0.12, 0.008), v.GRAPHITE, lod, 0.003)
    v.box(b, (0.7, 0.45, 0.525), (0.12, 0.02, 0.008), v.TEAL, lod, 0.003)
    if lod < 2:
        for k in range(6):
            a = k * math.pi / 3.0
            v.rod(b, (math.cos(a) * 0.92, 0.3, math.sin(a) * 0.92), (math.cos(a) * 0.92, 0.34, math.sin(a) * 0.92), 0.04, v.STEEL, lod, nu=8)
    return b


def build_yoke(lod):
    b = kit.Builder(f"{ASSET_ID}_yoke_LOD{lod}")
    v.box(b, (0, YAW_Y + 0.08, -0.05), (0.38, 0.22, 0.3), v.GRAPHITE, lod, 0.04)  # gearbox
    v.box(b, (0, YAW_Y + 0.32, -0.05), (0.3, 0.02, 0.24), v.TEAL, lod, 0.008)
    for s in (-1, 1):
        v.box(b, (s * 0.46, (YAW_Y + TILT_Y) / 2.0 + 0.1, -0.1), (0.07, (TILT_Y - YAW_Y) / 2.0 + 0.2, 0.1), v.IVORY, lod, 0.02)
        v.rod(b, (s * 0.5, TILT_Y, -0.1), (s * 0.58, TILT_Y, -0.1), 0.1, v.STEEL, lod, nu=(14, 10, 6)[lod])
    return b


def build_frame(lod):
    b = kit.Builder(f"{ASSET_ID}_frame_LOD{lod}")
    cy = TILT_Y + 0.0
    zf = -0.18  # back-frame plane behind the mirror
    v.box(b, (0, cy, zf), (HALF_W + 0.05, HALF_H + 0.05, 0.03), v.IVORY, lod, 0.02)  # back plate
    for s in (-1, 1):  # border rails
        v.box(b, (s * (HALF_W + 0.04), cy, zf + 0.07), (0.04, HALF_H + 0.06, 0.07), v.TEAL, lod, 0.012)
        v.box(b, (0, cy + s * (HALF_H + 0.04), zf + 0.07), (HALF_W + 0.08, 0.04, 0.07), v.TEAL, lod, 0.012)
    for k in (-1, 0, 1):  # ribs behind
        v.box(b, (k * 0.9, cy, zf - 0.07), (0.035, HALF_H, 0.07), v.STEEL, lod, 0.01)
    v.box(b, (0, cy, zf - 0.07), (HALF_W, 0.035, 0.07), v.STEEL, lod, 0.01)
    # Trunnion bar through the yoke and a linear actuator down to the pedestal.
    v.rod(b, (-0.5, TILT_Y, -0.1), (0.5, TILT_Y, -0.1), 0.06, v.STEEL, lod, nu=(12, 8, 6)[lod])
    v.rod(b, (0.0, cy - 0.15, zf - 0.14), (0.0, TILT_Y - 0.8, -0.35), 0.045, v.GRAPHITE, lod, nu=(10, 8, 6)[lod])
    v.rod(b, (0.0, TILT_Y - 0.8, -0.35), (0.0, TILT_Y - 0.55, -0.3), 0.06, v.STEEL, lod, nu=(10, 8, 6)[lod])
    return b


def build_mirror(lod):
    b = kit.Builder(f"{ASSET_ID}_mirror_LOD{lod}")
    cols, rows = (3, 2) if lod == 0 else (1, 1)
    fw, fh = (W - 0.06) / cols / 2.0, (H - 0.06) / rows / 2.0
    for i in range(cols):
        for j in range(rows):
            x = -HALF_W + 0.03 + fw * (2 * i + 1)
            y = TILT_Y - HALF_H + 0.03 + fh * (2 * j + 1)
            v.box(b, (x, y, -0.1), (fw - 0.012, fh - 0.012, 0.012), v.STEEL, lod, 0.004)
    return b


def build_lamps(lod):
    b = kit.Builder(f"{ASSET_ID}_lamps_LOD{lod}")
    v.ell(b, (0.7, 0.84, 0.54), (0.025, 0.025, 0.012), v.LENS, 2.0, 2.0, lod)
    v.ell(b, (0.0, YAW_Y + 0.36, -0.05), (0.04, 0.03, 0.04), v.AMBER, 2.0, 2.0, lod)
    return b


def main():
    pivots = {
        "yaw_pivot": (0.0, YAW_Y, 0.0),
        "tilt_pivot": (0.0, TILT_Y, -0.1),
        "mirror_anchor": (0.0, TILT_Y, -0.09),
        "focus_anchor": (0.0, TILT_Y, 0.6),
        "status_anchor": (0.0, 4.0, 0.0),
        "power_anchor": (0.7, 0.55, 0.3),
    }
    p.build(
        ASSET_ID,
        {"base": build_base, "yoke": build_yoke, "frame": build_frame, "mirror": build_mirror, "lamps": build_lamps},
        pivots,
        ao_distance=0.3,
    )


main()
