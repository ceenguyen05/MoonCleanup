// Robot intents, events and read-out codes of M2-W4/W5 that the shared contracts do not name yet (sim-local, like
// vehicles/intents.ts). Shared events that already exist (`robot.deployed`, `robot.state_changed`,
// `robot.roost_resited`, `robot.upgraded`, `robot.bale_dropped`) are also emitted on the main sim bus with their shared
// payloads; `MoonRoomSim.onRobotEvent` carries every robot event below with plain-number payloads.
//
// Intents (routed through `MoonRoomSim.applyIntent` by kind, results as the v1 purchase reply):
//   - `robot_command` (shared intents-v2 shape + local commands): `resite` (plotId, or `here`, or absent = nearest
//     Grimy patch), `recall` / `ground` (switch off: the robot goes home and stays Grounded), `release` / `unground`
//     (switch back on), `upgrade_unit` (Sandpiper -> Plover in place, charged), `toggle_uplink` (Roost Uplink / Nest
//     output stand-in on or off).
// Purchases (`purchase` intent): `robot.sandpiper` / `piece.roost` (a Roost at your feet), `robot.plover` (upgrade the
// nearest Sandpiper Roost), `robot.albatross` (bundles a Nest at your feet when the Nests are full), `piece.nest`.

import type { CommandRejectReason, RobotCommand, RobotCommandIntent, RequestId } from "@moon-cleanup/shared";
import { COMMAND_REJECT_REASONS, ROBOT_COMMANDS } from "@moon-cleanup/shared";

// The command list, the intent shape and the reject codes are the shared contract (sim/intents-v2); the sim-local
// names stay as aliases so existing imports keep working.
export const ROBOT_COMMANDS_LOCAL = ROBOT_COMMANDS;
export type RobotCommandLocal = RobotCommand;
export type RobotCommandIntentLocal = RobotCommandIntent;
export const ROBOT_INTENT_KINDS: readonly string[] = ["robot_command"];

/** Shared generic command codes: `role_blocked` (a Temp without the shared-spend permission), `invalid_target` (no
 * target in range / no Grimy patch / unknown plot), `unknown_structure`, `insufficient_funds`, `busy`, `max_level`. */
export const ROBOT_REJECT_REASONS = COMMAND_REJECT_REASONS;
export type RobotRejectReason = CommandRejectReason;

export type RobotIntentResult =
  | { readonly requestId: RequestId; readonly ok: true; readonly walletAfter: number }
  | { readonly requestId: RequestId; readonly ok: false; readonly code: RobotRejectReason };

// ---- UI states and state-light classes --------------------------------------------------------------------------

/** UI state codes = index into robots.json `states[]` / shared ROBOT_UI_STATES (4-bit wire code). */
export const RS_FORAGING = 0;
export const RS_FLYING = 1;
export const RS_INBOUND = 2;
export const RS_MOLTING = 3;
export const RS_PATCH_PICKED_CLEAN = 4;
export const RS_ROOST_BRIMMING = 5;
export const RS_CROP_FULL = 6;
export const RS_GROUNDED = 7;
export const RS_RESTING = 8;
export const ROBOT_UI_STATE_IDS: readonly string[] = [
  "foraging",
  "flying",
  "inbound",
  "molting",
  "patch_picked_clean",
  "roost_brimming",
  "crop_full",
  "grounded",
  "resting",
];
/** States that need the player (amber two-note / notice with an action). */
export function robotStateAlerts(state: number): boolean {
  return state === RS_PATCH_PICKED_CLEAN || state === RS_ROOST_BRIMMING || state === RS_CROP_FULL;
}

/** Coarse state-light class for kits that light by class (idle / working / charging / full / blocked). */
export const LIGHT_IDLE = 0;
export const LIGHT_WORKING = 1;
export const LIGHT_CHARGING = 2;
export const LIGHT_FULL = 3;
export const LIGHT_BLOCKED = 4;
export const ROBOT_LIGHT_CLASS_IDS: readonly string[] = ["idle", "working", "charging", "full", "blocked"];
const LIGHT_OF_STATE = [
  LIGHT_WORKING, // foraging
  LIGHT_WORKING, // flying
  LIGHT_WORKING, // inbound
  LIGHT_CHARGING, // molting (on the Roost's charging pads / Nest bowl)
  LIGHT_IDLE, // patch_picked_clean
  LIGHT_FULL, // roost_brimming
  LIGHT_FULL, // crop_full
  LIGHT_BLOCKED, // grounded
  LIGHT_IDLE, // resting
];
export function robotLightClass(state: number): number {
  return LIGHT_OF_STATE[state] ?? LIGHT_IDLE;
}

// ---- Events -----------------------------------------------------------------------------------------------------

export interface RobotDeployedLocal {
  readonly tick: number;
  readonly robotId: number;
  readonly kindId: string;
  /** Roost structure id, or -1 (Albatross). */
  readonly homeId: number;
  readonly actorSlot: number | null;
}
export interface RobotStateChangedLocal {
  readonly tick: number;
  readonly robotId: number;
  readonly kindId: string;
  readonly state: number;
  readonly previous: number;
  readonly alert: boolean;
}
export interface RoostResitedLocal {
  readonly tick: number;
  readonly structureId: number;
  readonly fromPlotId: number;
  readonly toPlotId: number;
  /** True when the downtime started (false: the Roost landed on its new plot). */
  readonly started: boolean;
}
export interface RobotUpgradedLocal {
  readonly tick: number;
  readonly structureId: number;
  readonly robotId: number;
  readonly fromKindId: string;
  readonly toKindId: string;
}
export interface NestPlacedLocal {
  readonly tick: number;
  readonly structureId: number;
  readonly plotId: number;
  /** A Bale Chute connects it to an adjacent Receiving Gate. */
  readonly chute: boolean;
  readonly actorSlot: number | null;
}
export interface BaleDroppedLocal {
  readonly tick: number;
  readonly robotId: number;
  readonly nestId: number;
  /** Bales in the Nest after the drop (a Bale Chute sells it at once: 0). */
  readonly bales: number;
  readonly grams: number;
}
export interface RobotMoltedLocal {
  readonly tick: number;
  readonly robotId: number;
  readonly structureId: number;
  readonly grams: number;
  readonly storeGrams: number;
}
export interface RobotDeliveredLocal {
  readonly tick: number;
  /** Roost or Nest structure that sold. */
  readonly structureId: number;
  readonly grams: number;
  /** True for the Roost Uplink / Nest output stand-in, false for a Bale Chute into a Gate. */
  readonly uplink: boolean;
}
export interface RobotPlotStartedLocal {
  readonly tick: number;
  readonly robotId: number;
  readonly plotId: number;
  readonly lanes: number;
}

export interface RobotEventMap {
  "robot.deployed": RobotDeployedLocal;
  "robot.state_changed": RobotStateChangedLocal;
  "robot.roost_resited": RoostResitedLocal;
  "robot.upgraded": RobotUpgradedLocal;
  "robot.nest_placed": NestPlacedLocal;
  "robot.bale_dropped": BaleDroppedLocal;
  "robot.molted": RobotMoltedLocal;
  "robot.delivered": RobotDeliveredLocal;
  "robot.plot_started": RobotPlotStartedLocal;
}
export type RobotEventName = keyof RobotEventMap;
export type RobotSimEvent = {
  [K in RobotEventName]: { readonly name: K; readonly payload: RobotEventMap[K] };
}[RobotEventName];
