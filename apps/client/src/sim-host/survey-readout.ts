// Survey Punch List feed: builds the Survey panel's `SurveyReadout` (nearest plots with state / remaining % / distance /
// bearing, plus the placed Flare Beacons with their plot labels). One pure builder shared by the Solo worker (sim source) and
// the online client (dust mirror source). Change-keyed: `build` returns the new readout only when something the panel shows
// changed (rounded exactly like the store's own compare), else null, and the caller keeps the previous object. Sampled at
// ~2 Hz by its callers; the plot search is a bounded breadth-first walk over the grid neighbours from the player's plot, so
// the work per sample is capped (SURVEY_MAX_VISIT) whatever the Moon's size.
//
// Also builds the Survey Globe feed (`SurveyGlobeBuilder`, M4-10): whole-Moon cleaned share per dust chunk, the Outposts
// and Relay Pads with discovered / here / distance / bearing, and the Relay fare and spool-up. Polled by app/survey-wiring.ts
// only while the Globe view is open; a rolling plot scan keeps each poll bounded (GLOBE_PLOTS_PER_BUILD) and an unchanged
// poll allocates nothing.
//
// Layering (module-boundaries section 3, M4-18): imports packages and sim-host only. The feed types below are this
// module's own structural shapes; ui/survey/survey-model.ts declares the same shapes for the panel, and the app wiring
// that hands one to the other is where the compiler checks they agree. `simHeadingBearingDeg` (./sim-bearing.ts) is the
// same bearing frame the compass and Flare Beacon arrow use, so the Punch List bearings agree with the HUD.

import { BEACON_COUNT, type PlotGrid, type PlotId } from "@moon-cleanup/shared";
import type { MoonRoomSim } from "@moon-cleanup/sim";
import { simHeadingBearingDeg } from "./sim-bearing";

/** Plot state codes as the sim reports them (`PlotState`: 0 Grimy, 1 Opened, 2 Polished, 3 Empty). */
export type SurveyFeedPlotState = 0 | 1 | 2 | 3;

/** One Punch List row (matches ui `SurveyPlot`). */
export interface SurveyFeedPlot {
  readonly id: number;
  readonly label: string;
  readonly state: SurveyFeedPlotState;
  readonly remainingPct: number;
  readonly distanceM: number;
  readonly bearingDeg: number | null;
}

/** One placed Flare Beacon (matches ui `SurveyBeacon`). */
export interface SurveyFeedBeacon {
  readonly index: number;
  readonly plotLabel: string;
  readonly dir: readonly [number, number, number];
  readonly bearingDeg: number | null;
  readonly distanceM: number;
}

/** The Punch List feed (matches ui `SurveyReadout`). */
export interface SurveyFeed {
  readonly plots: readonly SurveyFeedPlot[];
  readonly totalPlots: number | null;
  readonly beacons: readonly SurveyFeedBeacon[];
}

type SurveyPlotState = SurveyFeedPlotState;
type SurveyPlot = SurveyFeedPlot;
type SurveyBeacon = SurveyFeedBeacon;
type SurveyReadout = SurveyFeed;

/** Most Punch List rows fed (non-Polished plots, nearest first by grid hops). */
export const SURVEY_MAX_PLOTS = 150;
/** Extra Polished / Empty rows fed (nearest) so the "Polished" filter has something to show. */
export const SURVEY_MAX_DONE = 30;
/** Most plots the breadth-first search visits per sample. */
export const SURVEY_MAX_VISIT = 3000;

interface V3 {
  x: number;
  y: number;
  z: number;
}

/** What the builder reads: a grid, per-plot state, the local position and the beacon directions. */
export interface SurveySource {
  readonly grid: PlotGrid;
  readonly moonRadiusM: number;
  /** PlotState code 0..3 of a plot, or -1 when unknown. */
  readonly plotState: (id: number) => number;
  /** Dust remaining 0..100. */
  readonly remainingPct: (id: number) => number;
  /** Local avatar position (any scale, moon-centred) into `out`; false before the first pose. */
  readonly pos: (out: V3) => boolean;
  /** Unit direction of Flare Beacon `i` into `out`; false when not placed. */
  readonly beaconDir: (i: number, out: V3) => boolean;
  /** Plots that still need cleaning Moon-wide, or null when not cheaply known. */
  readonly remainingTotal: () => number | null;
}

