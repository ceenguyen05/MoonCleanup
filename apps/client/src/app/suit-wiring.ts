// Suit glue of the composition root: the UI's SuitIntentPort (lamp mode, Ballast), the Earth-feel Comfort setting and
// the Hop / Ballast / Visor audio hooks. The sim owns every switch; the client only taps the same input buttons the
// keys use (`lampCycle`, `ballast`) and reads the answer back through the `suit` store slice, so prediction, replay and
// online rooms stay in agreement. Nothing here runs per frame except a store subscription that fires on change.

import type { EventBus, UiLampMode, UiStore } from "@moon-cleanup/shared";
import type { SuitIntentPort } from "../ui";

/** Lamp cycle order of the sim: off -> lamp -> visor -> off (gear not owned is skipped by the sim). */
const MAX_LAMP_TAPS = 3;
/** Give up waiting for the sim's answer to a tap (ms). */
const TAP_TIMEOUT_MS = 1500;

export interface SuitIntentsOptions {
  readonly store: Pick<UiStore, "getState" | "subscribe">;
  /** Taps the `lampCycle` / `ballast` input button (one press edge); false when nothing could be pressed. */
  readonly tap: (button: "lampCycle" | "ballast") => boolean;
  readonly now?: () => number;
}

export function createSuitIntents(o: SuitIntentsOptions): SuitIntentPort & { dispose(): void } {
  const now = o.now ?? ((): number => performance.now());
  let off: (() => void) | null = null;
  const stop = (): void => {
    off?.();
    off = null;
  };
  /** Taps `button` until `done()`; one tap per sim answer (the store changes when the sim has applied the press). */
  const drive = (button: "lampCycle" | "ballast", done: () => boolean, maxTaps: number): void => {
    stop();
    if (done()) return;
    let taps = 0;
    const deadline = now() + TAP_TIMEOUT_MS;
    const step = (): void => {
      if (done() || taps >= maxTaps || now() > deadline) {
        stop();
        return;
      }
      taps++;
      if (!o.tap(button)) stop();
    };
    off = o.store.subscribe(step);
    step();
  };
  return {
    setLampMode: (mode: UiLampMode) =>
      drive("lampCycle", () => o.store.getState().suit.lampMode === mode, MAX_LAMP_TAPS),
    setBallast: (on: boolean) => drive("ballast", () => (o.store.getState().suit.ballast?.on ?? false) === on, 1),
    dispose: stop,
  };
}

/** Taps the first bound code of `codes` on an `InputState`-like (press and release in the same call: one latched edge). */
export function createButtonTap(
  input: { keyDown(code: string): boolean; keyUp(code: string): boolean },
  codes: Readonly<Record<"lampCycle" | "ballast", readonly string[]>>,
): (button: "lampCycle" | "ballast") => boolean {
  return (button) => {
    for (const code of codes[button]) {
      if (input.keyDown(code)) {
        input.keyUp(code);
        return true;
      }
    }
    return false;
  };
}

export const SUIT_TAP_CODES = { lampCycle: ["KeyN", "KeyL"], ballast: ["KeyB"] } as const;

export const COMFORT_STORAGE_KEY = "mc.comfort";

/** Persisted Earth-feel Comfort choice: `?comfort=1|0` wins, then localStorage `mc.comfort`. */
export function readComfort(search: string, storage: { getItem(key: string): string | null } | null): boolean {
  const q = new URLSearchParams(search).get("comfort");
  if (q === "1") return true;
  if (q === "0") return false;
  try {
    return storage?.getItem(COMFORT_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export interface ComfortHost {
  readonly kind: string;
  setComfort?(on: boolean): void;
}

/** Applies the Comfort setting to every local host that gets published (online rooms take it from the server). */
export function followComfort(
  roomHost: {
    readonly current: ComfortHost | null;
    onChange(listener: (host: ComfortHost | null) => void): () => void;
  },
  on: () => boolean,
): () => void {
  const apply = (host: ComfortHost | null): void => {
    if (host !== null && host.kind === "local") host.setComfort?.(on());
  };
  apply(roomHost.current);
  return roomHost.onChange(apply);
}

/** The audio hooks of AudioModule that have no sim event (structural, so tests can pass a fake). */
export interface SuitAudioPort {
  hopBurst(): void;
  hopLand(impact01: number): void;
  ballast(on: boolean): void;
  visor(on: boolean): void;
}

/** Hop landing speed (m/s) mapped to impact01 = 1. */
export const HOP_LAND_FULL_MPS = 8;
const BURST_DEDUPE_MS = 300;

/**
 * Own Hop Pack burst (jump with a Hop Pack, and every charge spent in the air), Hop landing, Ballast and Visor switch
 * cues. Jump / landing come from the avatar audio emitter's events (own actor), the rest from the `suit` slice.
 */
export function installSuitAudio(o: {
  readonly bus: Pick<EventBus, "on">;
  readonly store: Pick<UiStore, "getState" | "subscribe">;
  readonly audio: SuitAudioPort;
  readonly ownSlot: () => number;
  readonly now?: () => number;
}): () => void {
  const now = o.now ?? ((): number => performance.now());
  const offs: (() => void)[] = [];
  let lastBurstAt = -1e9;
  let hopped = false;
  let lastBursts = -1;
  let lastBallast: boolean | null = null;
  let lastVisor = false;
  const hasHop = (): boolean => o.store.getState().suit.hop !== null;
  const burst = (): void => {
    hopped = true;
    lastBurstAt = now();
    o.audio.hopBurst();
  };
  offs.push(
    o.bus.on("avatar.jumped", (e) => {
      if (e.actorSlot === o.ownSlot() && hasHop()) burst();
    }),
    o.bus.on("avatar.landed", (e) => {
      if (e.actorSlot !== o.ownSlot() || !hopped) return;
      hopped = false;
      o.audio.hopLand(Math.min(1, Math.max(0, e.impactMps / HOP_LAND_FULL_MPS)));
    }),
  );
  const snap = (first: boolean): void => {
    const suit = o.store.getState().suit;
    const bursts = suit.hop === null ? -1 : suit.hop.bursts;
    // A charge spent while the last burst is not just the takeoff one: an air boost.
    if (!first && lastBursts >= 0 && bursts >= 0 && bursts < lastBursts && now() - lastBurstAt > BURST_DEDUPE_MS)
      burst();
    lastBursts = bursts;
    const ballast = suit.ballast === null ? null : suit.ballast.on;
    if (!first && ballast !== null && lastBallast !== null && ballast !== lastBallast) o.audio.ballast(ballast);
    lastBallast = ballast;
    const visor = suit.lampMode === "visor";
    if (!first && visor !== lastVisor) o.audio.visor(visor);
    lastVisor = visor;
  };
  snap(true);
  offs.push(o.store.subscribe(() => snap(false)));
  return () => {
    for (const off of offs.splice(0)) off();
  };
}
