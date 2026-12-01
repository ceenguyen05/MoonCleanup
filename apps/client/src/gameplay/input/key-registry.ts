// Fixed (non-rebindable) keyboard handlers outside the binding table, by context (game-feel-and-controls 6.1: a key
// may mean different things in different contexts but never two things inside one). This is a hand-kept registry of
// the window keydown listeners in app/ and ui/; `findKeyConflicts` checks it against DEFAULT_BINDINGS so a new
// handler that steals a bound key fails the unit test. Keep it in step when a fixed key moves.

import { DEFAULT_BINDINGS, PHOTO_MODE_KEY, type BindingTable } from "./bindings";

/**
 * `always` = any play context (not in menus); `onFoot` / `vehicle` = avatar walking / seated; overlay contexts
 * (`build`, `robotCard`, `machineCard`) stack on top of `onFoot`; `photo` replaces every play context.
 */
export type KeyContext = "always" | "onFoot" | "vehicle" | "build" | "robotCard" | "machineCard" | "photo";

export interface FixedKey {
  readonly code: string;
  readonly contexts: readonly KeyContext[];
  /** What it does; two entries with the same action on one key are one intent, not a conflict. */
  readonly action: string;
  /** Source of the listener (for the report). */
  readonly owner: string;
}

export const FIXED_KEYS: readonly FixedKey[] = [
  { code: PHOTO_MODE_KEY, contexts: ["always"], action: "photoMode", owner: "photo" },
  { code: "F3", contexts: ["always"], action: "perfHud", owner: "debug/module.ts" },
  { code: "KeyH", contexts: ["always"], action: "handbook", owner: "app/handbook-key.ts" },
  { code: "KeyR", contexts: ["always"], action: "shiftRoster", owner: "app/social-meta-wiring.ts" },
  { code: "Enter", contexts: ["always"], action: "chat", owner: "app/social-meta-wiring.ts" },
  { code: "Minus", contexts: ["always"], action: "ping", owner: "app/social-meta-wiring.ts" },
  { code: "Digit7", contexts: ["always"], action: "spotCheck", owner: "app/shine-wiring.ts" },
  { code: "Digit0", contexts: ["always"], action: "trackRequisition", owner: "app/shine-wiring.ts" },
  { code: "Digit8", contexts: ["always"], action: "programPanel", owner: "app/progression-wiring.ts" },
  { code: "Digit9", contexts: ["always"], action: "docketPanel", owner: "app/progression-wiring.ts" },
  { code: "KeyP", contexts: ["always"], action: "motorPool", owner: "app/motorpool-ui.ts" },
  { code: "KeyY", contexts: ["always"], action: "robotCard", owner: "app/robot-card.ts" },
  { code: "BracketRight", contexts: ["always"], action: "machineCard", owner: "app/machine-card.ts" },
  { code: "KeyM", contexts: ["always"], action: "surveyGlobe", owner: "ui/survey/Survey.tsx" },
  { code: "Insert", contexts: ["always"], action: "fieldLog", owner: "ui/codex/CodexLayer.tsx" },
  { code: "KeyJ", contexts: ["always"], action: "beaconRunPanel", owner: "ui/beacon-run/BeaconRun.tsx" },
  // F1, not a letter: every letter is bound or fixed (U is outpostRecall). Handled with preventDefault so the browser
  // help page never opens.
  { code: "F1", contexts: ["always"], action: "equipmentTuning", owner: "ui/equipment/EquipmentLayer.tsx" },
  { code: "Home", contexts: ["always"], action: "breakRoomPuck", owner: "ui/break-room/BreakRoom.tsx" },
  { code: "End", contexts: ["always"], action: "breakRoomNotice", owner: "ui/break-room/BreakRoom.tsx" },
  { code: "F4", contexts: ["onFoot"], action: "relayPad", owner: "app/world-travel.ts" },
  { code: "KeyU", contexts: ["onFoot"], action: "outpostRecall", owner: "app/world-travel.ts" },
  { code: "KeyT", contexts: ["onFoot"], action: "travelPanel", owner: "app/travel-ui.ts (skipped while seated)" },
  { code: "KeyN", contexts: ["onFoot"], action: "lampCycle", owner: "app/visor-control.ts (taps lampCycle)" },
  { code: "KeyK", contexts: ["onFoot"], action: "vehicleSummonStore", owner: "app/vehicle-wiring.ts" },
  { code: "KeyI", contexts: ["onFoot"], action: "vehicleCargo", owner: "app/vehicle-wiring.ts" },
  { code: "KeyZ", contexts: ["vehicle"], action: "vehicleHorn", owner: "app/vehicle-wiring.ts" },
  { code: "Equal", contexts: ["build"], action: "buildSnap", owner: "app/building-wiring.ts" },
  { code: "Tab", contexts: ["build"], action: "buildBrowse", owner: "app/building-wiring.ts" },
  { code: "Slash", contexts: ["build"], action: "buildMove", owner: "app/building-wiring.ts" },
  { code: "Delete", contexts: ["build"], action: "buildReclaim", owner: "app/building-wiring.ts" },
  { code: "PageUp", contexts: ["build"], action: "buildRotateRight", owner: "app/building-wiring.ts" },
  { code: "PageDown", contexts: ["build"], action: "buildRotateLeft", owner: "app/building-wiring.ts" },
  { code: "KeyO", contexts: ["robotCard"], action: "robotGround", owner: "app/robot-card.ts" },
  { code: "Period", contexts: ["robotCard"], action: "robotResite", owner: "app/robot-card.ts" },
  { code: "Comma", contexts: ["robotCard"], action: "robotUplink", owner: "app/robot-card.ts" },
  { code: "Semicolon", contexts: ["robotCard"], action: "robotUpgrade", owner: "app/robot-card.ts" },
  { code: "BracketLeft", contexts: ["machineCard"], action: "machinePower", owner: "app/machine-card.ts" },
  { code: "Quote", contexts: ["machineCard"], action: "machineFeed", owner: "app/machine-card.ts" },
  { code: "Backslash", contexts: ["machineCard"], action: "machineAssay", owner: "app/machine-card.ts" },
];

