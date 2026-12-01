// Glide Rail pieces and the cargo riding them, as instanced batches (one InstancedMesh per template mesh, so a whole rail
// network is a handful of draw calls). Pure consumer: the integrator hands in world transforms each frame (or when the rail
// graph changes) and the batches just rewrite instance matrices. Nothing here simulates item motion: cargo positions come from
// the sim / the client rail-follower (the sim does not stream items; clients interpolate from spawn events, see
// `components-v2.ts` RailItemComponent), already interpolated with `frame.alpha`.
//
// No per-frame allocation: scratch vectors / matrices are module level, batches grow by doubling (allocation only on growth),
// and writes go straight into the instance matrix arrays.

import {
  BufferAttribute,
  Group,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type Material,
} from "three/webgpu";
import type { ProductionKit } from "./production-kits";

/** Rail piece templates available in the glide_rail kit. A Join is the Fork turned pi about Y. */
export type RailPieceKind = "straight" | "fork" | "join" | "stop";
export type ProductionCargoKind = "dust_puck" | "bale" | "sinter_tile" | "bead_sack";
export const PRODUCTION_CARGO_KINDS: readonly ProductionCargoKind[] = ["dust_puck", "bale", "sinter_tile", "bead_sack"];

/** Height of the rail's top surface above its ground point (glide_rail.py Y_TOP); cargo rides on it. */
export const RAIL_TOP_Y = 0.165;
/** Length of the straight template in metres; `RailViewState.length` scales it along Z. */
export const RAIL_STRAIGHT_LENGTH = 2;
/** Stop bar fully lowered angle (about X, positive leans the bar downstream onto the rail). Guessed sign, see report. */
export const RAIL_STOP_BAR_LOWERED = 1.45;

export interface RailViewState {
  /** Optional stable id; only used to smooth the stop bar open/close (visual only). */
  id?: number | string | undefined;
  piece: RailPieceKind;
  /** Ground point at the piece pivot (the piece's centre-line start of its template origin), world space. */
  x: number;
  y: number;
  z: number;
  /** Heading about local up, used when `orient` is absent. Piece runs along +Z at yaw 0. */
  yaw: number;
  orient?: { x: number; y: number; z: number; w: number } | undefined;
  /** straight only: metres, scales the 2 m template along Z (short/ramp/lift segments). Default 2. */
  length?: number | undefined;
  /** stop only: 0 = bar up (holding), 1 = lowered (released). */
  open01?: number | undefined;
  /**
   * fork / join only: the piece is placed mirrored (its branch bends the other way). Drawn from a second batch whose
   * geometry is a baked X-mirrored copy (X negated, normals / tangents mirrored, winding reversed), so culling and lighting
   * are right on both backends without a negative scale (r187 negates normals on `BackSide` materials, which would light a
   * flipped-cull clone inside out). Curves need no flag: the sim's signed turn already carries the mirror.
   */
  mirror?: boolean | undefined;
}

export interface CargoViewState {
  kind: ProductionCargoKind;
  /** Rail centre-line point on the piece's ground plane (the view lifts it onto the rail top), world space. */
  x: number;
  y: number;
  z: number;
  yaw: number;
  orient?: { x: number; y: number; z: number; w: number } | undefined;
}

const _pos = new Vector3();
const _scale = new Vector3();
const _q = new Quaternion();
const _m = new Matrix4();
const _bar = new Matrix4();

/** Writes `x,y,z` + orientation + scale into `out`. `flip` turns the piece pi about local Y (Join). */
export function composePlacement(
  out: Matrix4,
  x: number,
  y: number,
  z: number,
  yaw: number,
  orient: { x: number; y: number; z: number; w: number } | undefined,
  sx: number,
  sy: number,
  sz: number,
  flip: boolean,
): Matrix4 {
  if (orient !== undefined) {
    if (flip) _q.set(-orient.z, orient.w, orient.x, -orient.y);
    else _q.set(orient.x, orient.y, orient.z, orient.w);
  } else {
    const a = (flip ? yaw + Math.PI : yaw) * 0.5;
    _q.set(0, Math.sin(a), 0, Math.cos(a));
  }
  return out.compose(_pos.set(x, y, z), _q, _scale.set(sx, sy, sz));
}

/** Y axis of a unit quaternion (local up in world). */
export function upOf(q: { x: number; y: number; z: number; w: number }, out: Vector3): Vector3 {
  return out.set(2 * (q.x * q.y - q.w * q.z), 1 - 2 * (q.x * q.x + q.z * q.z), 2 * (q.y * q.z + q.w * q.x));
}

