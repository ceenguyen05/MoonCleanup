// Beacon Run UI state: a UI-local typed external store (read with `useSyncExternalStore` selectors, written only through its
// setters, change-only). Fed by `app/beacon-run-wiring.ts` from the `beacon_run.*` events of the local slot. Holds the picker
// selection, the active run (with the splits reached), the last result, the bests learned from events (per course key) and
// the next-gate bearing. The run timer is NOT in the store: the HUD writes it to the DOM from the local clock anchor.

import type { BeaconRunCancelReason, BeaconRunCourseMode, BeaconRunMedal } from "@moon-cleanup/shared";
import { createContext, useContext, useSyncExternalStore } from "react";
import {
  DEFAULT_SIM_HZ,
  courseKeyOf,
  relativeBearingDeg,
  splitDelta,
  ticksToMs,
  type SplitDelta,
} from "./beacon-run-model";
import { BEACON_RUN_STRINGS as S, beaconRejectLine, formatBr } from "./beacon-run-strings";
import { formatRunMs } from "./beacon-run-model";

export interface BeaconRunSplit {
  /** Index into the course gates of the gate reached. */
  readonly gate: number;
  readonly beacon: number;
  readonly ms: number;
  readonly delta: SplitDelta | null;
}

export interface ActiveRun {
  readonly courseKey: string;
  readonly mode: BeaconRunCourseMode;
  readonly gates: readonly number[];
  /** Index into `gates` of the next gate to reach (1 .. gates.length - 1). */
  readonly nextGate: number;
  /** Local clock (ms) of the start, re-anchored at each checkpoint from the sim's split. */
  readonly startedAtMs: number;
  readonly parTimeS: number;
  readonly bestTicks: number;
  readonly roomBestTicks: number;
  readonly splits: readonly BeaconRunSplit[];
}

export interface RunResult {
  readonly seq: number;
  readonly courseKey: string;
  readonly mode: BeaconRunCourseMode;
  readonly gates: readonly number[];
  readonly timeMs: number;
  readonly timeTicks: number;
  readonly medal: BeaconRunMedal;
  readonly points: number;
  readonly trickPoints: number;
  readonly personalBest: boolean;
  readonly roomRecord: boolean;
  /** The best this run beat (ticks, 0 = none). */
  readonly prevBestTicks: number;
  readonly roomBestTicks: number;
  readonly splitMs: readonly number[];
}

export interface CourseBest {
  readonly bestTicks: number;
  readonly roomBestTicks: number;
}

export interface BeaconRunNotice {
  readonly tone: "ok" | "info" | "warn";
  readonly reward: boolean;
  readonly seq: number;
  readonly text: string;
}

export interface NextGateArrow {
  /** Absolute compass bearing of the next gate (0 = north, clockwise), whole degrees. */
  readonly bearingDeg: number;
  /** Clockwise rotation from straight ahead, quantized to 3 degrees (the feed re-sends the heading at 15 Hz). */
  readonly relDeg: number;
}

export interface BeaconRunState {
  readonly localSlot: number;
  readonly simHz: number;
  readonly panelOpen: boolean;
  readonly mode: BeaconRunCourseMode;
  readonly from: number;
  readonly to: number;
  readonly active: ActiveRun | null;
  readonly result: RunResult | null;
  readonly bests: Readonly<Record<string, CourseBest>>;
  readonly notice: BeaconRunNotice | null;
  readonly arrow: NextGateArrow | null;
}

export interface RunStartedInput {
  readonly mode: BeaconRunCourseMode;
  readonly courseKey: string | null;
  readonly gates: readonly number[];
  readonly parTimeS: number;
  readonly bestTicks: number;
  readonly roomBestTicks: number;
}

export interface RunCheckpointInput {
  readonly gate: number;
  readonly beacon: number;
  readonly gatesTotal: number;
  readonly splitMs: number;
  readonly deltaTicks: number | null;
}

