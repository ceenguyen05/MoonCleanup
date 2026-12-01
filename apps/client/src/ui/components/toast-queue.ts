// Notice queue behind the toast stack (HUD-08 "DOT Notice"): at most 3 stacked, newest first, each held for 3.5 s.
// Duplicates coalesce: the same text and tone pushed again while it still shows (within TOAST_COALESCE_MS of its last
// push) bumps that toast's count and restarts its hold instead of stacking a copy.
// Plain external store (subscribe / getSnapshot) with injectable timers so it is unit-testable without a DOM.

export const TOAST_MAX_VISIBLE = 3;
export const TOAST_HOLD_MS = 3500;
export const TOAST_COALESCE_MS = 2500;

export type ToastTone = "ok" | "info" | "warn";

export interface Toast {
  readonly id: number;
  readonly text: string;
  readonly tone: ToastTone;
  /** How many identical pushes this toast stands for (1 = a single notice). */
  readonly count: number;
}

export interface TimerApi {
  setTimeout(handler: () => void, ms: number): number;
  clearTimeout(id: number): void;
  /** Monotonic clock in ms for the coalesce window; defaults to performance.now / Date.now. */
  now?(): number;
}

const defaultNow = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

export interface ToastQueue {
  push(text: string, tone?: ToastTone): number;
  dismiss(id: number): void;
  subscribe(listener: () => void): () => void;
  getSnapshot(): readonly Toast[];
  dispose(): void;
}

export function createToastQueue(timers: TimerApi, holdMs: number = TOAST_HOLD_MS): ToastQueue {
  let toasts: readonly Toast[] = [];
  let nextId = 1;
  const timeouts = new Map<number, number>();
  const lastPushAt = new Map<number, number>();
  const now = (): number => (timers.now ?? defaultNow)();
  const listeners = new Set<() => void>();
  const emit = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const dismiss = (id: number): void => {
    const timer = timeouts.get(id);
    if (timer !== undefined) {
      timers.clearTimeout(timer);
      timeouts.delete(id);
    }
    lastPushAt.delete(id);
    if (!toasts.some((toast) => toast.id === id)) return;
    toasts = toasts.filter((toast) => toast.id !== id);
    emit();
  };

  return {
    push(text, tone = "ok") {
      const at = now();
      const twin = toasts.find(
        (toast) =>
          toast.text === text &&
          toast.tone === tone &&
          at - (lastPushAt.get(toast.id) ?? -Infinity) <= TOAST_COALESCE_MS,
      );
      const restartHold = (id: number): void => {
        const old = timeouts.get(id);
        if (old !== undefined) timers.clearTimeout(old);
        timeouts.set(
          id,
          timers.setTimeout(() => dismiss(id), holdMs),
        );
        lastPushAt.set(id, at);
      };
      if (twin !== undefined) {
        // Same notice again: one toast with a count, kept in its slot (no re-pop, no layout shuffle).
        toasts = toasts.map((toast) => (toast.id === twin.id ? { ...toast, count: toast.count + 1 } : toast));
        restartHold(twin.id);
        emit();
        return twin.id;
      }
      const id = nextId++;
      toasts = [{ id, text, tone, count: 1 }, ...toasts];
      restartHold(id);
      // Over the cap: the oldest notice leaves immediately.
      for (const overflow of toasts.slice(TOAST_MAX_VISIBLE)) dismiss(overflow.id);
      emit();
      return id;
    },
    dismiss,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => toasts,
    dispose() {
      for (const timer of timeouts.values()) timers.clearTimeout(timer);
      timeouts.clear();
      lastPushAt.clear();
      listeners.clear();
      toasts = [];
    },
  };
}
