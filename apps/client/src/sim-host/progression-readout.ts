// Brightside Program read-out across the Solo worker boundary (M2-CP-T06): one plain-data `ProgressionReadout` sampled at
// the 10 Hz read-out cadence (`SimReadoutMessage.progression`). The worker keeps the SAME object until its content changed
// (a JSON key compare; Remote Assay seconds and the Docket clock are whole seconds), so the main thread's change check is a
// reference compare. While the master switch is off one constant object is posted. Nothing here runs on the input path.

import { loadCustomProgression } from "@moon-cleanup/game-data";
import { BEACON_COUNT } from "@moon-cleanup/shared";
import type { MoonRoomSim } from "@moon-cleanup/sim";
import { VEHICLE_ENTITY_ID_BASE } from "@moon-cleanup/sim";
import type { ProgressionMachine, ProgressionReadout, ProgressionVehicle } from "../ui/progression/progression-model";
import { EMPTY_PROGRESSION_READOUT } from "../ui/progression/progression-model";
import { BeaconRunReadoutSampler } from "./beacon-run-readout";
import { BreakRoomReadoutSampler } from "./break-room-readout";
import { PROD_ID, PROD_KIND, PROD_KIND_IDS, PROD_ROLE, PROD_ROLE_IDS, PROD_STRUCT_STRIDE } from "./messages";

export interface ProgressionReadoutFields {
  progression?: ProgressionReadout | null;
  prodStructs?: number[];
}

const DISABLED: ProgressionReadout = { ...EMPTY_PROGRESSION_READOUT, rev: 1 };

/** Worker half. */
export class ProgressionReadoutSampler {
  private cached: ProgressionReadout | null = null;
  private lastKey = "";
  private rev = 1;
  private readonly enabled = loadCustomProgression()["custom-progression"].enabled;

  private readonly beaconRun = new BeaconRunReadoutSampler();
  private readonly breakRoom = new BreakRoomReadoutSampler();

  reset(): void {
    this.cached = null;
    this.lastKey = "";
    this.beaconRun.reset();
    this.breakRoom.reset();
  }

  private readonly dirScratch = { x: 0, y: 1, z: 0 };

  /** Placed Flare Beacon unit directions (rounded so a still beacon keeps the change key stable). */
  private beaconDirs(sim: MoonRoomSim): ([number, number, number] | null)[] {
    const out: ([number, number, number] | null)[] = [];
    const d = this.dirScratch;
    const r = (n: number): number => Math.round(n * 1e5) / 1e5;
    for (let i = 0; i < BEACON_COUNT; i++) {
      out.push(sim.ending.beaconDirOf(i, d) ? [r(d.x), r(d.y), r(d.z)] : null);
    }
    return out;
  }

  /** Core Sample unit directions by sample id (null = not placed); rounded to keep the change key stable. */
  private coreSampleDirs(sim: MoonRoomSim): ([number, number, number] | null)[] {
    const out: ([number, number, number] | null)[] = [];
    const d = this.dirScratch;
    const r = (n: number): number => Math.round(n * 1e5) / 1e5;
    const n = sim.coreSamplePlots.length;
    for (let i = 0; i < n; i++) out.push(sim.coreSampleDirOf(i, d) ? [r(d.x), r(d.y), r(d.z)] : null);
    return out;
  }

  sample(sim: MoonRoomSim, slot: number, m: ProgressionReadoutFields): void {
    if (!this.enabled) {
      m.progression = DISABLED;
      return;
    }
    const vehicles: ProgressionVehicle[] = [];
    const vs = sim.vehicles.store.vehicles;
    const kinds = sim.vehicles.tuning.kinds;
    for (let i = 0; i < vs.length; i++) {
      const v = vs[i]!;
      if (!v.active) continue;
      vehicles.push({ id: VEHICLE_ENTITY_ID_BASE + i, kindId: kinds[v.kindCode]!.id, mine: v.ownerSlot === slot });
    }
    const machines: ProgressionMachine[] = [];
    const ps = m.prodStructs ?? [];
    for (let o = 0; o + PROD_STRUCT_STRIDE <= ps.length; o += PROD_STRUCT_STRIDE) {
      if (PROD_ROLE_IDS[ps[o + PROD_ROLE]!] !== "machine") continue;
      const kind = PROD_KIND_IDS[ps[o + PROD_KIND]!];
      if (kind !== undefined) machines.push({ id: ps[o + PROD_ID]!, pieceId: `piece.${kind}` });
    }
    const profile = sim.memberProfile(slot);
    const assay = sim.remoteAssayRuntime(slot);
    const next: ProgressionReadout = {
      rev: 0,
      slot,
      enabled: true,
      detailed: true,
      state: sim.customProgressionState(),
      assay: {
        cooldownRemainingS: Math.ceil(assay.cooldownRemainingS),
        uplinkRemainingS: Math.ceil(assay.uplinkRemainingS),
      },
      coreSampleTotal: sim.coreSamplePlots.length,
      vehicles,
      machines,
      beaconDirs: this.beaconDirs(sim),
      coreSampleDirs: this.coreSampleDirs(sim),
      beaconRun: this.beaconRun.sample(sim, slot),
      breakRoom: this.breakRoom.sample(sim),
      meta: {
        tenureXp: Math.floor(profile.tenureXp ?? 0),
        commendations: profile.commendationsBalance,
        earnedTotal: profile.commendationsEarnedTotal ?? 0,
        certsOwned: [...(profile.certsOwned ?? [])],
        certsEquipped: [...(profile.certs ?? [])],
        benefits: [...(profile.benefits ?? [])],
      },
    };
    // The Docket clock moves every tick: compare it in whole seconds so a quiet room posts about once a second at most.
    const d = next.state.docket;
    const key = JSON.stringify({
      ...next,
      state: { ...next.state, docket: { ...d, activeSeconds: Math.floor(d.activeSeconds) } },
    });
    if (key !== this.lastKey || this.cached === null) {
      this.lastKey = key;
      this.cached = { ...next, rev: ++this.rev };
    }
    m.progression = this.cached;
  }
}