interface BatchPart {
  readonly name: string;
  readonly geometry: BufferGeometry;
  readonly material: Material;
}

/** N InstancedMeshes (one per part) that share one matrix per instance. Grows by doubling. */
export class InstanceBatch {
  readonly group = new Group();
  private meshes: InstancedMesh[] = [];
  private capacity = 0;
  private count = 0;

  constructor(
    name: string,
    private readonly parts: readonly BatchPart[],
    private readonly castShadow = false,
  ) {
    this.group.name = name;
  }

  get size(): number {
    return this.count;
  }

  ensure(n: number): void {
    if (n <= this.capacity) return;
    const next = Math.max(n, this.capacity * 2, 64);
    const old = this.meshes;
    const fresh: InstancedMesh[] = [];
    for (let i = 0; i < this.parts.length; i++) {
      const part = this.parts[i];
      if (part === undefined) continue;
      const mesh = new InstancedMesh(part.geometry, part.material, next);
      mesh.name = `${this.group.name}:${part.name}`;
      mesh.frustumCulled = false;
      mesh.castShadow = this.castShadow;
      mesh.receiveShadow = true;
      mesh.count = this.count;
      const prev = old[i];
      if (prev !== undefined) {
        mesh.instanceMatrix.array.set(prev.instanceMatrix.array.subarray(0, this.count * 16));
        prev.removeFromParent();
        prev.dispose();
      }
      this.group.add(mesh);
      fresh.push(mesh);
    }
    this.meshes = fresh;
    this.capacity = next;
  }

  write(index: number, m: Matrix4): void {
    const e = m.elements;
    const o = index * 16;
    for (let k = 0; k < this.meshes.length; k++) {
      const a = this.meshes[k]?.instanceMatrix.array;
      if (a === undefined) continue;
      for (let j = 0; j < 16; j++) a[o + j] = e[j] ?? 0;
    }
  }

  commit(count: number): void {
    this.count = count;
    for (let k = 0; k < this.meshes.length; k++) {
      const mesh = this.meshes[k];
      if (mesh === undefined) continue;
      mesh.count = count;
      mesh.visible = count > 0;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const mesh of this.meshes) {
      mesh.removeFromParent();
      mesh.dispose();
    }
    this.meshes = [];
    this.group.removeFromParent();
    this.capacity = 0;
    this.count = 0;
  }
}

/** X-mirrored copy of `src`: x and normal.x / tangent.x negated (tangent.w too), triangle winding reversed. */
export function mirrorGeometryX(src: BufferGeometry): BufferGeometry {
  const g = src.clone();
  for (const name of ["position", "normal", "tangent"] as const) {
    const a = g.getAttribute(name);
    if (a === undefined) continue;
    for (let i = 0; i < a.count; i++) {
      a.setX(i, -a.getX(i));
      if (name === "tangent" && a.itemSize === 4) a.setW(i, -a.getW(i));
    }
    a.needsUpdate = true;
  }
  let index = g.getIndex();
  if (index === null) {
    const n = g.getAttribute("position").count;
    const ids = new Uint32Array(n);
    for (let i = 0; i < n; i++) ids[i] = i;
    index = new BufferAttribute(ids, 1);
    g.setIndex(index);
  }
  for (let i = 0; i + 2 < index.count; i += 3) {
    const b = index.getX(i + 1);
    index.setX(i + 1, index.getX(i + 2));
    index.setX(i + 2, b);
  }
  index.needsUpdate = true;
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return g;
}

function part(kit: ProductionKit, name: string): BatchPart | null {
  const t = kit.templates.get(name);
  return t === undefined ? null : { name, geometry: t.geometry, material: t.material };
}

function parts(kit: ProductionKit, names: readonly string[]): BatchPart[] {
  const out: BatchPart[] = [];
  for (const n of names) {
    const p = part(kit, n);
    if (p !== null) out.push(p);
  }
  return out;
}

interface StopSmooth {
  open: number;
  seen: number;
}

/** Instanced Glide Rail pieces. Owns the glide_rail kit once `setKit` is called. */
export class ProductionRails {
  readonly group = new Group();
  private kit: ProductionKit | null = null;
  private straight: InstanceBatch | null = null;
  private fork: InstanceBatch | null = null;
  private forkMirror: InstanceBatch | null = null;
  private readonly mirrorGeometries: BufferGeometry[] = [];
  private stop: InstanceBatch | null = null;
  private bar: InstanceBatch | null = null;
  private barX = 0;
  private barY = 0;
  private barZ = 0;
  private time = 0;
  private frame = 0;
  private readonly stops = new Map<number | string, StopSmooth>();

