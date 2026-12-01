// Meta UI state (M2-W11): a UI-local typed external store (the shared `UiState` has no ending / Showcase / Locker slice
// yet), read with `useSyncExternalStore` selectors and written only through its setters. Holds the ending timeline state
// (phase + local start clock, skip lock, letter stats, Fulfilment rewards), the Showcase flags and Beacon Run state, the
// Locker profile and the latest notice. Setters are cheap and change-only; the clock is injectable for tests.

import type {
  BeaconRunCancelReason,
  EndingPhaseId,
  EndingStats,
  EndingViewPhase,
  LockerUnlockVia,
  MetaEndingRejectReason,
  RenewalCancelReason,
} from "@moon-cleanup/shared";
import { createContext, useContext, useSyncExternalStore } from "react";
import { formatString, STRINGS } from "../strings";
import {
  EMPTY_LOCKER_PROFILE,
  IDLE_ENDING,
  IDLE_SHOWCASE,
  cancelText,
  endingTable,
  lockerEquippedNotice,
  lockerUnlockedNotice,
  phaseDef,
  rejectLine,
  startedText,
  type BeaconRunActive,
  type BeaconRunResult,
  type EndingRewards,
  type EndingState,
  type LockerProfile,
  type RenewalState,
  type ShowcaseState,
} from "./meta-model";

export type MetaNoticeTone = "ok" | "info" | "warn";

export interface MetaNotice {
  readonly seq: number;
  readonly tone: MetaNoticeTone;
  readonly text: string;
  readonly reward: boolean;
}

export interface MetaState {
  readonly localSlot: number | null;
  readonly ending: EndingState;
  readonly showcase: ShowcaseState;
  readonly run: BeaconRunActive | null;
  readonly result: BeaconRunResult | null;
  readonly locker: LockerProfile;
  readonly lockerOpen: boolean;
  readonly notice: MetaNotice | null;
  /** Batched "+N Tenure XP" toast (own slot, so it never replaces a Locker or Beacon Run notice). */
  readonly xpNotice: MetaNotice | null;
  /** Contract Renewal countdown (null when none). */
  readonly renewal: RenewalState | null;
}

export interface ShowcaseInput {
  readonly open: boolean;
  readonly bests: Readonly<Record<string, number>>;
  readonly points: number;
  readonly beaconsSet: readonly boolean[];
}

export interface MetaStore {
  readonly getState: () => MetaState;
  readonly subscribe: (listener: () => void) => () => void;
  readonly setLocalSlot: (slot: number | null) => void;
  // Ending
  readonly startEnding: (durationS: number, skippable: boolean, stats: EndingStats) => void;
  readonly setEndingPhase: (phase: EndingPhaseId) => void;
  /** Resync from the sim readout (`EndingRuntime`) for a late joiner or a reconnect. */
  readonly syncEnding: (phase: EndingViewPhase, elapsedS: number, skippable: boolean) => void;
  readonly finishEnding: (skippedByAll: boolean) => void;
  readonly setRewards: (rewards: EndingRewards) => void;
  readonly markContinuing: () => void;
  /** Gamepad B: `armed` (press again), `skip` (second press in time) or `locked` (first viewing). */
  readonly padSkip: () => "armed" | "skip" | "locked" | "idle";
  // Showcase and Beacon Run
  readonly setShowcase: (input: ShowcaseInput) => void;
  readonly openShowcase: () => void;
  readonly setShowcasePanelOpen: (open: boolean) => void;
  readonly toggleShowcasePanel: () => void;
  readonly setBeaconsSet: (set: readonly boolean[]) => void;
  readonly runStarted: (run: Omit<BeaconRunActive, "startedAtMs">) => void;
  readonly runFinished: (result: Omit<BeaconRunResult, "seq">) => void;
  readonly runCancelled: (reason: BeaconRunCancelReason) => void;
  readonly dismissResult: () => void;
  // Locker
  readonly setLockerProfile: (profile: LockerProfile) => void;
  readonly setLockerOpen: (open: boolean) => void;
  readonly toggleLocker: () => void;
  readonly lockerUnlocked: (itemId: string, via: LockerUnlockVia) => void;
  readonly lockerEquipped: (itemId: string | null) => void;
  // Renewal
  readonly renewalStarted: (countdownS: number) => void;
  readonly renewalCancelled: (reason: RenewalCancelReason) => void;
  readonly renewalReady: () => void;
  /** Resync from the sim readout (`endingReadout().renewalRemainingS`): 0 = none. Does not notify. */
  readonly syncRenewal: (remainingS: number) => void;
  // Notices
  readonly notify: (tone: MetaNoticeTone, text: string, reward?: boolean) => void;
  /** A meta intent came back refused (`MetaEndingResult.code`). */
  readonly notifyReject: (code: MetaEndingRejectReason) => void;
  /** Local `tenure.xp_awarded`: amounts within `XP_BATCH_MS` merge into one toast. */
  readonly tenureXp: (amount: number) => void;
  readonly clear: () => void;
}

