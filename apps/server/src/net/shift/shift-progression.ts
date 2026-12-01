// Brightside Program feed of a ShiftRoom (the online twin of the Solo worker's `ProgressionReadoutSampler`,
// apps/client/src/sim-host/progression-readout.ts). Builds the same plain-data read-out for the owning seat from the same
// public sim getters (`customProgressionState`, `remoteAssayRuntime`, `memberProfile`, `coreSamplePlots`, the vehicle store
// and the production machines) and mirrors it to that client only as `progression_state`.
//
// Cost: frame ticks only, at most once per `MIN_INTERVAL_MS` per connected seat (at most 6 seats). The payload is built into
// a fresh small object, compared to the last SENT content by a JSON key (Docket clock and Remote Assay seconds in whole
// seconds, exactly like Solo), and goes out only on a change, so an idle room sends nothing after the first message.

import { loadCustomProgression } from "@moon-cleanup/game-data";
import {
  BEACON_COUNT,
  MAX_PLAYERS_PER_ROOM,
  ZERO_CUSTOM_PROGRESSION_STATE,
  type ProgressionStatePayload,
} from "@moon-cleanup/shared";
import { ProductionStructureReadout, VEHICLE_ENTITY_ID_BASE, type MoonRoomSim } from "@moon-cleanup/sim";

/** Minimum wall time between two samples of one seat (5 Hz at most). */
export const PROGRESSION_MIN_INTERVAL_MS = 200;
const MAX_VEHICLES = 64;
const MAX_MACHINES = 128;
/** Motor Pool quotes are re-read at most this often per seat (like Solo's 1 s `motorPoolRows` sampling). */
const POOL_MIN_INTERVAL_MS = 1000;
const MAX_POOL_KINDS = 32;
const MAX_POOL_LINES = 8;

type PoolRows = NonNullable<ProgressionStatePayload["motorPool"]>;

const DISABLED: ProgressionStatePayload = {
  slot: 0,
  enabled: false,
  state: ZERO_CUSTOM_PROGRESSION_STATE,
  assay: { cooldownRemainingS: 0, uplinkRemainingS: 0 },
  coreSampleTotal: 0,
  vehicles: [],
  machines: [],
  meta: { tenureXp: 0, commendations: 0, earnedTotal: 0, certsOwned: [], certsEquipped: [], benefits: [] },
};

export class ShiftProgressionSync {
  private readonly lastKey: (string | null)[] = new Array<string | null>(MAX_PLAYERS_PER_ROOM).fill(null);
  private readonly lastMs = new Float64Array(MAX_PLAYERS_PER_ROOM).fill(-Infinity);
  private readonly poolMs = new Float64Array(MAX_PLAYERS_PER_ROOM).fill(-Infinity);
  private readonly poolRows: (PoolRows | null)[] = new Array<PoolRows | null>(MAX_PLAYERS_PER_ROOM).fill(null);
  private readonly machine = new ProductionStructureReadout();
  private readonly dirScratch = { x: 0, y: 1, z: 0 };
  private readonly enabled = loadCustomProgression()["custom-progression"].enabled;

  /** Forget what `seat`'s client knows (join, reconnect, seat release): the next sync re-sends the current state. */
  reset(seat: number): void {
    if (!(seat >= 0 && seat < MAX_PLAYERS_PER_ROOM)) return;
    this.lastKey[seat] = null;
    this.lastMs[seat] = -Infinity;
    this.poolMs[seat] = -Infinity;
    this.poolRows[seat] = null;
  }

  /** `seat`'s read-out when it changed since the last send (the caller sends it), else null. Frame ticks only. */
  sync(sim: MoonRoomSim, seat: number, nowMs: number): ProgressionStatePayload | null {
    if (!(seat >= 0 && seat < MAX_PLAYERS_PER_ROOM)) return null;
    if (nowMs - this.lastMs[seat]! < PROGRESSION_MIN_INTERVAL_MS) return null;
    this.lastMs[seat] = nowMs;
    if (this.poolRows[seat] == null || nowMs - this.poolMs[seat]! >= POOL_MIN_INTERVAL_MS) {
      this.poolMs[seat] = nowMs;
      this.poolRows[seat] = this.readPool(sim, seat);
    }
    const next = this.enabled
      ? this.build(sim, seat)
      : { ...DISABLED, slot: seat, motorPool: this.poolRows[seat] ?? [] };
    const d = next.state.docket;
    const key = JSON.stringify({
      ...next,
      state: { ...next.state, docket: { ...d, activeSeconds: Math.floor(d.activeSeconds) } },
    });
    if (key === this.lastKey[seat]) return null;
    this.lastKey[seat] = key;
    return next;
  }