  constructor() {
    this.group.name = "production_rails";
  }

  get ready(): boolean {
    return this.kit !== null;
  }

  /** Ownership of `kit` (glide_rail) transfers here. */
  setKit(kit: ProductionKit): void {
    if (this.kit !== null) return;
    this.kit = kit;
    const mk = (name: string, names: readonly string[]): InstanceBatch => {
      const b = new InstanceBatch(name, parts(kit, names));
      this.group.add(b.group);
      return b;
    };
    this.straight = mk("rail_straight", ["straight", "straight_emit"]);
    this.fork = mk("rail_fork", ["fork", "fork_emit"]);
    // Mirrored forks / joins: a baked X-mirrored copy of the geometry with the kit's own (shared) materials.
    const mirrorParts: BatchPart[] = parts(kit, ["fork", "fork_emit"]).map((p) => {
      const geometry = mirrorGeometryX(p.geometry);
      this.mirrorGeometries.push(geometry);
      return { name: p.name, geometry, material: p.material };
    });
    this.forkMirror = new InstanceBatch("rail_fork_mirror", mirrorParts);
    this.group.add(this.forkMirror.group);
    this.stop = mk("rail_stop", ["stop", "stop_emit"]);
    this.bar = mk("rail_stop_bar", ["stop_bar"]);
    const stopOrigin = kit.templates.get("stop")?.origin;
    const pivot = kit.anchors.get("stop_bar_pivot");
    if (stopOrigin !== undefined && pivot !== undefined) {
      this.barX = pivot.x - stopOrigin.x;
      this.barY = pivot.y - stopOrigin.y;
      this.barZ = pivot.z - stopOrigin.z;
    } else {
      this.barY = 0.16;
      this.barZ = -0.2;
    }
    kit.setGlow(0.7);
  }

  /**
   * Rewrites every rail instance from `rails[0..count)`. Call when the rail graph changes, or every frame if stop bars move
   * (cost is one matrix compose per piece). The caller keeps its own array; nothing is retained.
   */
  set(rails: ArrayLike<RailViewState>, count: number = rails.length): void {
    const straight = this.straight;
    const fork = this.fork;
    const forkMirror = this.forkMirror;
    const stop = this.stop;
    const bar = this.bar;
    if (straight === null || fork === null || forkMirror === null || stop === null || bar === null) return;
    this.frame++;
    straight.ensure(count);
    fork.ensure(count);
    forkMirror.ensure(count);
    stop.ensure(count);
    bar.ensure(count);
    let ns = 0;
    let nf = 0;
    let nm = 0;
    let np = 0;
    for (let i = 0; i < count; i++) {
      const r = rails[i];
      if (r === undefined) continue;
      switch (r.piece) {
        case "straight": {
          const len = r.length !== undefined && r.length > 0 ? r.length / RAIL_STRAIGHT_LENGTH : 1;
          straight.write(ns++, composePlacement(_m, r.x, r.y, r.z, r.yaw, r.orient, 1, 1, len, false));
          break;
        }
        case "fork":
        case "join":
          if (r.mirror === true) {
            forkMirror.write(nm++, composePlacement(_m, r.x, r.y, r.z, r.yaw, r.orient, 1, 1, 1, r.piece === "join"));
          } else {
            fork.write(nf++, composePlacement(_m, r.x, r.y, r.z, r.yaw, r.orient, 1, 1, 1, r.piece === "join"));
          }
          break;
        case "stop": {
          composePlacement(_m, r.x, r.y, r.z, r.yaw, r.orient, 1, 1, 1, false);
          stop.write(np, _m);
          let open = r.open01 === undefined ? 0 : r.open01;
          if (r.id !== undefined) {
            let s = this.stops.get(r.id);
            if (s === undefined) {
              s = { open, seen: this.frame };
              this.stops.set(r.id, s);
            }
            s.seen = this.frame;
            s.open += (open - s.open) * 0.25;
            open = s.open;
          }
          _bar.makeRotationX(RAIL_STOP_BAR_LOWERED * (open < 0 ? 0 : open > 1 ? 1 : open));
          _bar.setPosition(this.barX, this.barY, this.barZ);
          _bar.premultiply(_m);
          bar.write(np, _bar);
          np++;
          break;
        }
      }
    }
    straight.commit(ns);
    fork.commit(nf);
    forkMirror.commit(nm);
    stop.commit(np);
    bar.commit(np);
    if (this.stops.size > 0 && this.frame % 120 === 0) {
      for (const [id, s] of this.stops) if (s.seen !== this.frame) this.stops.delete(id);
    }
  }

