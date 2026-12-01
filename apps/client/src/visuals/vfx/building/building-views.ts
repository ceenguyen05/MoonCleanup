// Placed build-piece views (M2-W8): instanced, per-shape rendering of the pieces standing in the world, over the kits of
// `building-kits.ts`. The caller (integrator) feeds a `PlacedPieceState` list (or upserts / removes single pieces from
// build events) and calls `update(dt, time, camera)` once per frame; nothing here reads sim state.
//
// Batching: one InstancedMesh per (kit, shape, part, finish/worn-or-powered variant, LOD level), so a base of hundreds of
// pieces is a few dozen draws at most. Detail level is chosen per piece from camera distance (refreshed at about 3 Hz).
// Animated parts: swing gate leaf (instanced, spring-driven hinge about +Y), banner cloth (one Mesh per banner, vertex
// flutter in the material), Lamp Pylon lens glow (lit / dark lens batches), Shine display screen (live Shine Index bar).
// Spawn pop: pieces added after the first bulk load settle into their sockets (skipped under reduced motion).

import {
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type Material,
} from "three/webgpu";
import {
  BuildingFinishLibrary,
  createBuildingUniforms,
  normaliseFinishId,
  type BuildingUniforms,
} from "./building-finishes";
import {
  createClothMaterial,
  createGlassMaterial,
  createLensMaterial,
  createScreenMaterial,
  screenBounds,
} from "./building-fx";
import { loadAllBuildingKits, type BuildingKit, type BuildingKitId, type BuildingPiece } from "./building-kits";
import {
  resolveParts,
  resolveShape,
  worldAnchors,
  type PartRole,
  type ResolvedShape,
  type WorldAnchor,
} from "./building-parts";

/** One placed piece as the views need it (the integrator maps its own world state onto this). */
export interface PlacedPieceState {
  readonly id: number | string;
  /** `build-pieces.json` id (`piece.deck_square_2m_t050`, `piece.panel_solid_2m`...) or a bare kit shape. */
  readonly shape: string;
  /** Base position (metres): decks and posts stand on y; catwalks have their walking surface at y. */
  readonly pos: readonly [number, number, number];
  /** Yaw about +Y in radians (positive turns +Z toward +X). */
  readonly orient: number;
  /** Deck plate thickness in metres (0.25 / 0.5 / 1); optional, the id suffix is used when absent. */
  readonly thickness?: number;
  /** `finish.brushed`... or bare `brushed`; default Brushed. */
  readonly finish?: string;
  /** Integrity 0..1 (default 1). Under `WORN_HP` the worn (scuffed) finish variant is used. */
  readonly hp?: number;
  /** Power state (default true): drives the Lamp Pylon lens and the Shine display. */
  readonly powered?: boolean;
  /** Swing gate open target 0..1 (default 0). */
  readonly open?: number;
}

export const WORN_HP = 0.5;
/** Swing gate leaf angle when fully open (radians). */
export const GATE_OPEN_RAD = 1.75;
const SPAWN_S = 0.28;
const BULK_SPAWN_LIMIT = 16;

export interface BuildingViewsOptions {
  /** Camera distances (m) where detail drops to LOD1 and LOD2. */
  readonly lodDistancesM?: readonly [number, number];
  readonly reducedMotion?: boolean;
}

export interface CameraPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

interface Item {
  readonly entry: Entry;
  readonly role: PartRole;
  readonly piece: BuildingPiece;
  lod: number;
}

interface Entry {
  state: PlacedPieceState;
  resolved: ResolvedShape;
  kitId: BuildingKitId;
  items: { bucket: Bucket; item: Item }[];
  cloth: Mesh | null;
  clothPiece: BuildingPiece | null;
  x: number;
  y: number;
  z: number;
  yaw: number;
  scaleY: number;
  finish: string;
  worn: boolean;
  powered: boolean;
  /** 0..1 spawn progress (1 = done). */
  spawn: number;
  open: number;
  openVel: number;
  openTarget: number;
  lod: number;
  hasLeaf: boolean;
}

const nextPow2 = (n: number): number => {
  let p = 8;
  while (p < n) p <<= 1;
  return p;
};

class Bucket {
  readonly items = new Set<Item>();
  dirty = true;
  private readonly meshes: (InstancedMesh | null)[] = [];

