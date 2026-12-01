import { describe, expect, it, vi } from "vitest";
import { waitForPlayGate } from "./play-gate";

describe("play gate", () => {
  it("resolves when the pipelines are ready", async () => {
    const gate = waitForPlayGate({ ready: Promise.resolve(), host: null });
    await expect(gate.done).resolves.toBeUndefined();
  });

  it("gives up after the time box so a stuck warm-up never locks the player out", async () => {
    vi.useFakeTimers();
    try {
      let resolved = false;
      const gate = waitForPlayGate({ ready: new Promise<void>(() => undefined), host: null, timeoutMs: 8000 });
      void gate.done.then(() => (resolved = true));
      await vi.advanceTimersByTimeAsync(7999);
      expect(resolved).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      expect(resolved).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a non-interactive note only after the grace and removes it when done", async () => {
    vi.useFakeTimers();
    try {
      const appended: { remove: () => void; style: { cssText: string } }[] = [];
      let removed = 0;
      const host = {
        createElement: () => ({
          textContent: "",
          style: { cssText: "" },
          setAttribute: () => undefined,
          remove: () => removed++,
        }),
        body: { append: (e: never) => appended.push(e) },
      };
      let release: () => void = () => undefined;
      const ready = new Promise<void>((r) => (release = r));
      const gate = waitForPlayGate({ ready, host: host as never, showAfterMs: 250 });
      await vi.advanceTimersByTimeAsync(100);
      expect(appended.length).toBe(0);
      await vi.advanceTimersByTimeAsync(200);
      expect(appended.length).toBe(1);
      expect(appended[0]!.style.cssText).toContain("pointer-events:none");
      release();
      await gate.done;
      expect(removed).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