  /** Per-frame emitter pulse; `cargoCount` brightens the strips while traffic flows. */
  tick(dtSeconds: number, cargoCount: number): void {
    const kit = this.kit;
    if (kit === null) return;
    this.time += dtSeconds > 0.1 ? 0.1 : dtSeconds;
    const traffic = cargoCount > 8 ? 1 : cargoCount / 8;
    kit.setGlow(0.5 + 0.2 * Math.sin(this.time * 2.1) + 0.8 * traffic);
  }

  dispose(): void {
    this.straight?.dispose();
    this.fork?.dispose();
    this.forkMirror?.dispose();
    for (const g of this.mirrorGeometries) g.dispose();
    this.mirrorGeometries.length = 0;
    this.stop?.dispose();
    this.bar?.dispose();
    this.straight = this.fork = this.forkMirror = this.stop = this.bar = null;
    this.stops.clear();
    this.kit?.dispose();
    this.kit = null;
    this.group.removeFromParent();
  }
}

/** Instanced cargo (dust pucks, bales, sinter tiles, bead sacks). Owns the cargo_kit kit once `setKit` is called. */
export class ProductionCargo {
  readonly group = new Group();
  /** Metres above the given ground point that cargo rides at (the rail top). */
  lift = RAIL_TOP_Y;
  private kit: ProductionKit | null = null;
  private readonly batches: Partial<Record<ProductionCargoKind, InstanceBatch>> = {};
  private readonly counts: Record<ProductionCargoKind, number> = {
    dust_puck: 0,
    bale: 0,
    sinter_tile: 0,
    bead_sack: 0,
  };
  private readonly up = new Vector3();

  constructor() {
    this.group.name = "production_cargo";
  }

  get ready(): boolean {
    return this.kit !== null;
  }

  /** Kit access for the machine views (held items, tile stacks). Do not dispose what you take from it. */
  get cargoKit(): ProductionKit | null {
    return this.kit;
  }

  setKit(kit: ProductionKit): void {
    if (this.kit !== null) return;
    this.kit = kit;
    kit.setLamps(true);
    const defs: readonly [ProductionCargoKind, readonly string[]][] = [
      ["dust_puck", ["dust_puck"]],
      ["bale", ["bale"]],
      ["sinter_tile", ["sinter_tile"]],
      ["bead_sack", ["bead_sack", "bead_glints"]],
    ];
    for (const [kind, names] of defs) {
      const b = new InstanceBatch(`cargo_${kind}`, parts(kit, names));
      this.batches[kind] = b;
      this.group.add(b.group);
    }
  }

  /** Rewrites all cargo instances from `items[0..count)`; call every frame (items move). */
  set(items: ArrayLike<CargoViewState>, count: number = items.length): void {
    if (this.kit === null) return;
    const counts = this.counts;
    counts.dust_puck = counts.bale = counts.sinter_tile = counts.bead_sack = 0;
    for (const kind of PRODUCTION_CARGO_KINDS) this.batches[kind]?.ensure(count);
    const lift = this.lift;
    for (let i = 0; i < count; i++) {
      const c = items[i];
      if (c === undefined) continue;
      const batch = this.batches[c.kind];
      if (batch === undefined) continue;
      let x = c.x;
      let y = c.y + lift;
      let z = c.z;
      if (c.orient !== undefined) {
        upOf(c.orient, this.up);
        x = c.x + this.up.x * lift;
        y = c.y + this.up.y * lift;
        z = c.z + this.up.z * lift;
      }
      batch.write(counts[c.kind]++, composePlacement(_m, x, y, z, c.yaw, c.orient, 1, 1, 1, false));
    }
    for (const kind of PRODUCTION_CARGO_KINDS) this.batches[kind]?.commit(counts[kind]);
  }

  get total(): number {
    return this.counts.dust_puck + this.counts.bale + this.counts.sinter_tile + this.counts.bead_sack;
  }

  dispose(): void {
    for (const kind of PRODUCTION_CARGO_KINDS) {
      this.batches[kind]?.dispose();
      delete this.batches[kind];
    }
    this.kit?.dispose();
    this.kit = null;
    this.group.removeFromParent();
  }
}