const EMPTY: SurveyReadout = { plots: [], totalPlots: null, beacons: [] };

export class SurveyReadoutBuilder {
  private lastKey: string | null = null;
  private hint: PlotId | undefined = undefined;
  private readonly p: V3 = { x: 0, y: 1, z: 0 };
  private readonly d: V3 = { x: 0, y: 1, z: 0 };
  private readonly ids: number[] = [];
  private readonly states: number[] = [];

  reset(): void {
    this.lastKey = null;
    this.hint = undefined;
  }

  /** The new readout, or null when nothing the panel shows changed since the last non-null return. */
  build(src: SurveySource): SurveyReadout | null {
    if (!src.pos(this.p)) return this.lastKey === null ? null : this.emit("", EMPTY);
    const pl = Math.hypot(this.p.x, this.p.y, this.p.z) || 1;
    const ux = this.p.x / pl;
    const uy = this.p.y / pl;
    const uz = this.p.z / pl;
    const unit: V3 = { x: ux, y: uy, z: uz };
    const grid = src.grid;
    const start = grid.plotAt({ x: ux, y: uy, z: uz }, this.hint);
    this.hint = start;

    // Breadth-first walk: rings of neighbours around the player's plot, so the rows come out roughly nearest first.
    const ids = this.ids;
    const states = this.states;
    ids.length = 0;
    states.length = 0;
    const seen = new Set<number>([start]);
    const queue: number[] = [start];
    let dirty = 0;
    let done = 0;
    for (let head = 0; head < queue.length && seen.size <= SURVEY_MAX_VISIT; head++) {
      const id = queue[head]!;
      const st = src.plotState(id);
      if (st >= 0) {
        if (st <= 1) {
          if (dirty < SURVEY_MAX_PLOTS) {
            ids.push(id);
            states.push(st);
            dirty++;
          }
        } else if (done < SURVEY_MAX_DONE) {
          ids.push(id);
          states.push(st);
          done++;
        }
        if (dirty >= SURVEY_MAX_PLOTS && done >= SURVEY_MAX_DONE) break;
      }
      const nb = grid.neighbors(id as PlotId);
      for (let k = 0; k < nb.length; k++) {
        const n = nb[k]!;
        if (!seen.has(n)) {
          seen.add(n);
          queue.push(n);
        }
      }
    }

    // Rows (distance, bearing) and the change key, rounded like the store's compare so jitter does not republish.
    const R = src.moonRadiusM;
    const n = ids.length;
    const dist: number[] = new Array<number>(n);
    const bear: (number | null)[] = new Array<number | null>(n);
    const pct: number[] = new Array<number>(n);
    let key = "";
    for (let i = 0; i < n; i++) {
      const c = grid.centerDirection(ids[i] as PlotId);
      const dot = Math.max(-1, Math.min(1, c.x * ux + c.y * uy + c.z * uz));
      dist[i] = Math.acos(dot) * R;
      this.d.x = c.x;
      this.d.y = c.y;
      this.d.z = c.z;
      const b = simHeadingBearingDeg(unit, this.d);
      bear[i] = b === null ? null : ((b % 360) + 360) % 360;
      pct[i] = src.remainingPct(ids[i]!);
      key += `${ids[i]},${states[i]},${Math.round(pct[i]!)},${Math.round(dist[i]! / 10)},${bear[i] === null ? "n" : Math.round(bear[i]!)};`;
    }
    const bIdx: number[] = [];
    const bPlot: number[] = [];
    const bDir: [number, number, number][] = [];
    const bd = { x: 0, y: 1, z: 0 };
    const rd = (v: number): number => Math.round(v * 1e5) / 1e5;
    key += "|";
    for (let i = 0; i < BEACON_COUNT; i++) {
      if (!src.beaconDir(i, bd)) continue;
      bIdx.push(i);
      bPlot.push(grid.plotAt({ x: bd.x, y: bd.y, z: bd.z }));
      bDir.push([rd(bd.x), rd(bd.y), rd(bd.z)]);
      key += `${i}:${bPlot[bPlot.length - 1]}:${bDir[bDir.length - 1]!.join(",")};`;
    }
    // Beacon bearings move with the player: fold them into the key at the same rounding as the rows.
    const beacons: SurveyBeacon[] = [];
    for (let j = 0; j < bIdx.length; j++) {
      const dir = bDir[j]!;
      this.d.x = dir[0];
      this.d.y = dir[1];
      this.d.z = dir[2];
      const b = simHeadingBearingDeg(unit, this.d);
      const bearingDeg = b === null ? null : ((b % 360) + 360) % 360;
      const dot = Math.max(-1, Math.min(1, dir[0] * ux + dir[1] * uy + dir[2] * uz));
      const distanceM = Math.acos(dot) * R;
      key += `${Math.round(distanceM / 10)}/${bearingDeg === null ? "n" : Math.round(bearingDeg)};`;
      beacons.push({
        index: bIdx[j]!,
        plotLabel: `${grid.chunkOf(bPlot[j] as PlotId)}-${grid.localIndexOf(bPlot[j] as PlotId)}`,
        dir,
        bearingDeg,
        distanceM,
      });
    }
    const total = src.remainingTotal();
    key += `#${total ?? "n"}`;
    if (key === this.lastKey) return null;

    const plots: SurveyPlot[] = new Array<SurveyPlot>(n);
    for (let i = 0; i < n; i++) {
      const id = ids[i]!;
      plots[i] = {
        id,
        label: `${grid.chunkOf(id as PlotId)}-${grid.localIndexOf(id as PlotId)}`,
        state: states[i]! as SurveyPlotState,
        remainingPct: pct[i]!,
        distanceM: dist[i]!,
        bearingDeg: bear[i]!,
      };
    }
    return this.emit(key, { plots, totalPlots: total, beacons });
  }

