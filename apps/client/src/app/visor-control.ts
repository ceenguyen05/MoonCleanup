// Lowlight Visor look (M2-W2-T03). The sim owns the switch: N (like L) is the Crown Lamp cycle (`lampCycle` input
// button: off -> lamp -> visor -> off), and the visor look follows `suit.lampMode === "visor"` exactly (no second,
// local toggle, so N never double-binds). N is a convenience alias that taps the lamp-cycle button through
// `cycleLamp`. The fade (0.25 s) is advanced by a requestAnimationFrame loop that only runs while the visor is fading.

import type { UiStore, Unsubscribe } from "@moon-cleanup/shared";
import { setLowlightVisor, tickLowlightVisor } from "../visuals";
import type { KeyValueStore } from "./solo-host";

export interface VisorControlOptions {
  readonly win: Pick<
    Window,
    "addEventListener" | "removeEventListener" | "requestAnimationFrame" | "cancelAnimationFrame"
  >;
  readonly store: Pick<UiStore, "getState" | "subscribe">;
  /** Legacy local toggle storage; no longer read (the visor follows the sim's lamp mode). */
  readonly storage?: KeyValueStore | null;
  /** Taps the `lampCycle` input button (the same edge as the L key); absent: N does nothing. */
  readonly cycleLamp?: () => void;
}

function isEditable(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return t.isContentEditable === true || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

export function installVisorControl(options: VisorControlOptions): Unsubscribe {
  const { win, store } = options;
  let applied = false;
  let raf = 0;
  let last = 0;
  const loop = (now: number): void => {
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    raf = tickLowlightVisor(dt) ? win.requestAnimationFrame(loop) : 0;
  };
  const apply = (): void => {
    const want = store.getState().suit.lampMode === "visor";
    if (want === applied) return;
    applied = want;
    setLowlightVisor(want);
    if (raf === 0) {
      last = performance.now();
      raf = win.requestAnimationFrame(loop);
    }
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.code !== "KeyN" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented) return;
    if (isEditable(e.target)) return;
    options.cycleLamp?.();
  };
  win.addEventListener("keydown", onKey);
  const unsubscribe = store.subscribe(apply);
  apply();
  return () => {
    win.removeEventListener("keydown", onKey);
    unsubscribe();
    if (raf !== 0) win.cancelAnimationFrame(raf);
    setLowlightVisor(false);
  };
}
