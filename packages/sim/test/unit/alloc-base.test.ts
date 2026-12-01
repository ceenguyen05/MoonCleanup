// Allocation guard inside the home base: walls, doorways, roof and counters resolve every sub-step over the worksite ground.
import { describe, expect, test } from "vitest";
import { openSession, simBytesPerTick } from "../support/alloc-probe";

describe("allocation in the HQ (6 actors, warmed, no listener)", async () => {
  const session = await openSession();

  test.skipIf(session === null)(
    "loping and jumping between the walls adds nothing to the worksite ground's own cost",
    async () => {
      try {
        const r = await simBytesPerTick(session!, "lope", false, true);
        console.log(`MEASURED sim allocation (lope in the HQ): ${r.perTick.toFixed(1)} B/tick [${r.sites}]`);
        // The walls and roofs add nothing. What is left is the worksite ground (its relief height call is not inlined in
        // stepAvatar: ~970 B/tick without any obstacle) and the gather; a thrashing plot cache is 4-15 KB/tick.
        expect(r.sites).not.toContain("base-shell");
        expect(r.perTick, r.sites).toBeLessThan(2500);
      } finally {
        session!.disconnect();
      }
    },
  );
});
