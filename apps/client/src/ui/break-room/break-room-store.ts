// Break Room UI state: a UI-local typed external store (read with `useSyncExternalStore` selectors, written only through its
// setters, change-only). Fed by `app/break-room-wiring.ts` from the `puck_toss.*` / `notice.*` events and `meta.refused`.
// The charge meter value is NOT in the store: the HUD derives it from `chargeStartedAtMs` and writes the DOM from one rAF loop.

import type {
  NoticePhraseId,
  NoticeRemoveReason,
  NoticeRow,
  PuckTossCancelReason,
  PuckTossMedal,
} from "@moon-cleanup/shared";
import { createContext, useContext, useSyncExternalStore } from "react";
import { DEFAULT_SIM_HZ, AIM_STEP, chargeAt, clampAim } from "./break-room-model";
import { BREAK_ROOM_STRINGS as S, breakRejectLine, formatBreak } from "./break-room-strings";

export interface PuckLanding {
  readonly seq: number;
  readonly tossIndex: number;
  readonly ring: number;
  readonly points: number;
  readonly missM: number;
}

export interface PuckRound {
  readonly tossesPerRound: number;
  readonly lanesM: readonly number[];
  /** Index of the next toss (0-based). */
  readonly tossIndex: number;
  readonly score: number;
  readonly bulls: number;
  readonly inFlight: boolean;
  /** Local clock (ms) the current toss left the hand, and its flight time. */
  readonly flightStartedAtMs: number;
  readonly flightMs: number;
}

export interface PuckResult {
  readonly seq: number;
  readonly score: number;
  readonly bulls: number;
  readonly medal: PuckTossMedal;
  readonly boardRank: number;
  readonly roomRecord: boolean;
  readonly personalBest: boolean;
}

export interface BreakRoomNotice {
  readonly tone: "ok" | "info" | "warn";
  readonly reward: boolean;
  readonly seq: number;
  readonly text: string;
}

export interface BreakRoomState {
  readonly localSlot: number;
  readonly simHz: number;
  /** Within the Break Room radius of an outpost pad centre (true when no position feed exists: the sim still decides). */
  readonly nearPad: boolean;
  readonly puckOpen: boolean;
  readonly noticeOpen: boolean;
  readonly round: PuckRound | null;
  readonly result: PuckResult | null;
  readonly landing: PuckLanding | null;
  /** Local clock (ms) the charge key / button went down; null = not charging. */
  readonly chargeStartedAtMs: number | null;
  /** -1000..1000, whole units. */
  readonly aim: number;
  /** Best round learned from `puck_toss.finished` (0 = none). */
  readonly bestScore: number;
  /** Notices learned from `notice.posted` (merged with the read-out by the UI), and ids taken down since. */
  readonly postedNotices: readonly NoticeRow[];
  readonly removedIds: readonly number[];
  readonly notice: BreakRoomNotice | null;
}

export interface RoundStartedInput {
  readonly tossesPerRound: number;
  readonly lanesM: readonly number[];
}
export interface ThrownInput {
  readonly flightMs: number;
}
export interface LandedInput {
  readonly tossIndex: number;
  readonly ring: number;
  readonly points: number;
  readonly missM: number;
  readonly roundScore: number;
}
export interface FinishedInput {
  readonly score: number;
  readonly bulls: number;
  readonly medal: PuckTossMedal;
  readonly boardRank: number;
  readonly roomRecord: boolean;
  readonly personalBest: boolean;
}

export interface BreakRoomStore {
  readonly getState: () => BreakRoomState;
  readonly subscribe: (listener: () => void) => () => void;
  readonly setLocalSlot: (slot: number) => void;
  readonly setSimHz: (hz: number) => void;
  readonly setNearPad: (near: boolean) => void;
  readonly setPuckOpen: (open: boolean) => void;
  readonly togglePuck: () => void;
  readonly setNoticeOpen: (open: boolean) => void;
  readonly toggleNotice: () => void;
  readonly nudgeAim: (direction: -1 | 1) => void;
  readonly setAim: (aim: number) => void;
  /** Begins the held charge (no-op without a round, in flight, or already charging). */
  readonly beginCharge: () => void;
  /** Ends the charge; returns the charge value to throw (0..1000) or null when none was running. */
  readonly endCharge: () => number | null;
  readonly cancelCharge: () => void;
  readonly roundStarted: (input: RoundStartedInput) => void;
  readonly puckThrown: (input: ThrownInput) => void;
  readonly puckLanded: (input: LandedInput) => void;
  readonly roundFinished: (input: FinishedInput) => void;
  readonly roundCancelled: (reason: PuckTossCancelReason) => void;
  readonly dismissResult: () => void;
  readonly noticePosted: (row: NoticeRow, own: boolean) => void;
  readonly noticeRemoved: (messageId: number, reason: NoticeRemoveReason, own: boolean) => void;
  readonly notify: (text: string) => void;
  readonly notifyReject: (code: string) => void;
  /** True while a panel or the result card wants the pad. */
  readonly overlayOpen: () => boolean;
  readonly clear: () => void;
}

const MAX_TRACKED = 32;

