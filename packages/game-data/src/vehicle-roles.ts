// Vehicle roles (M2-W3): how each vehicle is ridden, where its seats are, what its cleaning head is, its intake
// downforce and lateral-acceleration cap, cargo reach and the trick detection rules. Sources: game-feel-and-controls
// section 5.2 (lateral cap, intake downforce, air control), 5.4 (trick detection), 5.7 (seats, exit spot),
// progression-and-economy section 8 (puck slots reach 3 m), art-direction section 5.2 (seat layout, multi-roller head).
//
// Sim-facing table next to `VEHICLE_FEEL`; it is NOT part of the shared vehicle-feel schema (strict, v1) so no contract
// changes. Validated here at module load (`vehicleRoleIssues`) and deep-frozen. Economy numbers (price, width, payload,
// puck slots, flatbed, trick payouts and caps) stay in `data/vehicles.json` and `data/economy.json`.
// Pure: no DOM, no Node, no three.

/** How the driver rides: walk-behind handle (Trundle), an open seat, or an enclosed cab up a ladder (Behemoth). */
export type VehicleRide = "walk_behind" | "seat" | "cab";
/** Cleaning head: brush drum, intake body with a suction skirt, multi-roller head, or none (transport). */
export type VehicleHead = "drum" | "skirt" | "roller" | "none";

export interface VehicleRoleDef {
  readonly ride: VehicleRide;
  /**
   * Seat markers in the body frame, `[forwardM, rightM]` from the chassis centre; index 0 is the driver. Empty for the
   * walk-behind Trundle (the driver stands at the handle, `VEHICLE_FEEL.handleBackM`).
   */
  readonly seatsM: readonly (readonly [number, number])[];
  readonly head: VehicleHead;
  /** Parallel stroke lanes of the head (the Behemoth's rollers); 1 for drums and skirts, 0 without a head. */
  readonly lanes: number;
  /** Intake downforce while the intake is down, m/s^2 ("skirt suction": keeps a cleaning vehicle planted). */
  readonly intakeDownforceMps2: number;
  /** Lateral acceleration cap, m/s^2 (yaw rate = min(turn cap, cap / |v|)); 0 = none (walk-behind). */
  readonly latAccelCapMps2: number;
  /** Handbrake multiplier on the lateral cap (drifts and turnarounds). */
  readonly handbrakeLatCapMult: number;
  /** Air-control factor (section 5.4); 0 = none. */
  readonly airControl: number;
  /** Load / unload reach for pucks and stacks from the vehicle's nearest edge, metres. */
  readonly cargoReachM: number;
  /** Exit spot: metres to the left of the seat (section 5.7). */
  readonly exitLeftM: number;
  /** Ride-on vehicles score tricks; the walk-behind Trundle never does. */
  readonly scoresTricks: boolean;
}

/** Server-side trick detection thresholds (game-feel section 5.4). Payouts and caps: economy.json. */
export interface VehicleTrickRulesDef {
  /** Hang Time: airborne at least this long, seconds, and apex at least `hangTimeApexM` above the ground. */
  readonly hangTimeS: number;
  readonly hangTimeApexM: number;
  /** Moonshot!: airborne at least this long, or apex at least `moonshotApexM` (replaces Hang Time). */
  readonly moonshotS: number;
  readonly moonshotApexM: number;
  /** Below this airborne time nothing counts as air (probe chatter), seconds. */
  readonly minAirS: number;
}

export interface VehicleRolesTable {
  readonly vehicles: Readonly<Record<string, VehicleRoleDef>>;
  readonly tricks: VehicleTrickRulesDef;
}