  private emit(key: string, readout: SurveyReadout): SurveyReadout {
    this.lastKey = key;
    return readout;
  }
}

/** Solo worker half: samples every `EVERY` calls (the read-out cadence is 10 Hz, so ~2 Hz); returns the readout only on change. */
export class SurveyReadoutSampler {
  private readonly builder = new SurveyReadoutBuilder();
  private calls = 0;
  private source: SurveySource | null = null;
  private sourceSim: MoonRoomSim | null = null;
  private slot = 0;

  reset(): void {
    this.builder.reset();
    this.calls = 0;
    this.source = null;
    this.sourceSim = null;
  }

  /** The changed readout of this sample, or undefined (not due, or unchanged: the main thread keeps its last one). */
  sample(sim: MoonRoomSim, slot: number): SurveyReadout | undefined {
    if (this.calls++ % 5 !== 0) return undefined;
    if (this.source === null || this.sourceSim !== sim || this.slot !== slot) {
      this.sourceSim = sim;
      this.slot = slot;
      this.source = {
        grid: sim.world.grid,
        moonRadiusM: sim.config.moonRadiusM,
        plotState: (id) => sim.plotStateOf(id as PlotId),
        remainingPct: (id) => sim.plotRemainingPctOf(id as PlotId),
        pos: (out) => {
          const a = sim.avatar(slot);
          out.x = a.px;
          out.y = a.py;
          out.z = a.pz;
          return true;
        },
        beaconDir: (i, out) => sim.ending.beaconDirOf(i, out),
        remainingTotal: () => Math.max(0, sim.world.grid.count - sim.shinePolished),
      };
      this.builder.reset();
    }
    return this.builder.build(this.source) ?? undefined;
  }
}

// ---- Survey Globe feed (M4-10) ----

/** Plots the rolling Globe scan reads per build after the first full pass (~4 builds per whole-Moon refresh). */
export const GLOBE_PLOTS_PER_BUILD = 40_000;
/** `chunkClean` value of a chunk with no known plot state. */
export const GLOBE_CHUNK_UNKNOWN = 255;
/** `chunkClean` scale: 200 = every known plot of the chunk is Polished or Empty (half-percent steps). */
export const GLOBE_CHUNK_FULL = 200;