const PAD_ARM_MS = 1500;
const XP_BATCH_MS = 1500;

export function createMetaStore(now: () => number = () => Date.now()): MetaStore {
  const fresh = (): MetaState => ({
    localSlot: null,
    ending: IDLE_ENDING,
    showcase: IDLE_SHOWCASE,
    run: null,
    result: null,
    locker: EMPTY_LOCKER_PROFILE,
    lockerOpen: false,
    notice: null,
    xpNotice: null,
    renewal: null,
  });
  let state: MetaState = fresh();
  let seq = 0;
  let xpPending = 0;
  let xpTimer: ReturnType<typeof setTimeout> | null = null;
  let resultSeq = 0;
  const listeners = new Set<() => void>();
  const publish = (next: MetaState): void => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  const notify = (tone: MetaNoticeTone, text: string, reward = false): void => {
    seq += 1;
    publish({ ...state, notice: { seq, tone, text, reward } });
  };
  const withEnding = (patch: Partial<EndingState>): void =>
    publish({ ...state, ending: { ...state.ending, ...patch } });
  const withShowcase = (patch: Partial<ShowcaseState>): void =>
    publish({ ...state, showcase: { ...state.showcase, ...patch } });
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setLocalSlot: (slot) => {
      if (state.localSlot !== slot) publish({ ...state, localSlot: slot });
    },
    startEnding: (durationS, skippable, stats) =>
      publish({
        ...state,
        lockerOpen: false,
        showcase: { ...state.showcase, panelOpen: false },
        run: null,
        ending: { ...IDLE_ENDING, phase: "pullback", phaseStartedAtMs: now(), durationS, skippable, stats },
      }),
    setEndingPhase: (phase) => withEnding({ phase, phaseStartedAtMs: now() }),
    syncEnding: (phase, elapsedS, skippable) => {
      if (phase === "none") {
        if (state.ending.phase !== "none") publish({ ...state, ending: IDLE_ENDING });
        return;
      }
      const startS = phase === "card" ? 0 : phaseDef(endingTable(), phase).startS;
      const sameStart = Math.abs(state.ending.phaseStartedAtMs - (now() - Math.max(0, elapsedS - startS) * 1000)) < 400;
      if (state.ending.phase === phase && sameStart && state.ending.skippable === skippable) return;
      withEnding({
        phase,
        skippable,
        phaseStartedAtMs: now() - Math.max(0, elapsedS - startS) * 1000,
        durationS: state.ending.durationS > 0 ? state.ending.durationS : endingTable().sequence.totalS,
      });
    },
    finishEnding: (skippedByAll) => withEnding({ phase: "card", phaseStartedAtMs: now(), skippedByAll }),
    setRewards: (rewards) => withEnding({ rewards }),
    markContinuing: () => withEnding({ continuing: true }),
    padSkip: () => {
      const { ending } = state;
      if (ending.phase === "none" || ending.phase === "card") return "idle";
      if (!ending.skippable) {
        notify("info", STRINGS.ending.skipLocked);
        return "locked";
      }
      const t = now();
      if (t < ending.skipArmedUntilMs) {
        withEnding({ skipArmedUntilMs: 0 });
        return "skip";
      }
      withEnding({ skipArmedUntilMs: t + PAD_ARM_MS });
      notify("info", STRINGS.ending.skipArmed);
      return "armed";
    },
    setShowcase: (input) => {
      const s = state.showcase;
      const same =
        s.open === input.open &&
        s.points === input.points &&
        s.beaconsSet.join("") === input.beaconsSet.map((b) => (b ? "1" : "0")).join("") &&
        JSON.stringify(s.bests) === JSON.stringify(input.bests);
      if (same) return;
      withShowcase({ open: input.open, bests: input.bests, points: input.points, beaconsSet: input.beaconsSet });
    },
    openShowcase: () =>
      publish({
        ...state,
        ending: IDLE_ENDING,
        showcase: { ...state.showcase, open: true },
      }),
    setShowcasePanelOpen: (open) => {
      if (state.showcase.panelOpen === open) return;
      publish({
        ...state,
        lockerOpen: open ? false : state.lockerOpen,
        showcase: { ...state.showcase, panelOpen: open },
      });
    },
    toggleShowcasePanel: () => {
      const open = !state.showcase.panelOpen;
      publish({
        ...state,
        lockerOpen: open ? false : state.lockerOpen,
        showcase: { ...state.showcase, panelOpen: open },
      });
    },
    setBeaconsSet: (set) => {
      if (state.showcase.beaconsSet.join("") === set.map((b) => (b ? "1" : "0")).join("")) return;
      withShowcase({ beaconsSet: set });
    },
    runStarted: (run) => {
      publish({ ...state, run: { ...run, startedAtMs: now() }, result: null });
      notify("info", startedText(run.parTimeS));
    },
    runFinished: (result) => {
      resultSeq += 1;
      publish({ ...state, run: null, result: { ...result, seq: resultSeq } });
    },
    runCancelled: (reason) => {
      publish({ ...state, run: null });
      notify("warn", cancelText(reason));
    },
    dismissResult: () => {
      if (state.result !== null) publish({ ...state, result: null });
    },
    setLockerProfile: (profile) => {
      const l = state.locker;
      if (
        l.equipped === profile.equipped &&
        l.tenureLevel === profile.tenureLevel &&
        l.commendations === profile.commendations &&
        l.owned.join("|") === profile.owned.join("|")
      )
        return;
      publish({ ...state, locker: profile });
    },
    setLockerOpen: (open) => {
      if (state.lockerOpen === open) return;
      publish({
        ...state,
        lockerOpen: open,
        showcase: open ? { ...state.showcase, panelOpen: false } : state.showcase,
      });
    },
    toggleLocker: () => {
      const open = !state.lockerOpen;
      publish({
        ...state,
        lockerOpen: open,
        showcase: open ? { ...state.showcase, panelOpen: false } : state.showcase,
      });
    },
    lockerUnlocked: (itemId) => {
      const owned = state.locker.owned.includes(itemId) ? state.locker.owned : [...state.locker.owned, itemId];
      publish({ ...state, locker: { ...state.locker, owned } });
      notify("ok", lockerUnlockedNotice(itemId), true);
    },
    lockerEquipped: (itemId) => {
      publish({ ...state, locker: { ...state.locker, equipped: itemId } });
      notify("info", lockerEquippedNotice(itemId));
    },
    renewalStarted: (countdownS) => {
      publish({ ...state, renewal: { endsAtMs: now() + Math.max(0, countdownS) * 1000, ready: false } });
      notify("info", formatString(STRINGS.ending.renewalStarted, { s: Math.ceil(countdownS) }));
    },
    renewalCancelled: (reason) => {
      publish({ ...state, renewal: null });
      notify("warn", STRINGS.ending.renewalCancelled[reason] ?? STRINGS.ending.renewalCancelled.requested);
    },
    renewalReady: () => {
      publish({ ...state, renewal: { endsAtMs: now(), ready: true } });
      notify("ok", STRINGS.ending.renewalReady, true);
    },
    syncRenewal: (remainingS) => {
      const r = state.renewal;
      if (!(remainingS > 0)) {
        if (r !== null && !r.ready) publish({ ...state, renewal: null });
        return;
      }
      if (r !== null && (r.ready || Math.abs(r.endsAtMs - (now() + remainingS * 1000)) < 1500)) return;
      publish({ ...state, renewal: { endsAtMs: now() + remainingS * 1000, ready: false } });
    },
    notify,
    notifyReject: (code) => notify("warn", rejectLine(code)),
    tenureXp: (amount) => {
      if (!(amount > 0)) return;
      xpPending += amount;
      if (xpTimer !== null) return;
      xpTimer = setTimeout(() => {
        xpTimer = null;
        const xp = Math.round(xpPending);
        xpPending = 0;
        if (xp <= 0) return;
        seq += 1;
        publish({
          ...state,
          xpNotice: { seq, tone: "ok", text: formatString(STRINGS.locker.tenureXpToast, { xp }), reward: false },
        });
      }, XP_BATCH_MS);
    },
    clear: () => {
      if (xpTimer !== null) clearTimeout(xpTimer);
      xpTimer = null;
      xpPending = 0;
      state = fresh();
      for (const listener of [...listeners]) listener();
    },
  };
}

export const MetaContext = createContext<MetaStore>(createMetaStore());

export function useMeta<T>(selector: (state: MetaState) => T): T {
  const store = useContext(MetaContext);
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}

export function useMetaStore(): MetaStore {
  return useContext(MetaContext);
}

/** True while the ending timeline or its card is up (the app suppresses the pause menu and gameplay prompts then). */
export function endingActive(state: MetaState): boolean {
  return state.ending.phase !== "none";
}
