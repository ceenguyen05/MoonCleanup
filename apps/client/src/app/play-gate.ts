// Play / Clock In gate: the Solo host (the moment the shift becomes playable) starts once the renderer's pipeline warm-up has
// finished, so a player who starts inside the warm-up window does not meet its hitch. Time-boxed, so a stuck warm-up can
// never lock the player out; while it waits (past a short grace) a subtle, non-interactive "Preparing..." note shows and
// every other input keeps working. Composition glue only; render/** is untouched.

export interface PlayGateOptions {
  /** `render.whenPipelinesReady()`. */
  readonly ready: Promise<void>;
  /** Longest wait (ms) before play starts anyway. */
  readonly timeoutMs?: number;
  /** The note appears only if the wait outlasts this (ms), so a fast warm-up shows nothing. */
  readonly showAfterMs?: number;
  /** Where the note is shown (null: no note, e.g. tests). */
  readonly host: (Pick<Document, "createElement"> & { readonly body: Pick<HTMLElement, "append"> }) | null;
  readonly label?: string;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

export const PLAY_GATE_TIMEOUT_MS = 10_000;
export const PLAY_GATE_SHOW_AFTER_MS = 250;

/**
 * Resolves when the pipelines are ready or after `timeoutMs`, whichever is first (never rejects). `cancel` ends the wait
 * early (resolves at once) and removes the note; call it on dispose.
 */
export function waitForPlayGate(o: PlayGateOptions): { readonly done: Promise<void>; cancel(): void } {
  const setT = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearT = o.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let note: HTMLElement | null = null;
  let finish: () => void = () => undefined;
  const timers: unknown[] = [];
  const done = new Promise<void>((resolve) => {
    let over = false;
    finish = () => {
      if (over) return;
      over = true;
      for (const t of timers.splice(0)) clearT(t);
      note?.remove();
      note = null;
      resolve();
    };
    timers.push(setT(finish, o.timeoutMs ?? PLAY_GATE_TIMEOUT_MS));
    timers.push(
      setT(() => {
        if (over || o.host === null) return;
        const el = o.host.createElement("div");
        el.textContent = o.label ?? "Preparing...";
        el.setAttribute("role", "status");
        el.setAttribute("aria-live", "polite");
        el.style.cssText =
          "position:fixed;left:50%;bottom:7%;transform:translateX(-50%);padding:6px 14px;border-radius:999px;" +
          "font:500 13px/1.2 system-ui,sans-serif;letter-spacing:.04em;color:rgba(235,240,248,.85);" +
          "background:rgba(8,12,18,.55);pointer-events:none;user-select:none;z-index:50";
        o.host.body.append(el);
        note = el;
      }, o.showAfterMs ?? PLAY_GATE_SHOW_AFTER_MS),
    );
    o.ready.then(finish, finish);
  });
  return { done, cancel: () => finish() };
}
