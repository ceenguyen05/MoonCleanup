// Survey Points (M2-W1-T02; progression-and-economy section 21, naming bible "Collectibles"): 24 real lunar features
// (survey-sites.json) to scan. Holding Interact on foot within `scanRadiusM` of an unscanned site for `scanS` scans it
// for the shift: its Lumens (collectibles.json) go into the shift wallet, `collectible.found` (contract) goes out and
// the local `survey.scanned` carries the DOT memo (survey-memos.json). Releasing, walking out of range or boarding a
// vehicle resets that slot's progress. Commendations / XP of the reward belong to the profile layer.
//
// Sites snap at construction to the baked feature within `snapRadiusM` (rims and peaks: highest ground; rilles:
// lowest; floors and craters stay as authored). Per tick: 6 slots x 24 chord tests at most. No allocation except events.

import { MAX_PLAYERS_PER_ROOM } from "@moon-cleanup/shared";
import type { GameData, WorldContent } from "@moon-cleanup/game-data";
import type { AvatarState, SimGround } from "../movement/avatar";
import type { Fnv1a32 } from "../math/quantize";
import { chordSq } from "../world-travel/geo";
import { bestAround, searchAround } from "./snap";

export interface SurveyHost {
  readonly avatars: readonly AvatarState[];
  /** True while the slot holds Interact on foot (the room decides; vehicles never scan). */
  isScanning(slot: number): boolean;
  creditLm(lm: number): number;
  scanned(slot: number, site: number, lm: number, walletLm: number): void;
}

/** Mutable read-out of one site, or of a slot's scan in progress. Reused by the caller. */
export class SurveyReadout {
  index = -1;
  id = "";
  featureName = "";
  x = 0;
  y = 1;
  z = 0;
  lm = 0;
  scanned = false;
  /** Scan progress 0 .. 1 (slot read-out only). */
  progress01 = 0;
}

export class SurveyField {
  readonly count: number;
  readonly ids: readonly string[];
  readonly featureNames: readonly string[];
  readonly memoTitles: readonly string[];
  readonly memos: readonly string[];
  readonly lm: Int32Array;
  readonly dirs: Float64Array;
  private readonly scanTicks: number;
  private readonly scanChordSq: number;
  private scannedMask = 0;
  private readonly site = new Int8Array(MAX_PLAYERS_PER_ROOM).fill(-1);
  private readonly ticks = new Int32Array(MAX_PLAYERS_PER_ROOM);

  constructor(data: GameData, content: WorldContent, moonRadiusM: number, ground: SimGround, tickHz: number) {
    const sites = content.survey.sites;
    // The scanned set is a 32-bit mask; the table has 24 sites.
    const n = Math.min(sites.length, 31);
    this.count = n;
    const byId = new Map(data.collectibles.surveyPoints.map((p) => [p.id as string, p] as const));
    this.ids = Object.freeze(sites.slice(0, n).map((s) => s.id));
    this.featureNames = Object.freeze(this.ids.map((id) => byId.get(id)?.featureName ?? id));
    this.memoTitles = Object.freeze(this.ids.map((id) => content.surveyMemos[id]?.title ?? ""));
    this.memos = Object.freeze(this.ids.map((id) => content.surveyMemos[id]?.memo ?? ""));
    this.lm = new Int32Array(n);
    this.dirs = new Float64Array(3 * n);
    this.scanTicks = Math.max(1, Math.round(content.survey.scanS * tickHz));
    this.scanChordSq = chordSq(content.survey.scanRadiusM, moonRadiusM);
    const snapM = ground.snapFeatures === false ? 0 : content.survey.snapRadiusM;
    for (let k = 0; k < n; k++) {
      const s = sites[k]!;
      this.lm[k] = Math.max(0, Math.round(byId.get(s.id)?.lm ?? 0));
      const f = s.feature;
      if (f === "rim" || f === "central_peak" || f === "mountain") {
        bestAround(s.latDeg, s.lonDeg, snapM, moonRadiusM, (x, y, z) => ground.heightAtXYZ(x, y, z), this.dirs, 3 * k);
      } else if (f === "rille") {
        bestAround(s.latDeg, s.lonDeg, snapM, moonRadiusM, (x, y, z) => -ground.heightAtXYZ(x, y, z), this.dirs, 3 * k);
      } else {
        searchAround(s.latDeg, s.lonDeg, 0, moonRadiusM, () => true, this.dirs, 3 * k);
      }
    }
  }

