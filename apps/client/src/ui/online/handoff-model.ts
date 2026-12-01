// Pure model + tiny external store of "Open to friends" / "Return to solo" (Settings > Shift sharing). No DOM, no React:
// the controller drives the app-provided `SoloHandoffPort`, keeps pending / failed / success state (so it survives the
// menu closing while the upload runs) and the component reads it with useSyncExternalStore. Nothing runs until the player
// presses a button; the port is the only road to net/solo-handoff.

import type { NetConnectionState, UiShiftRole, UiShiftType } from "@moon-cleanup/shared";
import type { HandoffOutcome, SoloHandoffPort } from "./online-model";

export type HandoffAction = "open" | "return";
export type HandoffPhase = "idle" | "opening" | "returning";

export const HANDOFF_FAILURE_KEYS = [
  "busy",
  "no_host",
  "suspend",
  "upload",
  "auth",
  "patch",
  "open",
  "no_room",
  "refused",
  "save_failed",
  "download",
  "unavailable",
  "unknown",
] as const;
export type HandoffFailureKey = (typeof HANDOFF_FAILURE_KEYS)[number];

/** Maps a handoff `why` to a known copy key (unknown reasons read as a generic failure). */
export function handoffFailureKey(why: string): HandoffFailureKey {
  return (HANDOFF_FAILURE_KEYS as readonly string[]).includes(why) ? (why as HandoffFailureKey) : "unknown";
}

export interface HandoffState {
  readonly phase: HandoffPhase;
  /** Last failed action (cleared when a new attempt starts). */
  readonly failure: { readonly action: HandoffAction; readonly key: HandoffFailureKey } | null;
  /** Last success (cleared when a new attempt starts). */
  readonly notice: "opened" | "returned" | null;
  /** This client opened the shift to friends and has not returned yet (the Holder; survives a missing store role). */
  readonly sharing: boolean;
  /** Invite code from the PATCH answer, when the server sent one. */
  readonly inviteCode: string | null;
}

export const HANDOFF_IDLE: HandoffState = {
  phase: "idle",
  failure: null,
  notice: null,
  sharing: false,
  inviteCode: null,
};

export interface HandoffController {
  getState(): HandoffState;
  subscribe(listener: () => void): () => void;
  openToFriends(): Promise<void>;
  returnToSolo(): Promise<void>;
  /**
   * Feeds the connection state: a connection that ended (`closed` / `failed` room phase, or the UI's `lost`) clears
   * the sharing flag and the invite code, so a dead room never reads as an open shift.
   */
  noteConnection(conn: NetConnectionState | "closed" | "failed"): void;
}

/** True when the connection state means the room link is gone for good. */
export function connectionEnded(conn: NetConnectionState | "closed" | "failed"): boolean {
  return conn === "closed" || conn === "failed" || conn === "lost";
}

export function createHandoffController(port: SoloHandoffPort): HandoffController {
  let state: HandoffState = HANDOFF_IDLE;
  const listeners = new Set<() => void>();
  const set = (next: HandoffState): void => {
    state = next;
    for (const listener of [...listeners]) listener();
  };

  async function run(
    action: HandoffAction,
    call: () => Promise<HandoffOutcome>,
    onOk: (outcome: Extract<HandoffOutcome, { ok: true }>) => HandoffState,
  ): Promise<void> {
    if (state.phase !== "idle") return;
    set({ ...state, phase: action === "open" ? "opening" : "returning", failure: null, notice: null });
    let outcome: HandoffOutcome;
    try {
      outcome = await call();
    } catch {
      outcome = { ok: false, why: "unknown" };
    }
    if (outcome.ok) set(onOk(outcome));
    else set({ ...state, phase: "idle", failure: { action, key: handoffFailureKey(outcome.why) } });
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    noteConnection(conn) {
      if (!connectionEnded(conn)) return;
      if (!state.sharing && state.inviteCode === null) return;
      set({ ...state, sharing: false, inviteCode: null });
    },
    openToFriends: () =>
      run(
        "open",
        () => port.openToFriends(),
        (outcome) => ({
          phase: "idle",
          failure: null,
          notice: "opened",
          sharing: true,
          inviteCode: outcome.inviteCode ?? null,
        }),
      ),
    returnToSolo: () =>
      run(
        "return",
        () => port.returnToSolo(),
        () => ({ phase: "idle", failure: null, notice: "returned", sharing: false, inviteCode: null }),
      ),
  };
}

export type HandoffMode = "hidden" | "open" | "return";

/**
 * Which control the section shows. Holder only: a member of somebody else's room (connected, not the one that opened it)
 * sees nothing. A plain solo shift (no online room) offers "Open to friends"; the Holder of an open shift offers
 * "Return to solo". While an action is pending the section keeps the mode it started in.
 */
export function handoffMode(
  shift: { readonly shiftType: UiShiftType; readonly myRole: UiShiftRole },
  conn: NetConnectionState,
  state: Pick<HandoffState, "phase" | "sharing">,
): HandoffMode {
  if (state.phase === "opening") return "open";
  if (state.phase === "returning") return "return";
  if (state.sharing && conn !== "asleep") return "return";
  if (shift.myRole !== "holder") return "hidden";
  if (shift.shiftType === "private" && conn !== "asleep") return "return";
  if (conn === "asleep") return "open";
  return "hidden";
}
