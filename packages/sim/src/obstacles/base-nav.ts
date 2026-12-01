// Ground routing around (and through the doorways of) the home base for the robots (2026-11-24). A small visibility graph
// over the base's wall lines: outside corners of both buildings, the HQ's doorways and the garage mouth, with every
// shortest node-to-node distance worked out once. `route` is stateless: it returns the next point of the shortest way, so a
// walker that follows it has a shorter way left after every step and can neither stick nor swing back and forth.
//
// Frame: the building frame of `BaseShell` (metres east / north). No allocation after construction: operands travel in
// typed arrays (see movement/avatar.ts).

import {
  baseHallWalls,
  vehicleYardPoint,
  vehicleYardWalls,
  type BaseHallDef,
  type VehicleYardDef,
} from "@moon-cleanup/game-data";

/** Distance (m) the straight legs keep from a wall's centre line (half its thickness plus a body). */
const CLEAR_M = 1.2;
/** Corner nodes stand this far (m) off the outer wall faces. */
const CORNER_M = 1.5;
/** A doorway is crossed between points this far (m) on either side of its wall line. */
const DOOR_M = 1.7;
/** Closer than this (m) to a node counts as standing on it. */
const ON_NODE_M = 1e-4;
/** A leg end this close (m) to a wall's centre line stands in it. */
const IN_WALL_M = 0.35;

export class BaseNav {
  /** e0, n0, unit tangent e, n, length per wall line. */
  private readonly walls: Float64Array;
  private readonly nodes: Float64Array;
  private readonly count: number;
  /** Shortest way between nodes (count x count). */
  private readonly way: Float64Array;
  private readonly seen: Uint8Array;
  private readonly toTarget: Float64Array;
  /** Operands of `visible`: a (e, n), b (e, n); scratch: distances of a and b to the wall, running minimum. */
  private readonly v = new Float64Array(7);
  /** Middle and reach of everything (legs that stay outside never touch a wall). */
  private readonly ce: number;
  private readonly cn: number;
  private readonly reachM: number;