  constructor(
    readonly key: string,
    private readonly geometries: readonly BufferGeometry[],
    private readonly material: Material,
    private readonly parent: Group,
    private readonly castShadow: boolean,
  ) {
    for (let i = 0; i < geometries.length; i++) this.meshes.push(null);
  }

  private ensure(lod: number, need: number): InstancedMesh | null {
    const geometry = this.geometries[lod];
    if (geometry === undefined || (need === 0 && !this.meshes[lod])) return null;
    let mesh = this.meshes[lod] ?? null;
    if (mesh === null || mesh.instanceMatrix.count < need) {
      if (mesh !== null) {
        this.parent.remove(mesh);
        mesh.dispose();
      }
      mesh = new InstancedMesh(geometry, this.material, nextPow2(need));
      mesh.name = `${this.key}#${lod}`;
      mesh.castShadow = this.castShadow;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      this.parent.add(mesh);
      this.meshes[lod] = mesh;
    }
    return mesh;
  }

  rebuild(write: (item: Item, out: Matrix4) => void, scratch: Matrix4): void {
    this.dirty = false;
    const levels = this.geometries.length;
    const counts: number[] = new Array<number>(levels).fill(0);
    for (const item of this.items) {
      item.lod = Math.min(item.entry.lod, levels - 1);
      counts[item.lod] = (counts[item.lod] ?? 0) + 1;
    }
    const meshes: (InstancedMesh | null)[] = [];
    for (let lod = 0; lod < levels; lod++) meshes.push(this.ensure(lod, counts[lod] ?? 0));
    const cursor: number[] = new Array<number>(levels).fill(0);
    for (const item of this.items) {
      const mesh = meshes[item.lod];
      if (mesh === null || mesh === undefined) continue;
      write(item, scratch);
      mesh.setMatrixAt(cursor[item.lod] ?? 0, scratch);
      cursor[item.lod] = (cursor[item.lod] ?? 0) + 1;
    }
    for (let lod = 0; lod < levels; lod++) {
      const mesh = meshes[lod];
      if (mesh === null || mesh === undefined) continue;
      mesh.count = counts[lod] ?? 0;
      mesh.visible = mesh.count > 0;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  drawCalls(): number {
    let n = 0;
    for (const mesh of this.meshes) if (mesh !== null && mesh.visible) n += 1;
    return n;
  }

  dispose(): void {
    for (const mesh of this.meshes) {
      if (mesh === null) continue;
      this.parent.remove(mesh);
      mesh.dispose();
    }
    this.meshes.length = 0;
  }
}

export class BuildingViews {
  readonly group = new Group();
  readonly uniforms: BuildingUniforms;
  readonly finishes: BuildingFinishLibrary;

  private readonly buckets = new Map<string, Bucket>();
  private readonly entries = new Map<number | string, Entry>();
  private readonly animated = new Set<Entry>();
  private readonly screenMaterials = new Map<string, Material>();
  private readonly lensLit: Material;
  private readonly lensDark: Material;
  private readonly glass: Material;
  private readonly cloth: Material;
  private readonly lodNear: number;
  private readonly lodFar: number;
  private reduced: boolean;
  private populated = false;
  private lodTimer = 1;
  private lodDirty = true;
  private readonly camera = new Vector3();
  private hasCamera = false;

  private readonly base = new Matrix4();
  private readonly tmp = new Matrix4();
  private readonly rot = new Matrix4();
  private readonly quat = new Quaternion();
  private readonly pos = new Vector3();
  private readonly scale = new Vector3();
  private readonly up = new Vector3(0, 1, 0);

  constructor(
    private readonly kits: ReadonlyMap<BuildingKitId, BuildingKit>,
    options: BuildingViewsOptions = {},
    private readonly ownsKits = false,
  ) {
    this.uniforms = createBuildingUniforms();
    this.finishes = new BuildingFinishLibrary(this.uniforms);
    this.lensLit = createLensMaterial(this.uniforms, true);
    this.lensDark = createLensMaterial(this.uniforms, false);
    this.glass = createGlassMaterial();
    this.cloth = createClothMaterial(this.uniforms);
    this.lodNear = options.lodDistancesM?.[0] ?? 28;
    this.lodFar = options.lodDistancesM?.[1] ?? 70;
    this.reduced = options.reducedMotion ?? false;
    this.uniforms.wave.value = this.reduced ? 0.15 : 1;
    this.group.name = "building-views";
  }

  /** Loads the four structure kits (failed kits are skipped, their pieces simply do not draw) and builds the views. */
  static async create(options: BuildingViewsOptions = {}): Promise<BuildingViews> {
    const kits = await loadAllBuildingKits();
    return new BuildingViews(kits, options, true);
  }

  /** True when the shape resolves to a kit piece that is loaded (use to decide whether to fall back to a stand-in). */
  canDraw(idOrShape: string): boolean {
    const shape = resolveShape(idOrShape);
    return shape !== null && this.kits.get(shape.kitId)?.pieces.has(shape.shape) === true;
  }

  get pieceCount(): number {
    return this.entries.size;
  }

  has(id: number | string): boolean {
    return this.entries.has(id);
  }

  /** Draw calls the placed pieces currently cost (visible instanced meshes plus cloth meshes). */
  drawCalls(): number {
    let n = 0;
    for (const bucket of this.buckets.values()) n += bucket.drawCalls();
    for (const entry of this.entries.values()) if (entry.cloth !== null) n += 1;
    return n;
  }

  setReducedMotion(reduced: boolean): void {
    this.reduced = reduced;
    this.uniforms.wave.value = reduced ? 0.15 : 1;
  }

  /** 0 (day) .. 1 (night): raises the teal edge strips and the lit lamp lenses. */
  setNight(night: number): void {
    const n = Math.max(0, Math.min(1, night));
    this.uniforms.glow.value = 1 + n * 1.6;
    this.uniforms.lens.value = 1.2 + n * 3.4;
  }

  /** Shine Index fraction 0..1 for the Shine display panels. */
  setShine(fraction: number): void {
    this.uniforms.shine.value = Math.max(0, Math.min(1, fraction));
  }

  /** Replaces the whole set: adds new ids, updates changed ones, removes the rest. */
  setPieces(pieces: readonly PlacedPieceState[]): void {
    const seen = new Set<number | string>();
    const fresh = pieces.reduce((n, p) => n + (this.entries.has(p.id) ? 0 : 1), 0);
    const spawn = this.populated && fresh <= BULK_SPAWN_LIMIT;
    for (const piece of pieces) {
      seen.add(piece.id);
      this.upsert(piece, spawn);
    }
    for (const id of [...this.entries.keys()]) if (!seen.has(id)) this.remove(id);
    this.populated = true;
  }

  /** Adds or updates one piece (a `build.placed` / `build.changed` event). */
  upsert(state: PlacedPieceState, spawn = this.populated): void {
    const existing = this.entries.get(state.id);
    const finish = normaliseFinishId(state.finish);
    const worn = (state.hp ?? 1) < WORN_HP;
    const powered = state.powered ?? true;
    const resolved = resolveShape(state.shape, state.thickness);
    if (resolved === null) {
      if (existing !== undefined) this.remove(state.id);
      return;
    }
    if (
      existing !== undefined &&
      existing.state.shape === state.shape &&
      existing.resolved.scaleY === resolved.scaleY &&
      existing.finish === finish &&
      existing.worn === worn &&
      existing.powered === powered
    ) {
      const moved =
        existing.x !== state.pos[0] ||
        existing.y !== state.pos[1] ||
        existing.z !== state.pos[2] ||
        existing.yaw !== state.orient;
      const openTarget = Math.max(0, Math.min(1, state.open ?? 0));
      const gateChanged = existing.hasLeaf && existing.openTarget !== openTarget;
      existing.state = state;
      if (!moved && !gateChanged) return;
      existing.x = state.pos[0];
      existing.y = state.pos[1];
      existing.z = state.pos[2];
      existing.yaw = state.orient;
      existing.openTarget = openTarget;
      if (gateChanged) {
        if (this.reduced) existing.open = existing.openTarget;
        this.animated.add(existing);
      }
      if (moved) this.lodDirty = true;
      this.touch(existing);
      return;
    }
    if (existing !== undefined) this.remove(state.id);
    const entry = this.build(state, resolved, finish, worn, powered, spawn && !this.reduced);
    if (entry !== null) this.entries.set(state.id, entry);
  }

  remove(id: number | string): void {
    const entry = this.entries.get(id);
    if (entry === undefined) return;
    for (const { bucket, item } of entry.items) {
      bucket.items.delete(item);
      bucket.dirty = true;
    }
    if (entry.cloth !== null) {
      this.group.remove(entry.cloth);
      entry.cloth = null;
    }
    this.animated.delete(entry);
    this.entries.delete(id);
  }

  clear(): void {
    for (const id of [...this.entries.keys()]) this.remove(id);
    this.populated = false;
  }

  /** World anchors (snap points) of a placed piece, for the integrator's snap search. Empty when unknown. */
  worldAnchorsOf(id: number | string, out: WorldAnchor[] = []): WorldAnchor[] {
    out.length = 0;
    const entry = this.entries.get(id);
    if (entry === undefined) return out;
    const piece = this.kits.get(entry.kitId)?.pieces.get(entry.resolved.shape);
    if (piece !== undefined) worldAnchors(piece, entry.x, entry.y, entry.z, entry.yaw, entry.scaleY, out);
    return out;
  }

  /** Per-frame: animations, LOD refresh and dirty-bucket uploads. `camera` enables distance LOD. */
  update(dtS: number, timeS: number, camera?: CameraPoint): void {
    this.uniforms.time.value = timeS;
    const dt = Math.min(dtS, 0.1);

    if (camera !== undefined) {
      this.camera.set(camera.x, camera.y, camera.z);
      this.hasCamera = true;
    }
    this.lodTimer += dt;
    if (this.hasCamera && (this.lodTimer >= 0.33 || this.lodDirty)) {
      this.lodTimer = 0;
      this.lodDirty = false;
      this.refreshLods();
    }

    for (const entry of this.animated) {
      let moving = false;
      if (entry.spawn < 1) {
        entry.spawn = Math.min(1, entry.spawn + dt / SPAWN_S);
        moving = true;
      }
      if (entry.hasLeaf) {
        if (this.reduced) {
          entry.open = entry.openTarget;
          entry.openVel = 0;
        } else {
          // Exact critically damped hinge response, including velocity when a moving gate reverses.
          const frequency = 10;
          const offset = entry.open - entry.openTarget;
          const slope = entry.openVel + frequency * offset;
          const decay = Math.exp(-frequency * dt);
          entry.open = entry.openTarget + (offset + slope * dt) * decay;
          entry.openVel = (entry.openVel - frequency * slope * dt) * decay;
        }
        if (Math.abs(entry.openTarget - entry.open) > 0.002 || Math.abs(entry.openVel) > 0.01) moving = true;
        else {
          entry.open = entry.openTarget;
          entry.openVel = 0;
        }
      }
      this.touch(entry);
      if (!moving) this.animated.delete(entry);
    }

    for (const bucket of this.buckets.values()) {
      if (bucket.dirty) bucket.rebuild((item, out) => this.matrixOf(item, out), this.tmp);
    }
  }

  dispose(): void {
    for (const bucket of this.buckets.values()) bucket.dispose();
    this.buckets.clear();
    for (const entry of this.entries.values()) if (entry.cloth !== null) this.group.remove(entry.cloth);
    this.entries.clear();
    this.animated.clear();
    this.group.removeFromParent();
    this.finishes.dispose();
    for (const material of this.screenMaterials.values()) material.dispose();
    this.screenMaterials.clear();
    this.lensLit.dispose();
    this.lensDark.dispose();
    this.glass.dispose();
    this.cloth.dispose();
    if (this.ownsKits) for (const kit of this.kits.values()) kit.dispose();
  }

  // ---- internals ----

  private build(
    state: PlacedPieceState,
    resolved: ResolvedShape,
    finish: string,
    worn: boolean,
    powered: boolean,
    spawn: boolean,
  ): Entry | null {
    const kit = this.kits.get(resolved.kitId);
    const parts = kit === undefined ? null : resolveParts(kit, resolved.shape);
    if (parts === null) return null;
    const entry: Entry = {
      state,
      resolved,
      kitId: resolved.kitId,
      items: [],
      cloth: null,
      clothPiece: null,
      x: state.pos[0],
      y: state.pos[1],
      z: state.pos[2],
      yaw: state.orient,
      scaleY: resolved.scaleY,
      finish,
      worn,
      powered,
      spawn: spawn ? 0 : 1,
      open: Math.max(0, Math.min(1, state.open ?? 0)),
      openVel: 0,
      openTarget: Math.max(0, Math.min(1, state.open ?? 0)),
      lod: 0,
      hasLeaf: parts.some((p) => p.role === "leaf"),
    };
    for (const part of parts) {
      if (part.role === "cloth") {
        const geometry = part.piece.lods[0];
        if (geometry === undefined) continue;
        const mesh = new Mesh(geometry, this.cloth);
        mesh.name = `${resolved.shape}#cloth`;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        mesh.frustumCulled = false;
        this.group.add(mesh);
        entry.cloth = mesh;
        entry.clothPiece = part.piece;
        continue;
      }
      const bucket = this.bucketFor(entry, part.role, part.piece, resolved.shape);
      if (bucket === null) continue;
      const item: Item = { entry, role: part.role, piece: part.piece, lod: 0 };
      bucket.items.add(item);
      bucket.dirty = true;
      entry.items.push({ bucket, item });
    }
    if (entry.spawn < 1 || entry.hasLeaf) this.animated.add(entry);
    this.lodDirty = true;
    this.touch(entry);
    return entry;
  }

  private bucketFor(entry: Entry, role: PartRole, piece: BuildingPiece, shape: string): Bucket | null {
    const kitId = entry.kitId;
    let key: string;
    let geometries: readonly BufferGeometry[];
    let material: Material;
    let castShadow = true;
    switch (role) {
      case "body":
      case "leaf":
        key = `${kitId}|${piece.name}|${entry.finish}|${entry.worn ? 1 : 0}`;
        geometries = piece.lods;
        material = this.finishes.get(entry.finish, entry.worn);
        break;
      case "glass":
        key = `${kitId}|${shape}|glass`;
        geometries = piece.glass;
        material = this.glass;
        castShadow = false;
        break;
      case "lens":
        key = `${kitId}|${piece.name}|${entry.powered ? "lit" : "dark"}`;
        geometries = piece.lods;
        material = entry.powered ? this.lensLit : this.lensDark;
        castShadow = false;
        break;
      case "screen": {
        key = `${kitId}|${piece.name}|${entry.powered ? "on" : "off"}`;
        geometries = piece.lods;
        let screen = this.screenMaterials.get(key);
        if (screen === undefined) {
          const first = piece.lods[0];
          if (first === undefined) return null;
          screen = createScreenMaterial(this.uniforms, screenBounds(first), entry.powered);
          this.screenMaterials.set(key, screen);
        }
        material = screen;
        castShadow = false;
        break;
      }
      default:
        return null;
    }
    if (geometries.length === 0) return null;
    let bucket = this.buckets.get(key);
    if (bucket === undefined) {
      bucket = new Bucket(key, geometries, material, this.group, castShadow);
      this.buckets.set(key, bucket);
    }
    return bucket;
  }

  private touch(entry: Entry): void {
    for (const { bucket } of entry.items) bucket.dirty = true;
    if (entry.cloth !== null && entry.clothPiece !== null) {
      const pivot = entry.clothPiece.pivot;
      this.composeBase(entry);
      if (pivot !== null) this.base.multiply(this.rot.makeTranslation(pivot.x, pivot.y, pivot.z));
      entry.cloth.matrix.copy(this.base);
      entry.cloth.matrixWorldNeedsUpdate = true;
    }
  }

  private composeBase(entry: Entry): void {
    const lift = 0.16 * (1 - entry.spawn) ** 3;
    this.quat.setFromAxisAngle(this.up, entry.yaw);
    this.pos.set(entry.x, entry.y + lift, entry.z);
    this.scale.set(1, entry.scaleY, 1);
    this.base.compose(this.pos, this.quat, this.scale);
  }

  private matrixOf(item: Item, out: Matrix4): void {
    const entry = item.entry;
    this.composeBase(entry);
    out.copy(this.base);
    if (item.role === "leaf" && item.piece.pivot !== null) {
      const p = item.piece.pivot;
      out.multiply(this.rot.makeTranslation(p.x, p.y, p.z));
      out.multiply(this.rot.makeRotationY(entry.open * GATE_OPEN_RAD));
    }
  }

  private refreshLods(): void {
    for (const entry of this.entries.values()) {
      const dx = entry.x - this.camera.x;
      const dy = entry.y - this.camera.y;
      const dz = entry.z - this.camera.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      // Leave a return band at each boundary so small camera motions do not swap silhouettes repeatedly.
      const near = this.lodNear * (entry.lod > 0 ? 0.9 : 1);
      const far = this.lodFar * (entry.lod > 1 ? 0.9 : 1);
      const lod = d2 > far * far ? 2 : d2 > near * near ? 1 : 0;
      if (lod !== entry.lod) {
        entry.lod = lod;
        for (const { bucket } of entry.items) bucket.dirty = true;
      }
    }
  }
}
