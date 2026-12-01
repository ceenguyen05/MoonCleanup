// Stray Cargo field (M2-W1-T02; progression-and-economy section 20, naming bible "Collectibles"): the 150 authored
// placements of stray-cargo.json (32 Near Parcels, 58 Parcels, 45 Crates, 15 Pallets). Walking within
// `pickupRadiusM` of an unfound piece pays its size's Lumens (collectibles.json) into the shift wallet once and emits
// `collectible.found` (contract) plus the local `stray_cargo.found` (which placement).
//
// Pallets carry a terrain hint: at construction they snap to the nearest plot of that class within `placementSnapM`
// when the room knows the class (Steep set / Crater Floor dust level); otherwise they stay where authored.
// Per tick: 6 slots x 150 chord tests at most (skipped once everything is found). No allocation except events.

import { MAX_PLAYERS_PER_ROOM, type PlotGrid, type PlotId } from "@moon-cleanup/shared";
import type { GameData, StrayCargoPlacementSize, WorldContent } from "@moon-cleanup/game-data";
import type { AvatarState } from "../movement/avatar";
import type { Fnv1a32 } from "../math/quantize";
import { chordSq } from "../world-travel/geo";
import { searchAround } from "./snap";

export const STRAY_CARGO_SIZE_IDS: readonly StrayCargoPlacementSize[] = ["near_parcel", "parcel", "crate", "pallet"];

/** Plot class predicate for a Pallet terrain hint (`steep`, `crater_floor`); null when the room cannot tell. */
export type PlotClassTest = ((plotId: number) => boolean) | null;

export interface StrayCargoHost {
  readonly avatars: readonly AvatarState[];
  /** Pays `lm` into the shift wallet and returns the wallet after. */
  creditLm(lm: number): number;
  found(slot: number, index: number, lm: number, walletLm: number): void;
}

/** Mutable read-out of one placement. Reused by the caller. */
export class StrayCargoReadout {
  index = 0;
  id = "";
  size: StrayCargoPlacementSize = "near_parcel";
  /** Unit direction (after snapping). */
  x = 0;
  y = 1;
  z = 0;
  lm = 0;
  found = false;
}

export class StrayCargoField {
  readonly count: number;
  readonly ids: readonly string[];
  /** Size code per placement (index into STRAY_CARGO_SIZE_IDS). */
  readonly sizeCode: Uint8Array;
  /** Lumens per placement (collectibles.json by size). */
  readonly lm: Int32Array;
  /** Unit directions, xyz triples. */
  readonly dirs: Float64Array;
  private readonly found: Uint8Array;
  private foundN = 0;
  private readonly pickChordSq: number;

  constructor(
    data: GameData,
    content: WorldContent,
    moonRadiusM: number,
    grid: PlotGrid,
    classTest: (hint: "crater_floor" | "steep") => PlotClassTest,
  ) {
    const list = content.strayCargo.placements;
    const n = list.length;
    this.count = n;
    this.ids = Object.freeze(list.map((p) => p.id));
    this.sizeCode = new Uint8Array(n);
    this.lm = new Int32Array(n);
    this.dirs = new Float64Array(3 * n);
    this.found = new Uint8Array((n + 7) >>> 3);
    this.pickChordSq = chordSq(content.strayCargo.pickupRadiusM, moonRadiusM);
    const lmBySize = new Map<string, number>();
    for (const row of data.collectibles.strayCargo) lmBySize.set(row.size, row.lm);
    const scratch = { x: 0, y: 1, z: 0 };
    list.forEach((p, k) => {
      const code = STRAY_CARGO_SIZE_IDS.indexOf(p.size);
      this.sizeCode[k] = code < 0 ? 0 : code;
      this.lm[k] = Math.max(0, Math.round(lmBySize.get(p.size) ?? 0));
      const test = p.terrainHint ? classTest(p.terrainHint) : null;
      if (test === null) {
        searchAround(p.latDeg, p.lonDeg, 0, moonRadiusM, () => true, this.dirs, 3 * k);
        return;
      }
      let hint = 0;
      const hit = searchAround(
        p.latDeg,
        p.lonDeg,
        content.strayCargo.placementSnapM,
        moonRadiusM,
        (x, y, z) => {
          scratch.x = x;
          scratch.y = y;
          scratch.z = z;
          hint = grid.plotAt(scratch, hint as PlotId);
          return test(hint);
        },
        this.dirs,
        3 * k,
      );
      if (hit) {
        // Sit on the plot centre of the matching plot so the piece is inside the class, not on its edge.
        const c = grid.centerDirection(hint as PlotId);
        this.dirs[3 * k] = c.x;
        this.dirs[3 * k + 1] = c.y;
        this.dirs[3 * k + 2] = c.z;
      }
    });
  }

  get foundCount(): number {
    return this.foundN;
  }

  isFound(k: number): boolean {
    return k >= 0 && k < this.count && (this.found[k >>> 3]! & (1 << (k & 7))) !== 0;
  }

  readout(k: number, out: StrayCargoReadout): boolean {
    if (!(k >= 0 && k < this.count)) return false;
    out.index = k;
    out.id = this.ids[k]!;
    out.size = STRAY_CARGO_SIZE_IDS[this.sizeCode[k]!]!;
    out.x = this.dirs[3 * k]!;
    out.y = this.dirs[3 * k + 1]!;
    out.z = this.dirs[3 * k + 2]!;
    out.lm = this.lm[k]!;
    out.found = this.isFound(k);
    return true;
  }

  /** One tick of pickups, ascending slot then placement order. */
  step(host: StrayCargoHost): void {
    if (this.foundN >= this.count) return;
    const d = this.dirs;
    const r2 = this.pickChordSq;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const a = host.avatars[s]!;
      if (!a.active) continue;
      const l = Math.sqrt(a.px * a.px + a.py * a.py + a.pz * a.pz);
      if (!(l > 0)) continue;
      const ux = a.px / l;
      const uy = a.py / l;
      const uz = a.pz / l;
      for (let k = 0; k < this.count; k++) {
        const o = 3 * k;
        const dx = ux - d[o]!;
        const dy = uy - d[o + 1]!;
        const dz = uz - d[o + 2]!;
        if (dx * dx + dy * dy + dz * dz > r2) continue;
        const byte = k >>> 3;
        const bit = 1 << (k & 7);
        if ((this.found[byte]! & bit) !== 0) continue;
        this.found[byte] = this.found[byte]! | bit;
        this.foundN++;
        const lm = this.lm[k]!;
        host.found(s, k, lm, host.creditLm(lm));
      }
    }
  }

  // ---- Save (8 placements per byte, as META entries) and hash -----------------------------------------------------

  get byteCount(): number {
    return this.found.length;
  }

  foundByte(i: number): number {
    return this.found[i] ?? 0;
  }

  /** Restores found bits (bits past the placement count are dropped). */
  setFoundBytes(get: (i: number) => number): void {
    let n = 0;
    for (let i = 0; i < this.found.length; i++) {
      let v = get(i) & 0xff;
      const last = this.count - 8 * i;
      if (last < 8) v &= (1 << Math.max(0, last)) - 1;
      this.found[i] = v;
      for (let b = v; b !== 0; b &= b - 1) n++;
    }
    this.foundN = n;
  }

  hash(h: Fnv1a32): void {
    if (this.foundN === 0) return;
    h.int(0x70000 | this.foundN);
    for (let i = 0; i < this.found.length; i++) if (this.found[i] !== 0) h.int((i << 8) | this.found[i]!);
  }
}
