// Field Milestones and Codex catalog (M4-22). Client-derived from existing room events; the sim is untouched. Ids of
// codex entries are game-data ids (a test guards that every tool / vehicle / robot / outpost has a row).

export const MILESTONE_CATEGORIES = ["cleaning", "tools", "vehicles", "travel", "beacon", "docket", "suit"] as const;
export type MilestoneCategory = (typeof MILESTONE_CATEGORIES)[number];

/** Counters the tracker keeps. `*Seen` stats are counted from the codex `seen` map instead of stored. */
export const MILESTONE_STATS = [
  "cellsFilled",
  "plotsOpened",
  "sales",
  "chargedFinishes",
  "toolUpgrades",
  "tricks",
  "relayTrips",
  "recallTrips",
  "beaconRuns",
  "beaconMedals",
  "docketSteps",
  "dockets",
  "suitRecoveries",
  "toolsSeen",
  "vehiclesSeen",
  "robotsSeen",
  "outpostsSeen",
  "gearOwned",
] as const;
export type MilestoneStat = (typeof MILESTONE_STATS)[number];

export interface MilestoneDef {
  /** `milestone.<name>`; names live in codex-strings. */
  readonly id: string;
  readonly category: MilestoneCategory;
  readonly stat: MilestoneStat;
  readonly threshold: number;
}

const m = (name: string, category: MilestoneCategory, stat: MilestoneStat, threshold: number): MilestoneDef => ({
  id: `milestone.${name}`,
  category,
  stat,
  threshold,
});

export const MILESTONES: readonly MilestoneDef[] = [
  m("full_cell", "cleaning", "cellsFilled", 1),
  m("cell_rotation", "cleaning", "cellsFilled", 25),
  m("door_opener", "cleaning", "plotsOpened", 25),
  m("assay_regular", "cleaning", "sales", 10),
  m("well_equipped", "tools", "toolsSeen", 3),
  m("full_toolkit", "tools", "toolsSeen", 7),
  m("upgrade_approved", "tools", "toolUpgrades", 1),
  m("charged_finish", "tools", "chargedFinishes", 1),
  m("licensed_to_roll", "vehicles", "vehiclesSeen", 1),
  m("fleet_familiar", "vehicles", "vehiclesSeen", 3),
  m("style_points", "vehicles", "tricks", 5),
  m("flock_starter", "vehicles", "robotsSeen", 1),
  m("first_hop", "travel", "relayTrips", 1),
  m("homeward_bound", "travel", "recallTrips", 1),
  m("four_corners", "travel", "outpostsSeen", 4),
  m("first_lap", "beacon", "beaconRuns", 1),
  m("podium_finish", "beacon", "beaconMedals", 1),
  m("docket_started", "docket", "docketSteps", 1),
  m("step_by_step", "docket", "docketSteps", 10),
  m("docket_closed", "docket", "dockets", 1),
  m("back_online", "suit", "suitRecoveries", 1),
  m("suited_up", "suit", "gearOwned", 3),
];

export const CODEX_KINDS = ["tool", "vehicle", "robot", "place"] as const;
export type CodexKind = (typeof CODEX_KINDS)[number];

export interface CodexEntryDef {
  readonly id: string;
  readonly kind: CodexKind;
}

const e = (kind: CodexKind, ids: readonly string[]): CodexEntryDef[] => ids.map((id) => ({ id, kind }));

export const CODEX_ENTRIES: readonly CodexEntryDef[] = [
  ...e("tool", [
    "tool.desk_duster",
    "tool.crescent_squeegee",
    "tool.bristle_broom",
    "tool.lane_broom",
    "tool.static_rake",
    "tool.ion_curtain",
    "tool.assembly_gun",
  ]),
  ...e("vehicle", ["vehicle.trundle", "vehicle.skiff", "vehicle.carryall", "vehicle.bulldust", "vehicle.behemoth"]),
  ...e("robot", ["robot.sandpiper", "robot.plover", "robot.albatross"]),
  ...e("place", ["outpost.boreal", "outpost.austral", "outpost.dawnside", "outpost.duskside"]),
];