export type SurveyGlobeSiteKind = "outpost" | "relay_pad";

/** One site the Globe draws (static, from the outpost table; built once per game-data load). */
export interface SurveyGlobeSiteDef {
  /** `outpost.<id>`; the Relay Pad of an outpost carries its outpost's id (fly-to targets the outpost). */
  readonly outpostId: string;
  readonly kind: SurveyGlobeSiteKind;
  /** Unit direction from the Moon's centre. */
  readonly dir: readonly [number, number, number];
}

/** One site row of the Globe feed (matches ui `GlobeSite`). */
export interface SurveyGlobeSiteFeed extends SurveyGlobeSiteDef {
  /** `<kind>:<outpostId>`, unique per site. */
  readonly key: string;
  /** Visited this shift (on the route sheet); only discovered sites can be flown to. */
  readonly discovered: boolean;
  /** The local player stands on it (outpost pad radius, or on the Relay Pad itself). */
  readonly here: boolean;
  /** Metres along the surface; `null` before the first pose. */
  readonly distanceM: number | null;
  /** Sim heading-frame bearing (0 = north, clockwise); `null` when unknown or overhead. */
  readonly bearingDeg: number | null;
}

/** The Survey Globe feed (matches ui `GlobeReadout`). */
export interface SurveyGlobeFeed {
  /** Increments on every published feed (the store compares it instead of walking the arrays). */
  readonly version: number;
  /** Local player unit direction, or `null` before the first pose. */
  readonly player: readonly [number, number, number] | null;
  /** Dust chunk centre unit directions, xyz triples; the same array object for the life of the builder's grid. */
  readonly chunkDirs: Float32Array;
  /** Cleaned share per chunk, 0..GLOBE_CHUNK_FULL, or GLOBE_CHUNK_UNKNOWN. A fresh copy per published feed. */
  readonly chunkClean: Uint8Array;
  /** Whole-Moon cleaned share 0..100 over the known plots, `null` when none is known. */
  readonly cleanPct: number | null;
  readonly sites: readonly SurveyGlobeSiteFeed[];
  /** Relay fare (Lumens, charged when the spool-up starts) and spool-up seconds (game-data). */
  readonly relayFeeLm: number;
  readonly relayWindupS: number;
}

/** What the Globe builder reads. Every callback must be cheap; `sites` is the same array on every call. */
export interface SurveyGlobeSource {
  readonly grid: PlotGrid;
  readonly moonRadiusM: number;
  /** PlotState code 0..3 of a plot, or -1 when unknown. */
  readonly plotState: (id: number) => number;
  /** Local avatar position (any scale, moon-centred) into `out`; false before the first pose. */
  readonly pos: (out: V3) => boolean;
  readonly sites: readonly SurveyGlobeSiteDef[];
  /** Outpost visited by the shift. */
  readonly discovered: (outpostId: string) => boolean;
  /** "Here" radius of an outpost (pad radius) and of a Relay Pad (metres). */
  readonly outpostHereM: number;
  readonly relayHereM: number;
  readonly relayFeeLm: number;
  readonly relayWindupS: number;
}

/** Site defs from outpost-table style arrays (`OutpostTable.ids / pad / relayPad`); `hasRelay[k]` false skips the pad. */
export function globeSitesOf(
  ids: readonly string[],
  pad: ArrayLike<number>,
  relayPad: ArrayLike<number>,
  hasRelay: readonly boolean[],
): SurveyGlobeSiteDef[] {
  const out: SurveyGlobeSiteDef[] = [];
  for (let k = 0; k < ids.length; k++) {
    const id = ids[k]!;
    out.push({ outpostId: id, kind: "outpost", dir: [pad[3 * k]!, pad[3 * k + 1]!, pad[3 * k + 2]!] });
    if (hasRelay[k] === true)
      out.push({
        outpostId: id,
        kind: "relay_pad",
        dir: [relayPad[3 * k]!, relayPad[3 * k + 1]!, relayPad[3 * k + 2]!],
      });
  }
  return out;
}