const RAW_VEHICLE_ROLES: VehicleRolesTable = {
  vehicles: {
    "vehicle.trundle": {
      ride: "walk_behind",
      seatsM: [],
      head: "drum",
      lanes: 1,
      intakeDownforceMps2: 0,
      latAccelCapMps2: 0,
      handbrakeLatCapMult: 1.6,
      airControl: 0,
      cargoReachM: 3,
      exitLeftM: 0,
      scoresTricks: false,
    },
    "vehicle.skiff": {
      ride: "seat",
      seatsM: [[-0.2, 0]],
      head: "drum",
      lanes: 1,
      intakeDownforceMps2: 1.5,
      latAccelCapMps2: 6.0,
      handbrakeLatCapMult: 1.6,
      airControl: 1.0,
      cargoReachM: 3,
      exitLeftM: 1.2,
      scoresTricks: true,
    },
    "vehicle.carryall": {
      ride: "seat",
      // Driver front-left, then the bench rows (8 seats: driver + 7 passengers).
      seatsM: [
        [1.2, -0.55],
        [1.2, 0.55],
        [0.2, -0.95],
        [0.2, 0.95],
        [-0.7, -0.95],
        [-0.7, 0.95],
        [-1.6, -0.95],
        [-1.6, 0.95],
      ],
      head: "none",
      lanes: 0,
      intakeDownforceMps2: 0,
      latAccelCapMps2: 4.0,
      handbrakeLatCapMult: 1.6,
      airControl: 0.5,
      cargoReachM: 3,
      exitLeftM: 1.2,
      scoresTricks: true,
    },
    "vehicle.bulldust": {
      ride: "seat",
      seatsM: [[0.3, 0]],
      head: "skirt",
      lanes: 1,
      intakeDownforceMps2: 1.2,
      latAccelCapMps2: 4.5,
      handbrakeLatCapMult: 1.6,
      airControl: 0.8,
      cargoReachM: 3,
      exitLeftM: 1.6,
      scoresTricks: true,
    },
    "vehicle.behemoth": {
      ride: "cab",
      seatsM: [[1.6, 0]],
      head: "roller",
      lanes: 4,
      intakeDownforceMps2: 0.8,
      latAccelCapMps2: 3.0,
      handbrakeLatCapMult: 1.6,
      airControl: 0.5,
      cargoReachM: 3,
      exitLeftM: 2.6,
      scoresTricks: true,
    },
  },
  tricks: {
    hangTimeS: 2.0,
    hangTimeApexM: 0.5,
    moonshotS: 4.0,
    moonshotApexM: 8,
    minAirS: 0.2,
  },
};

/** Problems of a roles table (empty = valid). */
export function vehicleRoleIssues(t: VehicleRolesTable): string[] {
  const out: string[] = [];
  for (const [id, r] of Object.entries(t.vehicles)) {
    if (!id.startsWith("vehicle.")) out.push(`${id}: must be a vehicle.<id>`);
    if (r.ride === "walk_behind" && r.seatsM.length !== 0) out.push(`${id}.seatsM: walk-behind has no seats`);
    if (r.ride !== "walk_behind" && r.seatsM.length === 0) out.push(`${id}.seatsM: needs a driver seat`);
    if (r.seatsM.length > 8) out.push(`${id}.seatsM: at most 8 seats`);
    if (!(Number.isInteger(r.lanes) && r.lanes >= 0 && r.lanes <= 8)) out.push(`${id}.lanes: integer 0..8`);
    if ((r.head === "none") !== (r.lanes === 0)) out.push(`${id}.lanes: 0 exactly when head is none`);
    for (const k of ["intakeDownforceMps2", "latAccelCapMps2", "airControl", "cargoReachM", "exitLeftM"] as const) {
      if (!(Number.isFinite(r[k]) && r[k] >= 0)) out.push(`${id}.${k}: non-negative number`);
    }
    if (!(r.handbrakeLatCapMult >= 1)) out.push(`${id}.handbrakeLatCapMult: at least 1`);
  }
  const k = t.tricks;
  if (!(k.hangTimeS > 0 && k.moonshotS > k.hangTimeS && k.moonshotApexM > k.hangTimeApexM && k.minAirS >= 0)) {
    out.push("tricks: thresholds out of order");
  }
  return out;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function parseRoles(t: VehicleRolesTable): VehicleRolesTable {
  const issues = vehicleRoleIssues(t);
  if (issues.length > 0) throw new Error(`vehicle-roles failed validation:\n${issues.join("\n")}`);
  return deepFreeze(t);
}

/** Vehicle roles by `vehicle.<id>` plus the trick rules; validated and frozen. */
export const VEHICLE_ROLES: VehicleRolesTable = parseRoles(RAW_VEHICLE_ROLES);
