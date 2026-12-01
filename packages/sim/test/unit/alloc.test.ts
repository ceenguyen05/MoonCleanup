// Steady-state allocation guard (M1-W3-T09). A warmed room with 6 sweeping (or loping) actors and no event listener
// must allocate ~nothing per tick inside packages/sim: hot helpers take no float64 arguments (a call V8 does not inline
// boxes each one into a fresh HeapNumber) and scratch lives in typed arrays / own-map classes.
//
// Measure: the V8 sampling heap profiler (32 B interval, GC'd objects included), counting only bytes whose allocating
// frame is a packages/sim source file. Process-wide counters (total_allocated_bytes) are too noisy under the vitest
// worker (100-600 B/tick of runner background), the profiler's attribution is not. Before the fix: ~1.1 KiB/tick
// (stepAvatar ~200 B per actor-tick, quantiseSegment ~230 B, payload building ~590 B); after: ~0-10 B/tick.
// Node lane only (node:inspector); skipped where the inspector is unavailable.
//
// M1-W3-T01b adds the same guard for the real dust ledger (WorldDustLedger of packages/world, the ledger every host
// runs): frames of packages/sim AND packages/world are counted, with the ledger pool reserved up front as hosts do.
import { describe, expect, test } from "vitest";
import { openSession, simBytesPerTick } from "../support/alloc-probe";

describe("steady-state allocation (6 actors, warmed, no listener)", async () => {
  const session = await openSession();

  test.skipIf(session === null)("sweeping and loping allocate ~0 B/tick in packages/sim", async () => {
    try {
      for (const mode of ["sweep", "lope"] as const) {
        const r = await simBytesPerTick(session!, mode);
        console.log(`MEASURED sim allocation (${mode}, 6 actors): ${r.perTick.toFixed(1)} B/tick [${r.sites}]`);
        // Before the fix ~1,100 B/tick; ~190-490 B/tick before the 2026-11-20 pass (quantize / sinTurn left un-inlined in
        // stepAvatar, and a cold Steep branch deoptimising stepActor / acceptStroke mid-window); now ~0-16 B/tick.
        // Bound leaves room for sampling noise.
        expect(r.perTick, r.sites).toBeLessThan(64);
      }
      // The real dust ledger under the same load (sim + world frames).
      const r = await simBytesPerTick(session!, "sweep", true);
      console.log(
        `MEASURED sim + world allocation (sweep, 6 actors, real ledger, ${r.ledgers} ledgers): ` +
          `${r.perTick.toFixed(1)} B/tick, pool growths ${r.poolGrowths} [${r.sites}]`,
      );
      expect(r.ledgers).toBeGreaterThan(0);
      expect(r.poolGrowths).toBe(0);
      expect(r.perTick, r.sites).toBeLessThan(64);
    } finally {
      session!.disconnect();
    }
  });
});