  /** The seat's Motor Pool quotes as plain data (the Solo worker's `motorPoolRows`, capped to the wire schema). */
  private readPool(sim: MoonRoomSim, seat: number): PoolRows {
    const out: PoolRows = [];
    for (const row of sim.motorPoolRows(seat)) {
      if (out.length >= MAX_POOL_KINDS) break;
      out.push({
        kindId: row.kindId,
        tier: row.tier,
        offered: row.offered,
        copies: row.copies,
        priceLm: row.priceLm,
        outIndex: row.outIndex,
        lines: row.lines.slice(0, MAX_POOL_LINES).map((l) => ({
          lineId: l.lineId,
          itemId: l.itemId,
          level: l.level,
          maxLevel: l.maxLevel,
          priceLm: l.priceLm,
        })),
      });
    }
    return out;
  }

  /** Placed Flare Beacon unit directions (rounded so a still beacon keeps the change key stable). */
  private beaconDirs(sim: MoonRoomSim): NonNullable<ProgressionStatePayload["beaconDirs"]> {
    const out: NonNullable<ProgressionStatePayload["beaconDirs"]> = [];
    const d = this.dirScratch;
    const r = (n: number): number => Math.round(n * 1e5) / 1e5;
    for (let i = 0; i < BEACON_COUNT; i++) out.push(sim.ending.beaconDirOf(i, d) ? [r(d.x), r(d.y), r(d.z)] : null);
    return out;
  }

  /** Core Sample unit directions by sample id (null = not placed). */
  private coreSampleDirs(sim: MoonRoomSim): NonNullable<ProgressionStatePayload["coreSampleDirs"]> {
    const out: NonNullable<ProgressionStatePayload["coreSampleDirs"]> = [];
    const d = this.dirScratch;
    const r = (n: number): number => Math.round(n * 1e5) / 1e5;
    const n = Math.min(sim.coreSamplePlots.length, 32);
    for (let i = 0; i < n; i++) out.push(sim.coreSampleDirOf(i, d) ? [r(d.x), r(d.y), r(d.z)] : null);
    return out;
  }

  private build(sim: MoonRoomSim, seat: number): ProgressionStatePayload {
    const vehicles: ProgressionStatePayload["vehicles"] = [];
    const vs = sim.vehicles.store.vehicles;
    const kinds = sim.vehicles.tuning.kinds;
    for (let i = 0; i < vs.length && vehicles.length < MAX_VEHICLES; i++) {
      const v = vs[i]!;
      if (!v.active) continue;
      const kind = kinds[v.kindCode];
      if (kind === undefined) continue;
      vehicles.push({ id: VEHICLE_ENTITY_ID_BASE + i, kindId: kind.id, mine: v.ownerSlot === seat });
    }
    const machines: ProgressionStatePayload["machines"] = [];
    const P = sim.production;
    const r = this.machine;
    const cap = P.structureCapacity;
    for (let k = 0; k < cap && machines.length < MAX_MACHINES; k++) {
      if (!P.structureReadout(k, r) || r.role !== "machine") continue;
      machines.push({ id: r.structureId, pieceId: `piece.${r.viewKind}` });
    }
    const profile = sim.memberProfile(seat);
    const assay = sim.remoteAssayRuntime(seat);
    const num = (n: number | undefined): number => (n !== undefined && Number.isFinite(n) && n > 0 ? n : 0);
    return {
      slot: seat,
      enabled: true,
      state: sim.customProgressionState(),
      assay: {
        cooldownRemainingS: Math.ceil(num(assay.cooldownRemainingS)),
        uplinkRemainingS: Math.ceil(num(assay.uplinkRemainingS)),
      },
      coreSampleTotal: sim.coreSamplePlots.length,
      vehicles,
      machines,
      motorPool: this.poolRows[seat] ?? [],
      beaconDirs: this.beaconDirs(sim),
      coreSampleDirs: this.coreSampleDirs(sim),
      meta: {
        tenureXp: Math.floor(num(profile.tenureXp)),
        commendations: num(profile.commendationsBalance),
        earnedTotal: num(profile.commendationsEarnedTotal),
        certsOwned: [...(profile.certsOwned ?? [])],
        certsEquipped: [...(profile.certs ?? [])],
        benefits: [...(profile.benefits ?? [])],
      },
    };
  }
}
