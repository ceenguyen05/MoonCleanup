"""Source script: behemoth (Behemoth tracked mega-cleaner, M2-W3-T02, art-direction vehicle table).

Brightside's landmark machine: about 9 x 4.5 x 4.5 m. Two cleated tracks (static belt ends plus scrolling straight cleat runs),
an enclosed cab up a ladder, a multi-roller head on a lift hinge, a giant windowed hopper whose dust level is a scalable box, and
a light array on the cab roof. Slow, majestic. Game frame: +Z forward, +Y up, +X right, origin = ground point at the hull centre.

Meshes (<piece>_LOD0..2, vertices in the asset frame, vertex-colour material):
    chassis       belly, deck, guard rails, ladder, fenders, engine vents, bumpers
    tracks        inner side frames, belt end drums, track covers, bogie bars (static)
    cab           floor, pillars, roof, panels, seat and console (glass is a separate mesh)
    cab_glass     smoked panes for the cab (runtime: transparent)
    hopper        frame, walls with window openings, ribs, lid
    hopper_glass  window panes of the hopper (runtime: transparent so the dust shows)
    dust_fill     box of dark regolith at full height, pivot at the hopper floor (runtime: scale Y 0..1 = fill)
    head          lift arms, shroud and roller bearings, hinged at head_pivot
    lamps         cab-roof light array, hull lamps, hopper beacons, tail lamps
    roller        ONE bristle roller across the head, modelled at roller_pivot_0; instanced at roller_pivot_*
    roadwheel     ONE bogie wheel, modelled at roadwheel_pivot_l0; instanced at every roadwheel_pivot_*
    sprocket      ONE drive/idler wheel, modelled at sprocket_pivot_fl; instanced at every sprocket_pivot_*
    tread         ONE straight cleat run (pitch TREAD_PITCH, cleats on -Y), modelled at tread_pivot_lower_l; instanced at
                  tread_pivot_lower_l/r (as is) and tread_pivot_upper_l/r (rotate pi about X). Scroll along Z by
                  (distance mod pitch): the lower runs move -Z relative to the hull, the upper runs +Z, as the hull rolls +Z.
Empties: head_pivot (lift hinge, rotate about X), dust_fill_pivot, seat_0 (in the cab), ladder_base, vault_anchor, exhaust_anchor.

    blender --background --python assets/models/vehicles/behemoth.py -- --out <raw.glb> --report <json> --texdir <dir>
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import vehicle_lib as v  # noqa: E402

kit = v.kit

ASSET_ID = "behemoth"
TRACK_X = 1.7
TRACK_HALF = 0.55
SPROCKET_Z = {"f": 2.5, "r": -3.1}
BELT_Y = 0.905
BELT_R = 0.88
ROAD_R = 0.36
ROAD_X = 2.12
ROAD_Z = [-2.2 + i * 0.78 for i in range(6)]
TREAD_PITCH = 0.45
TREAD_LEN = 5.6
TREAD_Z = -0.3
ROLLER_Z = (3.35, 3.9, 4.45)
ROLLER_Y = 0.38
ROLLER_R = 0.28
ROLLER_SPAN = 3.5
DECK_Y = 2.2
HOPPER_FLOOR = 2.5
HOPPER_Z = -1.55


def build_roadwheel(lod):
    b = kit.Builder(f"{ASSET_ID}_roadwheel_LOD{lod}")
    cx, cy, cz = -ROAD_X, ROAD_R + 0.1, ROAD_Z[0]
    v.rod(b, (cx - 0.06, cy, cz), (cx + 0.06, cy, cz), ROAD_R, v.GRAPHITE, lod, nu=(20, 12, 8)[lod])
    v.rod(b, (cx - 0.065, cy, cz), (cx + 0.065, cy, cz), ROAD_R * 0.55, v.STEEL, lod, nu=(16, 10, 6)[lod])
    for s in (-1, 1):
        v.rod(b, (cx + s * 0.064, cy, cz), (cx + s * 0.1, cy, cz), 0.1, v.YELLOW, lod)
    return b


def build_sprocket(lod):
    b = kit.Builder(f"{ASSET_ID}_sprocket_LOD{lod}")
    cx, cy, cz = -ROAD_X, BELT_Y, SPROCKET_Z["f"]
    v.rod(b, (cx - 0.07, cy, cz), (cx + 0.07, cy, cz), 0.72, v.TEAL_DEEP, lod, nu=(28, 16, 10)[lod])
    v.rod(b, (cx - 0.075, cy, cz), (cx + 0.075, cy, cz), 0.45, v.STEEL, lod, nu=(20, 12, 8)[lod])
    count = (12, 8, 6)[lod]
    v.ring_of_boxes(b, (cx, cy, cz), 0.72, count, (0.07, 0.07, 0.11), v.GRAPHITE, lod, 0.02)
    for s in (-1, 1):
        v.rod(b, (cx + s * 0.074, cy, cz), (cx + s * 0.12, cy, cz), 0.17, v.YELLOW, lod)
    if lod == 0:
        v.ring_of_boxes(b, (cx - 0.08, cy, cz), 0.33, 8, (0.012, 0.02, 0.02), v.GRAPHITE, lod, 0.004)
    return b


def build_tread(lod):
    b = kit.Builder(f"{ASSET_ID}_tread_LOD{lod}")
    cx, cy, cz = -TRACK_X, 0.0, TREAD_Z
    v.box(b, (cx, cy + 0.045, cz), (TRACK_HALF, 0.045, TREAD_LEN / 2), v.RUBBER, lod, 0.012)
    count = int(TREAD_LEN / TREAD_PITCH)
    step = TREAD_LEN / count
    for i in range(count):
        z = cz - TREAD_LEN / 2 + step * (i + 0.5)
        v.box(b, (cx, cy + 0.04, z), (TRACK_HALF, 0.045, step * 0.3), v.GRAPHITE if i % 2 == 0 else v.SMOKE, lod, 0.012)
    return b


def build_roller(lod):
    b = kit.Builder(f"{ASSET_ID}_roller_LOD{lod}")
    bands = (9, 5, 3)[lod]
    w = ROLLER_SPAN / bands
    cz = ROLLER_Z[0]
    for k in range(bands):
        x0 = -ROLLER_SPAN / 2 + k * w + 0.004
        v.tube(b, [(x0, ROLLER_Y, cz), (x0 + w - 0.008, ROLLER_Y, cz)], [ROLLER_R, ROLLER_R], v.BRISTLE if k % 2 == 0 else v.BRISTLE_DARK, lod, nu=(24, 14, 8)[lod])
    v.rod(b, (-ROLLER_SPAN / 2 - 0.2, ROLLER_Y, cz), (ROLLER_SPAN / 2 + 0.2, ROLLER_Y, cz), 0.07, v.STEEL, lod)
    for s in (-1, 1):
        v.rod(b, (s * (ROLLER_SPAN / 2 - 0.01), ROLLER_Y, cz), (s * (ROLLER_SPAN / 2 + 0.1), ROLLER_Y, cz), 0.14, v.YELLOW, lod)
    return b


def build_tracks(lod):
    b = kit.Builder(f"{ASSET_ID}_tracks_LOD{lod}")
    for s in (-1, 1):
        x = s * TRACK_X
        for tag, z in SPROCKET_Z.items():  # belt end drums (the curved ends), rubber with a darker rim band
            v.rod(b, (x - TRACK_HALF + 0.02, BELT_Y, z), (x + TRACK_HALF - 0.02, BELT_Y, z), BELT_R, v.RUBBER, lod, nu=(32, 18, 12)[lod])
            v.rod(b, (x - 0.12, BELT_Y, z), (x + 0.12, BELT_Y, z), BELT_R + 0.025, v.GRAPHITE, lod, nu=(32, 18, 12)[lod])
        v.box(b, (s * 1.16, BELT_Y, -0.3), (0.05, 0.75, 3.55), v.TEAL_DEEP, lod, 0.03)  # inner side frame
        v.box(b, (x, 1.92, -0.35), (TRACK_HALF, 0.06, 3.0), v.TEAL, lod, 0.02)  # track cover over the upper run
        v.box(b, (s * 2.2, 2.0, -0.35), (0.05, 0.12, 3.0), v.IVORY, lod, 0.02)  # cover outer lip
        for z in ROAD_Z:  # bogie bars joining the road wheels to the frame
            v.rod(b, (s * 1.16, ROAD_R + 0.1, z), (s * ROAD_X, ROAD_R + 0.1, z), 0.05, v.STEEL, lod, nu=(10, 8, 6)[lod])
        for tag, z in SPROCKET_Z.items():
            v.rod(b, (s * 1.16, BELT_Y, z), (s * (ROAD_X + 0.02), BELT_Y, z), 0.12, v.STEEL, lod, nu=(12, 8, 6)[lod])
    return b


def build_chassis(lod):
    b = kit.Builder(f"{ASSET_ID}_chassis_LOD{lod}")
    v.box(b, (0, 1.1, -0.5), (1.15, 0.62, 3.4), v.TEAL_DEEP, lod, 0.06)  # belly between the tracks
    v.box(b, (0, DECK_Y - 0.08, -0.45), (2.2, 0.16, 3.3), v.IVORY, lod, 0.05)  # main deck over the tracks
    v.box(b, (0, DECK_Y + 0.02, -0.45), (2.18, 0.015, 3.28), v.GRAPHITE, lod, 0.006)  # non-slip plate
    v.box(b, (0, 1.12, 3.1), (1.2, 0.42, 0.18), v.TEAL, lod, 0.05)  # front bumper / head mount
    v.box(b, (0, 1.2, -3.8), (1.5, 0.5, 0.15), v.TEAL, lod, 0.05)  # rear bumper
    v.ell(b, (0, 0.9, -3.9), (0.55, 0.25, 0.1), v.GRAPHITE, 4.0, 3.0, lod)  # tow hitch plate
    for s in (-1, 1):  # head lift hinge ears and cylinders
        v.box(b, (s * 1.0, 1.35, 3.1), (0.1, 0.18, 0.2), v.STEEL, lod, 0.02)
        v.rod(b, (s * 0.8, 1.7, 2.8), (s * 0.95, 1.4, 3.1), 0.07, v.STEEL, lod, nu=(12, 8, 6)[lod])
    # Engine vents and service lockers on the deck behind the cab.
    for s in (-1, 1):
        v.box(b, (s * 2.1, 2.55, 0.6), (0.04, 0.3, 0.9), v.TEAL, lod, 0.02)
        if lod < 2:
            for i in range(5):
                v.box(b, (s * 2.145, 2.55, 0.15 + i * 0.2), (0.006, 0.22, 0.04), v.GRAPHITE, lod, 0.003)
    # Yellow guard rails round the deck edge (open at the ladder).
    rail_y = DECK_Y + 0.55
    for s in (-1, 1):
        v.rail(b, [(s * 2.15, DECK_Y, 3.0), (s * 2.15, rail_y, 3.0), (s * 2.15, rail_y, -3.65), (s * 2.15, DECK_Y, -3.65)], 0.025, v.YELLOW, lod)
        if lod < 2:
            v.rod(b, (s * 2.15, DECK_Y + 0.28, 3.0), (s * 2.15, DECK_Y + 0.28, -3.65), 0.015, v.YELLOW, lod, nu=(8, 6, 6)[lod])
    v.rod(b, (-2.15, rail_y, -3.65), (2.15, rail_y, -3.65), 0.025, v.YELLOW, lod)
    # Ladder on the front face (left of centre): two rails, rungs, top handholds.
    lx = -0.55
    for dx in (-0.22, 0.22):
        v.rod(b, (lx + dx, 0.25, 3.2), (lx + dx, DECK_Y + 0.6, 3.2), 0.035, v.YELLOW, lod, nu=(10, 8, 6)[lod])
    rungs = 8 if lod < 2 else 4
    for i in range(rungs):
        y = 0.45 + i * (DECK_Y - 0.35) / (rungs - 1)
        v.rod(b, (lx - 0.22, y, 3.2), (lx + 0.22, y, 3.2), 0.02, v.STEEL, lod, nu=(8, 6, 6)[lod])
    v.box(b, (lx, DECK_Y + 0.02, 2.85), (0.38, 0.015, 0.2), v.YELLOW, lod, 0.004)  # landing strip
    return b


def build_cab(lod):
    b = kit.Builder(f"{ASSET_ID}_cab_LOD{lod}")
    cz = 1.55
    v.box(b, (0, DECK_Y + 0.12, cz), (1.15, 0.06, 1.05), v.GRAPHITE, lod, 0.02)  # cab floor
    v.box(b, (0, DECK_Y + 0.6, cz), (1.18, 0.45, 1.08), v.IVORY, lod, 0.08)  # lower panel
    v.box(b, (0, DECK_Y + 0.62, cz + 1.085), (0.72, 0.18, 0.012), v.TEAL, lod, 0.004)  # front plate
    for sx in (-1, 1):
        for sz in (-1, 1):
            v.rod(b, (sx * 1.1, DECK_Y + 1.0, cz + sz * 1.0), (sx * 1.1, DECK_Y + 1.62, cz + sz * 1.0), 0.05, v.TEAL_DEEP, lod, nu=(12, 8, 6)[lod])
    v.box(b, (0, DECK_Y + 1.68, cz), (1.25, 0.06, 1.15), v.IVORY, lod, 0.04)  # roof
    v.box(b, (0, DECK_Y + 1.76, cz), (1.2, 0.025, 1.1), v.TEAL, lod, 0.01)
    # Seat, console and wheel inside.
    v.box(b, (0.0, DECK_Y + 0.52, cz - 0.2), (0.32, 0.1, 0.3), v.SMOKE, lod, 0.03)
    v.box(b, (0.0, DECK_Y + 0.95, cz - 0.52), (0.31, 0.38, 0.06), v.SMOKE, lod, 0.03)
    v.box(b, (0.0, DECK_Y + 0.82, cz + 0.62), (0.85, 0.12, 0.2), v.TEAL_DEEP, lod, 0.03)
    v.rod(b, (-0.5, DECK_Y + 0.95, cz + 0.55), (0.5, DECK_Y + 0.95, cz + 0.55), 0.018, v.STEEL, lod, nu=(8, 6, 6)[lod])
    # Door hinge and handle on the left side facing the landing.
    if lod < 2:
        v.box(b, (-1.185, DECK_Y + 0.75, cz + 0.55), (0.012, 0.03, 0.08), v.STEEL, lod, 0.004)
    return b


def build_cab_glass(lod):
    b = kit.Builder(f"{ASSET_ID}_cab_glass_LOD{lod}")
    cz = 1.55
    y = DECK_Y + 1.18
    v.box(b, (0, y, cz + 1.04), (1.02, 0.38, 0.014), v.GLASS, lod, 0.004)
    v.box(b, (0, y, cz - 1.04), (1.02, 0.38, 0.014), v.GLASS, lod, 0.004)
    for s in (-1, 1):
        v.box(b, (s * 1.13, y, cz), (0.014, 0.38, 0.92), v.GLASS, lod, 0.004)
    return b


def build_hopper(lod):
    b = kit.Builder(f"{ASSET_ID}_hopper_LOD{lod}")
    z0, hz = HOPPER_Z, 1.7  # centre and half length
    top = 4.25
    v.box(b, (0, HOPPER_FLOOR - 0.1, z0), (1.95, 0.1, hz + 0.1), v.TEAL_DEEP, lod, 0.04)
    v.box(b, (0, 3.3, z0 - hz), (1.95, 0.9, 0.08), v.IVORY, lod, 0.04)  # back wall
    v.box(b, (0, 3.3, z0 + hz), (1.95, 0.9, 0.08), v.IVORY, lod, 0.04)  # front wall (toward the cab)
    v.box(b, (0, top, z0), (2.0, 0.06, hz + 0.05), v.IVORY, lod, 0.04)  # lid
    v.box(b, (0, top + 0.07, z0), (1.5, 0.025, hz - 0.3), v.TEAL, lod, 0.01)
    for s in (-1, 1):
        x = s * 1.92
        v.box(b, (x, HOPPER_FLOOR + 0.25, z0), (0.07, 0.25, hz), v.TEAL, lod, 0.02)  # lower wall band
        v.box(b, (x, top - 0.2, z0), (0.07, 0.18, hz), v.TEAL, lod, 0.02)  # upper band
        for k in range(4):  # pillars between the three window bays
            z = z0 - hz + 0.1 + k * (2 * hz - 0.2) / 3
            v.box(b, (x, 3.4, z), (0.09, 0.9, 0.1), v.TEAL_DEEP, lod, 0.02)
        if lod == 0:
            for k in range(3):  # window sills
                z = z0 - hz + 0.1 + (k + 0.5) * (2 * hz - 0.2) / 3
                v.box(b, (x + s * 0.04, HOPPER_FLOOR + 0.52, z), (0.04, 0.02, 0.5), v.STEEL, lod, 0.006)
    # Top vents and the loading chute stub on the lid.
    for i in range(3):
        v.box(b, (0, top + 0.16, z0 - 1.0 + i * 1.0), (0.5, 0.08, 0.2), v.TEAL_DEEP, lod, 0.02)
    return b


def build_hopper_glass(lod):
    b = kit.Builder(f"{ASSET_ID}_hopper_glass_LOD{lod}")
    z0, hz = HOPPER_Z, 1.7
    for s in (-1, 1):
        for k in range(3):
            z = z0 - hz + 0.1 + (k + 0.5) * (2 * hz - 0.2) / 3
            v.box(b, (s * 1.93, 3.4, z), (0.012, 0.74, 0.5), v.GLASS, lod, 0.004)
    return b


def build_dust_fill(lod):
    b = kit.Builder(f"{ASSET_ID}_dust_fill_LOD{lod}")
    v.box(b, (0, HOPPER_FLOOR + 0.9, HOPPER_Z), (1.82, 0.9, 1.6), v.DUST, lod, 0.05)
    return b


def build_head(lod):
    b = kit.Builder(f"{ASSET_ID}_head_LOD{lod}")
    for s in (-1, 1):  # lift arms from the hull front to the roller bearings
        v.box(b, (s * 1.95, 0.9, 3.7), (0.09, 0.14, 0.75), v.TEAL_DEEP, lod, 0.02)
        for z in ROLLER_Z:
            v.box(b, (s * 1.93, ROLLER_Y + 0.06, z), (0.1, 0.22, 0.18), v.TEAL, lod, 0.02)
    v.box(b, (0, 0.92, 3.1), (1.95, 0.2, 0.12), v.TEAL_DEEP, lod, 0.03)  # cross beam at the hinge
    v.box(b, (0, 0.82, 4.0), (1.95, 0.05, 0.9), v.TEAL, lod, 0.02, rot_x=0.0)  # shroud above the rollers
    v.box(b, (0, 0.8, 4.97), (1.95, 0.16, 0.03), v.GRAPHITE, lod, 0.01)  # front skirt
    # Dust duct from the shroud back into the hull.
    v.box(b, (0, 0.95, 3.5), (0.5, 0.12, 0.5), v.SMOKE, lod, 0.03, rot_x=0.4)
    return b


def build_lamps(lod):
    b = kit.Builder(f"{ASSET_ID}_lamps_LOD{lod}")
    roof = DECK_Y + 1.85
    v.box(b, (0, roof + 0.12, 2.5), (1.15, 0.1, 0.05), v.GRAPHITE, lod, 0.02)  # roof light array bar
    for i in range(8):
        x = -1.0 + i * (2.0 / 7)
        v.box(b, (x, roof + 0.12, 2.56), (0.11, 0.07, 0.02), v.LENS, lod, 0.01)
    for s in (-1, 1):
        v.box(b, (s * 0.9, 1.15, 3.3), (0.24, 0.1, 0.02), v.LENS, lod, 0.01)  # hull lamps
        v.box(b, (s * 1.7, DECK_Y + 0.4, -3.66), (0.2, 0.08, 0.015), v.AMBER, lod, 0.008)  # deck-rear lamps
        v.ell(b, (s * 1.5, 4.36, HOPPER_Z - 1.6), (0.09, 0.08, 0.09), v.AMBER, 2.0, 2.0, lod)  # hopper beacons
        v.box(b, (s * 0.8, 1.2, -3.97), (0.2, 0.08, 0.012), v.AMBER, lod, 0.006)  # tail lamps
    return b


def main():
    pivots = {
        "head_pivot": (0.0, 1.45, 3.1),
        "dust_fill_pivot": (0.0, HOPPER_FLOOR, HOPPER_Z),
        "seat_0": (0.0, DECK_Y + 0.65, 1.35),
        "ladder_base": (-0.55, 0.0, 3.3),
        "vault_anchor": (0.0, 3.4, HOPPER_Z),
        "exhaust_anchor": (0.0, 2.8, -3.85),
        "tread_pivot_lower_l": (-TRACK_X, 0.0, TREAD_Z),
        "tread_pivot_lower_r": (TRACK_X, 0.0, TREAD_Z),
        "tread_pivot_upper_l": (-TRACK_X, 2 * BELT_Y, TREAD_Z),
        "tread_pivot_upper_r": (TRACK_X, 2 * BELT_Y, TREAD_Z),
    }
    for i, z in enumerate(ROLLER_Z):
        pivots[f"roller_pivot_{i}"] = (0.0, ROLLER_Y, z)
    for tag, z in SPROCKET_Z.items():
        pivots[f"sprocket_pivot_{tag}l"] = (-ROAD_X, BELT_Y, z)
        pivots[f"sprocket_pivot_{tag}r"] = (ROAD_X, BELT_Y, z)
    for i, z in enumerate(ROAD_Z):
        pivots[f"roadwheel_pivot_l{i}"] = (-ROAD_X, ROAD_R + 0.1, z)
        pivots[f"roadwheel_pivot_r{i}"] = (ROAD_X, ROAD_R + 0.1, z)
    v.build_vehicle(
        ASSET_ID,
        {
            "chassis": build_chassis,
            "tracks": build_tracks,
            "cab": build_cab,
            "cab_glass": build_cab_glass,
            "hopper": build_hopper,
            "hopper_glass": build_hopper_glass,
            "dust_fill": build_dust_fill,
            "head": build_head,
            "lamps": build_lamps,
            "roller": build_roller,
            "roadwheel": build_roadwheel,
            "sprocket": build_sprocket,
            "tread": build_tread,
        },
        pivots,
        ao_distance=0.6,
        extra_report={"treadPitch": TREAD_PITCH},
    )


main()