/** Binding-table actions that only mean something while seated (the rest of the table is the on-foot context). */
const VEHICLE_ONLY_ACTIONS: ReadonlySet<string> = new Set(["seatSwitch"]);

const OVERLAYS: readonly KeyContext[] = ["build", "robotCard", "machineCard"];

function overlaps(a: KeyContext, b: KeyContext): boolean {
  if (a === b) return true;
  if (a === "photo" || b === "photo") return false;
  if (a === "always" || b === "always") return true;
  // Overlays stack on top of on-foot play.
  return (OVERLAYS.includes(a) && b === "onFoot") || (OVERLAYS.includes(b) && a === "onFoot");
}

export interface KeyConflict {
  readonly code: string;
  /** Sorted `action@owner` pair. */
  readonly a: string;
  readonly b: string;
}

/** Keyboard entries of a binding table as fixed-key rows (mouse, wheel and pad devices are skipped). */
export function bindingKeyRows(table: BindingTable): FixedKey[] {
  const rows: FixedKey[] = [];
  for (const [device, action] of Object.entries(table)) {
    if (/^(Mouse\d|Pad\d{1,2}|WheelUp|WheelDown)$/.test(device)) continue;
    rows.push({
      code: device,
      contexts: [VEHICLE_ONLY_ACTIONS.has(action) ? "vehicle" : "onFoot"],
      action,
      owner: "bindings",
    });
  }
  return rows;
}

/** Every pair of rows that put two different actions on one key in overlapping contexts, sorted for stable output. */
export function findKeyConflicts(
  table: BindingTable = DEFAULT_BINDINGS,
  fixed: readonly FixedKey[] = FIXED_KEYS,
): KeyConflict[] {
  const rows = [...bindingKeyRows(table), ...fixed];
  const out: KeyConflict[] = [];
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const r = rows[i]!;
      const s = rows[j]!;
      if (r.code !== s.code || r.action === s.action) continue;
      if (!r.contexts.some((c) => s.contexts.some((d) => overlaps(c, d)))) continue;
      const x = `${r.action}@${r.owner}`;
      const y = `${s.action}@${s.owner}`;
      out.push(x < y ? { code: r.code, a: x, b: y } : { code: r.code, a: y, b: x });
    }
  }
  out.sort((p, q) => (p.code + p.a + p.b < q.code + q.a + q.b ? -1 : 1));
  return out;
}
