import { describe, expect, it } from "vitest";
import { deriveOwners, type EquipmentReadout } from "./equipment-model";

const readout = (owned: Record<string, number>): EquipmentReadout => ({
  owned,
  ownerOwned: { "tool.desk_duster": true },
});

describe("equipment model", () => {
  it("locks the other tier-2 branch once one is bought", () => {
    const r = readout({
      "upgrade_tree.desk_duster.balanced_grip": 1,
      "upgrade_tree.desk_duster.long_handle": 1,
    });
    const duster = deriveOwners(r, 9999).find((o) => o.ownerId === "tool.desk_duster")!;
    const quick = duster.nodes.find((n) => n.key === "quick_wrist")!;
    expect(quick.lockedOut).toBe(true);
    expect(quick.refusal).toBe("branch_locked");
    expect(duster.nodes.find((n) => n.key === "extended_head")!.refusal).toBeNull();
    expect(duster.nodes.find((n) => n.key === "deep_scour")!.refusal).toBe("branch_locked");
  });
  it("gates on trunk, funds and ownership", () => {
    const duster = deriveOwners(readout({}), 10).find((o) => o.ownerId === "tool.desk_duster")!;
    expect(duster.nodes.find((n) => n.key === "balanced_grip")!.refusal).toBe("funds");
    expect(duster.nodes.find((n) => n.key === "long_handle")!.refusal).toBe("prereq");
    const rake = deriveOwners(readout({}), 1e6).find((o) => o.ownerId === "tool.static_rake")!;
    expect(rake.nodes[0]!.refusal).toBe("owner_locked");
  });
  it("reports fitting states", () => {
    const d = deriveOwners(
      readout({ "fitting.desk_duster.wide_fan": 2, "fitting.desk_duster.fine_bristles": 1 }),
      0,
    ).find((o) => o.ownerId === "tool.desk_duster")!;
    expect(d.fittings.find((f) => f.key === "wide_fan")!.state).toBe(2);
    expect(d.fittings.find((f) => f.key === "fine_bristles")!.state).toBe(1);
  });
});