  constructor(hall: BaseHallDef | null, yard: VehicleYardDef | null) {
    const walls: number[] = [];
    const nodes: number[] = [];
    const wall = (e0: number, n0: number, e1: number, n1: number): void => {
      const l = Math.sqrt((e1 - e0) * (e1 - e0) + (n1 - n0) * (n1 - n0));
      walls.push(e0, n0, (e1 - e0) / l, (n1 - n0) / l, l);
    };
    if (hall !== null) {
      for (const w of baseHallWalls(hall)) wall(w.e0, w.n0, w.e1, w.n1);
      const a = hall.apothemM + hall.wallThicknessM / 2 + CORNER_M;
      const t = a * (Math.SQRT2 - 1); // tan(22.5 degrees)
      for (const s of [-1, 1]) for (const k of [-1, 1]) nodes.push(s * a, k * t, s * t, k * a);
      for (const d of [hall.apothemM + DOOR_M, hall.apothemM - DOOR_M])
        for (const s of [-1, 1]) nodes.push(s * d, 0, 0, s * d);
    }
    if (yard !== null) {
      for (const w of vehicleYardWalls(yard)) wall(w.e0, w.n0, w.e1, w.n1);
      const at = (f: number, r: number): number => {
        const p = vehicleYardPoint(f, r, yard);
        return nodes.push(p.eastM, p.northM);
      };
      const k = yard.kioskBox;
      const p = [
        vehicleYardPoint(k.f0, k.r0, yard),
        vehicleYardPoint(k.f0, k.r1, yard),
        vehicleYardPoint(k.f1, k.r1, yard),
        vehicleYardPoint(k.f1, k.r0, yard),
      ];
      for (let i = 0; i < 4; i++) {
        const q = p[(i + 1) % 4]!;
        wall(p[i]!.eastM, p[i]!.northM, q.eastM, q.northM);
      }
      const half = yard.wallThicknessM / 2;
      const w = yard.garageHalfWidthM + half + CORNER_M;
      const b = -yard.garageDepthM - half - CORNER_M;
      at(b, -w);
      at(b, w);
      at(CORNER_M, w);
      // The kiosk stands at the mouth's left corner: around it.
      at(k.f0 - CORNER_M, k.r0 - CORNER_M);
      at(k.f1 + CORNER_M, k.r0 - CORNER_M);
      at(k.f1 + CORNER_M, k.r1 + CORNER_M);
      const mouth = yard.garageHalfWidthM - half - CORNER_M;
      at(CORNER_M, -mouth + 1);
      at(CORNER_M, 0);
      at(CORNER_M, mouth);
    }
    this.walls = Float64Array.from(walls);
    this.nodes = Float64Array.from(nodes);
    const n = nodes.length / 2;
    this.count = n;
    this.seen = new Uint8Array(n);
    this.toTarget = new Float64Array(n);
    let e0 = Infinity;
    let e1 = -Infinity;
    let n0 = Infinity;
    let n1 = -Infinity;
    for (let i = 0; i < n; i++) {
      e0 = Math.min(e0, nodes[2 * i]!);
      e1 = Math.max(e1, nodes[2 * i]!);
      n0 = Math.min(n0, nodes[2 * i + 1]!);
      n1 = Math.max(n1, nodes[2 * i + 1]!);
    }
    this.ce = (e0 + e1) / 2;
    this.cn = (n0 + n1) / 2;
    let reach = 0;
    for (let i = 0; i < n; i++) {
      const de = nodes[2 * i]! - this.ce;
      const dn = nodes[2 * i + 1]! - this.cn;
      reach = Math.max(reach, Math.sqrt(de * de + dn * dn));
    }
    this.reachM = reach;
    const way = new Float64Array(n * n).fill(1e12);
    this.way = way;
    const v = this.v;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        v[0] = nodes[2 * i]!;
        v[1] = nodes[2 * i + 1]!;
        v[2] = nodes[2 * j]!;
        v[3] = nodes[2 * j + 1]!;
        if (i !== j && !this.visible()) continue;
        const de = v[0] - v[2];
        const dn = v[1] - v[3];
        way[i * n + j] = Math.sqrt(de * de + dn * dn);
      }
    }
    for (let k = 0; k < n; k++)
      for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) {
          const d = way[i * n + k]! + way[k * n + j]!;
          if (d < way[i * n + j]!) way[i * n + j] = d;
        }
  }

  /**
   * Next point of the way from `io[0..1]` to `io[2..3]` into `io[4..5]`; false when the straight line is free (or no way
   * is known): walk straight.
   */
  route(io: Float64Array): boolean {
    const v = this.v;
    const ae = io[0]!;
    const an = io[1]!;
    const be = io[2]!;
    const bn = io[3]!;
    // Everything of the base within one circle: a leg that misses it is free.
    const de = be - ae;
    const dn = bn - an;
    const dd = de * de + dn * dn;
    let t = dd > 0 ? ((this.ce - ae) * de + (this.cn - an) * dn) / dd : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const qe = ae + de * t - this.ce;
    const qn = an + dn * t - this.cn;
    if (qe * qe + qn * qn > this.reachM * this.reachM) return false;
    v[0] = ae;
    v[1] = an;
    v[2] = be;
    v[3] = bn;
    if (this.visible()) return false;
    const n = this.count;
    const P = this.nodes;
    const seen = this.seen;
    const far = this.toTarget;
    for (let j = 0; j < n; j++) {
      v[0] = P[2 * j]!;
      v[1] = P[2 * j + 1]!;
      seen[j] = this.visible() ? 1 : 0;
      const x = P[2 * j]! - be;
      const y = P[2 * j + 1]! - bn;
      far[j] = Math.sqrt(x * x + y * y);
    }
    v[0] = ae;
    v[1] = an;
    let best = 1e12;
    let at = -1;
    for (let i = 0; i < n; i++) {
      const x = P[2 * i]! - ae;
      const y = P[2 * i + 1]! - an;
      const d = Math.sqrt(x * x + y * y);
      if (d < ON_NODE_M || d >= best) continue;
      v[2] = P[2 * i]!;
      v[3] = P[2 * i + 1]!;
      if (!this.visible()) continue;
      for (let j = 0; j < n; j++) {
        if (seen[j] === 0) continue;
        const c = d + this.way[i * n + j]! + far[j]!;
        if (c < best) {
          best = c;
          at = i;
        }
      }
    }
    if (at < 0) return false;
    io[4] = P[2 * at]!;
    io[5] = P[2 * at + 1]!;
    return true;
  }

  /**
   * The leg a-b (operands in `v`) keeps `CLEAR_M` from every wall, or as far as its own ends do (a body that starts or ends
   * closer to a wall may leave and reach it, but never cross it).
   */
  private visible(): boolean {
    const W = this.walls;
    const v = this.v;
    const ae = v[0]!;
    const an = v[1]!;
    const de = v[2]! - ae;
    const dn = v[3]! - an;
    for (let o = 0; o < W.length; o += 5) {
      const we = W[o]!;
      const wn = W[o + 1]!;
      const te = W[o + 2]!;
      const tn = W[o + 3]!;
      const l = W[o + 4]!;
      // Squared distance of each end to the wall.
      for (let k = 0; k < 2; k++) {
        const x = (k === 0 ? ae : ae + de) - we;
        const y = (k === 0 ? an : an + dn) - wn;
        const s = Math.max(0, Math.min(l, x * te + y * tn));
        const qx = x - s * te;
        const qy = y - s * tn;
        v[4 + k] = Math.sqrt(qx * qx + qy * qy);
      }
      // One end inside the wall itself (an old save, a home placed there): free to leave it.
      if (v[4]! < IN_WALL_M || v[5]! < IN_WALL_M) continue;
      const r = Math.min(CLEAR_M, v[4]! - 1e-3, v[5]! - 1e-3);
      // Crossing.
      const det = te * dn - tn * de;
      if (det > 1e-9 || det < -1e-9) {
        const re = ae - we;
        const rn = an - wn;
        const along = (re * dn - rn * de) / det;
        const t = (re * tn - rn * te) / det;
        if (along >= 0 && along <= l && t >= 0 && t <= 1) return false;
      }
      // Wall ends against the leg (the leg's ends against the wall are never closer than `r`).
      const dd = de * de + dn * dn;
      for (let k = 0; k < 2; k++) {
        const x = we + (k === 0 ? 0 : te * l) - ae;
        const y = wn + (k === 0 ? 0 : tn * l) - an;
        const t = dd > 0 ? Math.max(0, Math.min(1, (x * de + y * dn) / dd)) : 0;
        const qx = x - t * de;
        const qy = y - t * dn;
        if (qx * qx + qy * qy < r * r) return false;
      }
    }
    return true;
  }
}