export function createBreakRoomStore(): BreakRoomStore {
  const fresh = (): BreakRoomState => ({
    localSlot: 0,
    simHz: DEFAULT_SIM_HZ,
    nearPad: true,
    puckOpen: false,
    noticeOpen: false,
    round: null,
    result: null,
    landing: null,
    chargeStartedAtMs: null,
    aim: 0,
    bestScore: 0,
    postedNotices: [],
    removedIds: [],
    notice: null,
  });
  let state = fresh();
  let seq = 0;
  const listeners = new Set<() => void>();
  const emit = (): void => {
    for (const l of [...listeners]) l();
  };
  const set = (next: Partial<BreakRoomState>): void => {
    for (const key of Object.keys(next) as (keyof BreakRoomState)[]) {
      if (state[key] !== next[key]) {
        state = { ...state, ...next };
        emit();
        return;
      }
    }
  };
  const toast = (tone: BreakRoomNotice["tone"], text: string, reward = false): BreakRoomNotice => ({
    seq: ++seq,
    tone,
    reward,
    text,
  });
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setLocalSlot: (slot) => set({ localSlot: slot }),
    setSimHz: (hz) => set({ simHz: hz > 0 ? hz : DEFAULT_SIM_HZ }),
    setNearPad: (near) => set({ nearPad: near }),
    setPuckOpen: (open) => set({ puckOpen: open, ...(open ? { noticeOpen: false } : {}) }),
    togglePuck: () => set({ puckOpen: !state.puckOpen, ...(!state.puckOpen ? { noticeOpen: false } : {}) }),
    setNoticeOpen: (open) => set({ noticeOpen: open, ...(open ? { puckOpen: false } : {}) }),
    toggleNotice: () => set({ noticeOpen: !state.noticeOpen, ...(!state.noticeOpen ? { puckOpen: false } : {}) }),
    nudgeAim: (direction) => set({ aim: clampAim(state.aim + direction * AIM_STEP) }),
    setAim: (aim) => set({ aim: clampAim(aim) }),
    beginCharge: () => {
      if (state.round === null || state.round.inFlight || state.chargeStartedAtMs !== null) return;
      set({ chargeStartedAtMs: Date.now() });
    },
    endCharge: () => {
      const started = state.chargeStartedAtMs;
      if (started === null) return null;
      set({ chargeStartedAtMs: null });
      return chargeAt(Date.now() - started);
    },
    cancelCharge: () => set({ chargeStartedAtMs: null }),
    roundStarted: (input) => {
      state = {
        ...state,
        puckOpen: false,
        result: null,
        landing: null,
        chargeStartedAtMs: null,
        round: {
          tossesPerRound: input.tossesPerRound,
          lanesM: input.lanesM,
          tossIndex: 0,
          score: 0,
          bulls: 0,
          inFlight: false,
          flightStartedAtMs: 0,
          flightMs: 0,
        },
        notice: toast("ok", formatBreak(S.started, { n: input.tossesPerRound })),
      };
      emit();
    },
    puckThrown: (input) => {
      const round = state.round;
      if (round === null) return;
      state = {
        ...state,
        chargeStartedAtMs: null,
        round: { ...round, inFlight: true, flightStartedAtMs: Date.now(), flightMs: input.flightMs },
      };
      emit();
    },
    puckLanded: (input) => {
      const round = state.round;
      if (round === null) return;
      state = {
        ...state,
        round: {
          ...round,
          inFlight: false,
          tossIndex: input.tossIndex + 1,
          score: input.roundScore,
          bulls: input.ring === 0 ? round.bulls + 1 : round.bulls,
        },
        landing: { seq: ++seq, tossIndex: input.tossIndex, ring: input.ring, points: input.points, missM: input.missM },
      };
      emit();
    },
    roundFinished: (input) => {
      state = {
        ...state,
        round: null,
        chargeStartedAtMs: null,
        bestScore: Math.max(state.bestScore, input.score),
        result: { seq: ++seq, ...input },
      };
      emit();
    },
    roundCancelled: (reason) => {
      state = { ...state, round: null, chargeStartedAtMs: null, notice: toast("info", S.cancelled[reason]) };
      emit();
    },
    dismissResult: () => set({ result: null }),
    noticePosted: (row, own) => {
      const posted = [...state.postedNotices.filter((n) => n.messageId !== row.messageId), row].slice(-MAX_TRACKED);
      state = { ...state, postedNotices: posted, ...(own ? { notice: toast("ok", S.noticePosted) } : {}) };
      emit();
    },
    noticeRemoved: (messageId, reason, own) => {
      const removed = [...state.removedIds.filter((id) => id !== messageId), messageId].slice(-MAX_TRACKED);
      const text = own ? S.noticeRemoved : reason === "moderated" ? S.noticeModerated : null;
      state = {
        ...state,
        removedIds: removed,
        postedNotices: state.postedNotices.filter((n) => n.messageId !== messageId),
        ...(text !== null ? { notice: toast("info", text) } : {}),
      };
      emit();
    },
    notify: (text) => set({ notice: toast("info", text) }),
    notifyReject: (code) => set({ notice: toast("warn", breakRejectLine(code)) }),
    overlayOpen: () => state.puckOpen || state.noticeOpen,
    clear: () => {
      state = fresh();
      emit();
    },
  };
}

/** The app-wide store (the wiring and the layer share it; tests make their own with `createBreakRoomStore`). */
export const breakRoomStore: BreakRoomStore = createBreakRoomStore();

export const BreakRoomContext = createContext<BreakRoomStore>(breakRoomStore);

export function useBreakRoomStore(): BreakRoomStore {
  return useContext(BreakRoomContext);
}

export function useBreakRoom<T>(selector: (state: BreakRoomState) => T): T {
  const store = useBreakRoomStore();
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}

export type { NoticePhraseId };