export interface RunFinishedInput {
  readonly mode: BeaconRunCourseMode | null;
  readonly courseKey: string | null;
  readonly fromBeacon: number;
  readonly toBeacon: number;
  readonly timeMs: number;
  readonly timeTicks: number | null;
  readonly medal: BeaconRunMedal;
  readonly points: number;
  readonly trickPoints: number;
  readonly personalBest: boolean;
  readonly roomRecord: boolean;
  readonly splitTicks: readonly number[] | null;
}

export interface BeaconRunStore {
  readonly getState: () => BeaconRunState;
  readonly subscribe: (listener: () => void) => () => void;
  readonly setLocalSlot: (slot: number) => void;
  readonly setSimHz: (hz: number) => void;
  readonly setPanelOpen: (open: boolean) => void;
  readonly togglePanel: () => void;
  readonly setMode: (mode: BeaconRunCourseMode) => void;
  readonly setFrom: (index: number) => void;
  readonly setTo: (index: number) => void;
  readonly runStarted: (input: RunStartedInput) => void;
  readonly runCheckpoint: (input: RunCheckpointInput) => void;
  readonly runFinished: (input: RunFinishedInput) => void;
  readonly runCancelled: (reason: BeaconRunCancelReason) => void;
  readonly dismissResult: () => void;
  readonly notify: (text: string) => void;
  readonly notifyReject: (code: string) => void;
  /** Next-gate bearing (feed, <= 15 Hz); `null` clears. Change-only on the quantized values. */
  readonly setArrow: (bearingDeg: number | null, headingDeg: number) => void;
  /** True while a card (panel or result) wants the pad. */
  readonly overlayOpen: () => boolean;
  readonly clear: () => void;
}

const ARROW_STEP_DEG = 3;