  /** Bit k = site k scanned by the shift. */
  get mask(): number {
    return this.scannedMask;
  }

  get scannedCount(): number {
    let c = 0;
    for (let m = this.scannedMask; m !== 0; m &= m - 1) c++;
    return c;
  }

  /** Restores the scanned mask (bits past the site count dropped); scans in progress restart. */
  setMask(mask: number): void {
    this.scannedMask = (mask >>> 0) & ((1 << this.count) - 1);
    this.site.fill(-1);
    this.ticks.fill(0);
  }

  isScanned(k: number): boolean {
    return k >= 0 && k < this.count && ((this.scannedMask >>> k) & 1) === 1;
  }

  /** Clears a slot's scan in progress (actor left / joined). */
  resetSlot(slot: number): void {
    this.site[slot] = -1;
    this.ticks[slot] = 0;
  }

  readout(k: number, out: SurveyReadout): boolean {
    if (!(k >= 0 && k < this.count)) return false;
    out.index = k;
    out.id = this.ids[k]!;
    out.featureName = this.featureNames[k]!;
    out.x = this.dirs[3 * k]!;
    out.y = this.dirs[3 * k + 1]!;
    out.z = this.dirs[3 * k + 2]!;
    out.lm = this.lm[k]!;
    out.scanned = this.isScanned(k);
    out.progress01 = out.scanned ? 1 : 0;
    return true;
  }

  /** The slot's scan in progress (HUD ring); false when it is not scanning. */
  slotReadout(slot: number, out: SurveyReadout): boolean {
    const k = this.site[slot] ?? -1;
    if (k < 0 || !this.readout(k, out)) return false;
    out.progress01 = this.ticks[slot]! / this.scanTicks;
    return true;
  }

  private withinScan(a: AvatarState, k: number): boolean {
    const l = Math.sqrt(a.px * a.px + a.py * a.py + a.pz * a.pz);
    if (!(l > 0)) return false;
    const o = 3 * k;
    const dx = a.px / l - this.dirs[o]!;
    const dy = a.py / l - this.dirs[o + 1]!;
    const dz = a.pz / l - this.dirs[o + 2]!;
    return dx * dx + dy * dy + dz * dz <= this.scanChordSq;
  }

  step(host: SurveyHost): void {
    const all = (1 << this.count) - 1;
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      const a = host.avatars[s]!;
      const cur = this.site[s]!;
      if (!a.active || !host.isScanning(s)) {
        if (cur >= 0) this.resetSlot(s);
        continue;
      }
      if (cur >= 0) {
        if (this.isScanned(cur) || !this.withinScan(a, cur)) {
          this.resetSlot(s);
          continue;
        }
        const t = this.ticks[s]! + 1;
        this.ticks[s] = t;
        if (t < this.scanTicks) continue;
        this.resetSlot(s);
        this.scannedMask |= 1 << cur;
        const lm = this.lm[cur]!;
        host.scanned(s, cur, lm, host.creditLm(lm));
        continue;
      }
      if (this.scannedMask === all) continue;
      for (let k = 0; k < this.count; k++) {
        if ((this.scannedMask >>> k) & 1 || !this.withinScan(a, k)) continue;
        this.site[s] = k;
        this.ticks[s] = 1;
        break;
      }
    }
  }

  hash(h: Fnv1a32): void {
    if (this.scannedMask !== 0) {
      h.int(0x80000);
      h.int(this.scannedMask);
    }
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      if (this.site[s]! < 0) continue;
      h.int(0x81000 | (s << 8) | this.site[s]!);
      h.int(this.ticks[s]!);
    }
  }
}