const FNV_OFFSET = 0x811c9dc5;
const mix = (h: number, v: number): number => Math.imul(h ^ (v | 0), 16777619);

/**
 * Change-keyed Survey Globe builder. The first build of a grid scans every plot once (chunk centres + cleaned share);
 * later builds advance a rolling cursor by GLOBE_PLOTS_PER_BUILD plots and republish the chunk shares when it wraps.
 * Returns null when nothing the Globe shows changed; that path allocates nothing.
 */
export class SurveyGlobeBuilder {
  private grid: PlotGrid | null = null;
  private count = 0;
  private chunks = 0;
  private cursor = 0;
  private firstPassDone = false;
  private accClean = new Uint32Array(0);
  private accTotal = new Uint32Array(0);
  private dirSum = new Float64Array(0);
  private dirs = new Float32Array(0);
  private work = new Uint8Array(0);
  private cleanPct: number | null = null;
  private dirty = false;
  private lastHash = 0;
  private version = 0;
  private readonly p: V3 = { x: 0, y: 1, z: 0 };
  private readonly u: V3 = { x: 0, y: 1, z: 0 };
  private readonly d: V3 = { x: 0, y: 1, z: 0 };
  private siteDisc = new Uint8Array(0);
  private siteHere = new Uint8Array(0);
  private siteDist = new Float64Array(0);
  private siteBear = new Float64Array(0);

  /** Forget the grid and the last feed (a new host); the next build rescans the whole Moon. */
  reset(): void {
    this.grid = null;
    this.lastHash = 0;
    this.dirty = false;
  }

  /** Plots read so far in the current rolling pass (tests / debug). */
  get scanCursor(): number {
    return this.cursor;
  }

  /** The new feed, or null when nothing the Globe shows changed since the last non-null return. */
  build(src: SurveyGlobeSource): SurveyGlobeFeed | null {
    if (this.grid !== src.grid) this.bindGrid(src.grid);
    this.scan(src, this.firstPassDone ? GLOBE_PLOTS_PER_BUILD : this.count);

    // Player and sites into preallocated scratch, folded into an integer change hash (no string key, no allocation).
    let h = FNV_OFFSET;
    const u = this.u;
    const hasPose = src.pos(this.p);
    if (hasPose) {
      const l = Math.hypot(this.p.x, this.p.y, this.p.z) || 1;
      u.x = this.p.x / l;
      u.y = this.p.y / l;
      u.z = this.p.z / l;
      h = mix(mix(mix(mix(h, 1), Math.round(u.x * 2000)), Math.round(u.y * 2000)), Math.round(u.z * 2000));
    }
    const sites = src.sites;
    const n = sites.length;
    if (this.siteDisc.length !== n) {
      this.siteDisc = new Uint8Array(n);
      this.siteHere = new Uint8Array(n);
      this.siteDist = new Float64Array(n);
      this.siteBear = new Float64Array(n);
    }
    const R = src.moonRadiusM;
    for (let i = 0; i < n; i++) {
      const s = sites[i]!;
      const disc = src.discovered(s.outpostId) ? 1 : 0;
      let here = 0;
      let dist = -1;
      let bear = -1;
      if (hasPose) {
        const dot = Math.max(-1, Math.min(1, s.dir[0] * u.x + s.dir[1] * u.y + s.dir[2] * u.z));
        dist = Math.acos(dot) * R;
        here = dist <= (s.kind === "outpost" ? src.outpostHereM : src.relayHereM) ? 1 : 0;
        this.d.x = s.dir[0];
        this.d.y = s.dir[1];
        this.d.z = s.dir[2];
        const b = simHeadingBearingDeg(u, this.d);
        bear = b === null ? -1 : ((b % 360) + 360) % 360;
      }
      this.siteDisc[i] = disc;
      this.siteHere[i] = here;
      this.siteDist[i] = dist;
      this.siteBear[i] = bear;
      h = mix(mix(mix(mix(h, disc), here), dist < 0 ? -1 : Math.round(dist / 10)), bear < 0 ? -1 : Math.round(bear));
    }
    h = mix(mix(mix(h, n), Math.round(src.relayFeeLm * 100)), Math.round(src.relayWindupS * 100));
    if (!this.dirty && h === this.lastHash && this.version > 0) return null;
    this.lastHash = h;
    this.dirty = false;

    const rows: SurveyGlobeSiteFeed[] = new Array<SurveyGlobeSiteFeed>(n);
    for (let i = 0; i < n; i++) {
      const s = sites[i]!;
      const dist = this.siteDist[i]!;
      const bear = this.siteBear[i]!;
      rows[i] = {
        key: `${s.kind}:${s.outpostId}`,
        outpostId: s.outpostId,
        kind: s.kind,
        dir: s.dir,
        discovered: this.siteDisc[i] === 1,
        here: this.siteHere[i] === 1,
        distanceM: dist < 0 ? null : dist,
        bearingDeg: bear < 0 ? null : bear,
      };
    }
    return {
      version: ++this.version,
      player: hasPose ? [u.x, u.y, u.z] : null,
      chunkDirs: this.dirs,
      chunkClean: this.work.slice(),
      cleanPct: this.cleanPct,
      sites: rows,
      relayFeeLm: src.relayFeeLm,
      relayWindupS: src.relayWindupS,
    };
  }