export function createBeaconRunStore(): BeaconRunStore {
  const fresh = (): BeaconRunState => ({
    localSlot: 0,
    simHz: DEFAULT_SIM_HZ,
    panelOpen: false,
    mode: "leg",
    from: 0,
    to: 1,
    active: null,
    result: null,
    bests: {},
    notice: null,
    arrow: null,
  });
  let state = fresh();
  let seq = 0;
  const listeners = new Set<() => void>();
  const emit = (): void => {
    for (const l of [...listeners]) l();
  };
  const set = (next: Partial<BeaconRunState>): void => {
    for (const key of Object.keys(next) as (keyof BeaconRunState)[]) {
      if (state[key] !== next[key]) {
        state = { ...state, ...next };
        emit();
        return;
      }
    }
  };
  const withBest = (key: string, patch: Partial<CourseBest>): Readonly<Record<string, CourseBest>> => {
    const prev = state.bests[key] ?? { bestTicks: 0, roomBestTicks: 0 };
    return { ...state.bests, [key]: { ...prev, ...patch } };
  };
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setLocalSlot: (slot) => set({ localSlot: slot }),
    setSimHz: (hz) => set({ simHz: hz > 0 ? hz : DEFAULT_SIM_HZ }),
    setPanelOpen: (open) => set({ panelOpen: open }),
    togglePanel: () => set({ panelOpen: !state.panelOpen }),
    setMode: (mode) => set({ mode }),
    setFrom: (index) => set({ from: index }),
    setTo: (index) => set({ to: index }),
    runStarted: (input) => {
      const key = input.courseKey ?? courseKeyOf(input.mode, input.gates);
      const bests =
        input.bestTicks > 0 || input.roomBestTicks > 0
          ? withBest(key, {
              ...(input.bestTicks > 0 ? { bestTicks: input.bestTicks } : {}),
              ...(input.roomBestTicks > 0 ? { roomBestTicks: input.roomBestTicks } : {}),
            })
          : state.bests;
      const best = bests[key];
      state = {
        ...state,
        bests,
        panelOpen: false,
        result: null,
        arrow: null,
        notice: {
          seq: ++seq,
          tone: "ok",
          reward: false,
          text: formatBr(S.started, { time: formatRunMs(input.parTimeS * 1000) }),
        },
        active: {
          courseKey: key,
          mode: input.mode,
          gates: input.gates,
          nextGate: 1,
          startedAtMs: Date.now(),
          parTimeS: input.parTimeS,
          bestTicks: best?.bestTicks ?? input.bestTicks,
          roomBestTicks: best?.roomBestTicks ?? input.roomBestTicks,
          splits: [],
        },
      };
      emit();
    },
    runCheckpoint: (input) => {
      const run = state.active;
      if (run === null || input.gate < 1) return;
      const split: BeaconRunSplit = {
        gate: input.gate,
        beacon: input.beacon,
        ms: input.splitMs,
        delta: splitDelta(input.deltaTicks, state.simHz),
      };
      state = {
        ...state,
        active: {
          ...run,
          nextGate: Math.min(run.gates.length - 1, input.gate + 1),
          // Re-anchor the local timer on the sim's split so clock drift never accumulates.
          startedAtMs: Date.now() - input.splitMs,
          splits: [...run.splits.filter((s) => s.gate !== input.gate), split],
        },
      };
      emit();
    },
    runFinished: (input) => {
      const run = state.active;
      const key = input.courseKey ?? run?.courseKey ?? "";
      const mode = input.mode ?? run?.mode ?? "leg";
      const gates = run?.gates ?? [input.fromBeacon, input.toBeacon];
      const prev = state.bests[key] ?? { bestTicks: run?.bestTicks ?? 0, roomBestTicks: run?.roomBestTicks ?? 0 };
      const ticks = input.timeTicks ?? Math.round((input.timeMs * state.simHz) / 1000);
      const bests =
        key === ""
          ? state.bests
          : withBest(key, {
              ...(input.personalBest || prev.bestTicks === 0 ? { bestTicks: ticks } : {}),
              ...(input.roomRecord ? { roomBestTicks: ticks } : {}),
            });
      const timeMs = input.timeMs > 0 ? input.timeMs : ticksToMs(ticks, state.simHz);
      state = {
        ...state,
        bests,
        active: null,
        arrow: null,
        result: {
          seq: ++seq,
          courseKey: key,
          mode,
          gates,
          timeMs,
          timeTicks: ticks,
          medal: input.medal,
          points: input.points,
          trickPoints: input.trickPoints,
          personalBest: input.personalBest,
          roomRecord: input.roomRecord,
          prevBestTicks: prev.bestTicks,
          roomBestTicks: input.roomRecord ? ticks : prev.roomBestTicks,
          splitMs:
            input.splitTicks !== null
              ? input.splitTicks.map((t) => ticksToMs(t, state.simHz))
              : (run?.splits.map((s) => s.ms) ?? []),
        },
      };
      emit();
    },
    runCancelled: (reason) => {
      state = {
        ...state,
        active: null,
        arrow: null,
        notice: { seq: ++seq, tone: "info", reward: false, text: S.cancelled[reason] },
      };
      emit();
    },
    dismissResult: () => set({ result: null }),
    notify: (text) => set({ notice: { seq: ++seq, tone: "info", reward: false, text } }),
    notifyReject: (code) => set({ notice: { seq: ++seq, tone: "warn", reward: false, text: beaconRejectLine(code) } }),
    setArrow: (bearingDeg, headingDeg) => {
      if (bearingDeg === null) {
        set({ arrow: null });
        return;
      }
      const bearing = Math.round(((bearingDeg % 360) + 360) % 360);
      const rel = Math.round(relativeBearingDeg(bearing, headingDeg) / ARROW_STEP_DEG) * ARROW_STEP_DEG;
      const cur = state.arrow;
      if (cur !== null && cur.bearingDeg === bearing && cur.relDeg === rel) return;
      state = { ...state, arrow: { bearingDeg: bearing, relDeg: rel } };
      emit();
    },
    overlayOpen: () => state.panelOpen,
    clear: () => {
      state = fresh();
      emit();
    },
  };
}

/** The app-wide store (the wiring and the layer share it; tests make their own with `createBeaconRunStore`). */
export const beaconRunStore: BeaconRunStore = createBeaconRunStore();

export const BeaconRunContext = createContext<BeaconRunStore>(beaconRunStore);

export function useBeaconRunStore(): BeaconRunStore {
  return useContext(BeaconRunContext);
}

export function useBeaconRun<T>(selector: (state: BeaconRunState) => T): T {
  const store = useBeaconRunStore();
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}