  private bindGrid(grid: PlotGrid): void {
    this.grid = grid;
    this.count = grid.count;
    this.chunks = grid.params.chunkCount;
    this.cursor = 0;
    this.firstPassDone = false;
    this.accClean = new Uint32Array(this.chunks);
    this.accTotal = new Uint32Array(this.chunks);
    this.dirSum = new Float64Array(3 * this.chunks);
    this.dirs = new Float32Array(3 * this.chunks);
    this.work = new Uint8Array(this.chunks).fill(GLOBE_CHUNK_UNKNOWN);
    this.cleanPct = null;
    this.dirty = true;
  }

  private scan(src: SurveyGlobeSource, budget: number): void {
    const grid = this.grid!;
    const first = !this.firstPassDone;
    const accC = this.accClean;
    const accT = this.accTotal;
    const sum = this.dirSum;
    for (let k = 0; k < budget; k++) {
      const id = this.cursor;
      const c = grid.chunkOf(id as PlotId);
      const st = src.plotState(id);
      if (st >= 0) {
        accT[c] = accT[c]! + 1;
        if (st >= 2) accC[c] = accC[c]! + 1;
      }
      if (first) {
        const dir = grid.centerDirection(id as PlotId);
        sum[3 * c] = sum[3 * c]! + dir.x;
        sum[3 * c + 1] = sum[3 * c + 1]! + dir.y;
        sum[3 * c + 2] = sum[3 * c + 2]! + dir.z;
      }
      if (++this.cursor >= this.count) {
        this.publish(first);
        return;
      }
    }
  }

  private publish(first: boolean): void {
    const accC = this.accClean;
    const accT = this.accTotal;
    let clean = 0;
    let total = 0;
    for (let c = 0; c < this.chunks; c++) {
      const t = accT[c]!;
      const v = t === 0 ? GLOBE_CHUNK_UNKNOWN : Math.round((GLOBE_CHUNK_FULL * accC[c]!) / t);
      if (this.work[c] !== v) {
        this.work[c] = v;
        this.dirty = true;
      }
      clean += accC[c]!;
      total += t;
    }
    accC.fill(0);
    accT.fill(0);
    const pct = total === 0 ? null : Math.round((1000 * clean) / total) / 10;
    if (pct !== this.cleanPct) {
      this.cleanPct = pct;
      this.dirty = true;
    }
    if (first) {
      const sum = this.dirSum;
      for (let c = 0; c < this.chunks; c++) {
        const x = sum[3 * c]!;
        const y = sum[3 * c + 1]!;
        const z = sum[3 * c + 2]!;
        const l = Math.hypot(x, y, z) || 1;
        this.dirs[3 * c] = x / l;
        this.dirs[3 * c + 1] = y / l;
        this.dirs[3 * c + 2] = z / l;
      }
      this.dirSum = new Float64Array(0);
      this.firstPassDone = true;
      this.dirty = true;
    }
    this.cursor = 0;
  }
}
