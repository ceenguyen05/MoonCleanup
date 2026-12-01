// Production view layer: pooled per-machine visuals on top of the production kits (`./production-kits.ts`), plus the instanced
// Glide Rail / cargo batches (`./production-rails.ts`) and the overlays (`./production-overlays.ts`). Modelled on `RobotViews`:
// a pure consumer; the integrator fills `ProductionViewState` rows from sim readouts (interpolated with `frame.alpha`) and
// calls `ProductionViews.update`. Nothing here touches sim state.
//
// Machines are driven procedurally (no skinning), straight from sim progress where there is one, so the strokes are
// deterministic and readable:
//   puck_former    press drop + dwell + rise, then pusher shove; a dust puck rides the die and the pusher
//   tile_sinterer  stamp head down 0.35 m with die-edge fire, tile on the die, tiles stacking on the rack (`stackCount`)
//   bead_kiln      drum spin (5 rpm, 2 s ramp), door opens to unload at the end of a batch, window fire flicker
//   remote_assay   probe sweeps the deck, readout screen flickers
//   field_gate     ring spins, scales and pulses per scan
//   power_pole     emitter orb spins/bobs, pulses while power transfers
//   night_cell     charge bar = `power01`
//   sun_sprig / heliostat / sun_fan   yaw + tilt slew toward the sun (visual slew-rate limited; the fan opens its blades
//                  over 1.5 s on placement), stow flat when there is no sun
// Update-rate LOD: machines farther than `nearDistance` (default 60 m) animate every third frame; beyond `hideDistance`
// (default 500 m) they are hidden and skipped entirely. Transforms follow every near frame.
//
// Game frame: +Z = front/output, +Y up. `x,y,z` is the ground point under the machine; orientation is `orient` (surface frame *
// yaw) when given, else a Y rotation by `yaw`.
//
// ---- INTEGRATOR HOOKUP -----------------------------------------------------------------------------------------------
//   const production = new ProductionViews();
//   scene.add(production.group);
//   await production.load();                                  // fetches/parses the 12 GLBs; kinds that fail stay on the stand-in
//   per frame, after the sim readouts are interpolated:
//     production.setViewer(camera.x, camera.y, camera.z);
//     production.update(machineRows, frame.dt, machineCount);   // MachineComponent/PowerNodeComponent/gate/assay/pole rows
//     production.setRails(railRows, railCount);               // on graph change (or every frame if stop bars animate)
//     production.setCargo(cargoRows, cargoCount);             // every frame; positions from the client rail follower
//     production.powerRings.update(ringRows, frame.dt);       // optional power-radius overlay
//     production.dustFill.update(fillRows, frame.dt);         // optional hopper/stockpile mound overlay
//   `isReady(kind)` tells whether a kind can be shown; keep the stand-in for kinds that are not ready.
//   Adapters (sim -> view rows) are exported below: `machineViewMode`, `railPieceFromSegment`, `cargoKindFromRailItem`,
//   `solarAimFromDirection`.
//
//   Mapping, MachineComponent (production.json / logistics) -> ProductionViewState:
//     kind        "piece.bead_kiln" | "piece.tile_sinterer" | "piece.puck_former" -> strip the "piece." prefix
//     state       machineViewMode(machine.state)  (running, low_power -> active; idle, off, starved -> idle; output_full -> blocked;
//                 no_power -> unpowered)
//     progress01  machine.progress01 (pass -1 to free-run the cycle clock instead)
//     power01     machine.powerFrac01
//     carrying    undefined (kind default while active), null (hide held item), or an explicit ProductionCargoKind
//     stackCount  tile_sinterer only: finished tiles in the rack (outputGrams / tile mass), 0..24
//   PowerNodeComponent -> ProductionViewState:
//     kind        "piece.sun_sprig" | "piece.sun_fan" | "piece.heliostat" | "piece.night_cell" | pole/relay -> "power_pole"
//     state       sources: kw > 0 -> active, else idle (night); storage: kw != 0 -> active (charging/discharging);
//                 relay: grid transferring -> active; `blocked` stows a fan; `unpowered` is a dead grid
//     power01     source: kw / peak kW; storage: storedKwh / capacity; relay: grid load 0..1
//     aimAzimuth, aimElevation   solarAimFromDirection(sunDirLocal) with the sun direction in the machine's local frame
//                 (rotate the world sun vector by the inverse of the machine orientation); omit to stow
//   Remote Assay / Field Gate: kind "remote_assay" / "field_gate"; state active while a scan/sale runs, progress01 = scan.

import { Group, InstancedMesh, Matrix4, Mesh, Quaternion, Vector3, type Object3D } from "three/webgpu";
import {
  PRODUCTION_KIT_BASE_URL,
  fetchProductionManifest,
  productionKitFromScene,
  type ProductionKit,
  type ProductionKitId,
} from "./production-kits";
import { PowerRadiusRings, DustFillOverlay } from "./production-overlays";
import {
  ProductionCargo,
  ProductionRails,
  type CargoViewState,
  type ProductionCargoKind,
  type RailPieceKind,
  type RailViewState,
} from "./production-rails";

export const PRODUCTION_MACHINE_KINDS = [
  "puck_former",
  "field_gate",
  "remote_assay",
  "bead_kiln",
  "tile_sinterer",
  "sun_sprig",
  "sun_fan",
  "heliostat",
  "night_cell",
  "power_pole",
] as const;
export type ProductionViewKind = (typeof PRODUCTION_MACHINE_KINDS)[number];
export type ProductionViewMode = "active" | "idle" | "blocked" | "unpowered";

/**
 * Per-machine input row (see the hookup block above for the sim mapping).
 *   id          stable structure id; a missing id next frame releases its view to the pool
 *   kind        which kit
 *   x, y, z     ground point under the machine, world space (interpolated with frame.alpha)
 *   yaw         heading about local up, radians (used when `orient` is absent)
 *   orient      optional quaternion {x,y,z,w} (surface frame * yaw); preferred on the moon sphere
 *   state       active (working/producing/transferring) | idle | blocked (output full / stowed) | unpowered
 *   progress01  current batch / scan / cycle progress 0..1; negative = free-run the cycle clock while active
 *   power01     power fraction (machines), state of charge (night_cell), output fraction (generators), load (pole)
 *   aimAzimuth  solar: sun azimuth about local +Y in the machine frame (0 = +Z); omit to stow
 *   aimElevation solar: sun elevation above the local horizon, radians (< 0 = night -> stow)
 *   carrying    held item shown on the machine: undefined = kind default while active, null = none, or a kind
 *   stackCount  tile_sinterer: tiles on the rack
 */
export interface ProductionViewState {
  id: number | string;
  kind: ProductionViewKind;
  x: number;
  y: number;
  z: number;
  yaw: number;
  orient?: { x: number; y: number; z: number; w: number } | undefined;
  state: ProductionViewMode;
  progress01: number;
  power01: number;
  aimAzimuth?: number | undefined;
  aimElevation?: number | undefined;
  carrying?: ProductionCargoKind | null | undefined;
  stackCount?: number | undefined;
}

export interface ProductionViewsOptions {
  /** Distance beyond which machine animation runs at 1/3 rate (default 60). */
  readonly nearDistance?: number;
  /** Distance beyond which a machine is hidden (default 500). */
  readonly hideDistance?: number;
}

// ---- adapters (sim -> view) ---------------------------------------------------------------------------------------

/** MachineState (`components-v2.ts`) -> view mode. */
export function machineViewMode(state: string): ProductionViewMode {
  switch (state) {
    case "running":
    case "low_power":
      return "active";
    case "output_full":
      return "blocked";
    case "no_power":
      return "unpowered";
    default:
      return "idle";
  }
}

/** RailSegmentKind -> piece template + length (straight/short/ramp/lift all use the straight template scaled along Z). */
export function railPieceFromSegment(kind: string): RailPieceKind {
  switch (kind) {
    case "fork":
      return "fork";
    case "join":
      return "join";
    case "stop":
      return "stop";
    default:
      return "straight";
  }
}

/** RailItemKind (puck | stack | bale) -> cargo template. */
export function cargoKindFromRailItem(kind: string): ProductionCargoKind {
  return kind === "bale" ? "bale" : kind === "stack" ? "sinter_tile" : "dust_puck";
}

/**
 * Sun direction in the machine's local frame (+Y up, +Z = azimuth 0) -> aim angles. `out` is reused. Below the horizon
 * (`dy <= 0`) yields a negative elevation, which the views read as "stow".
 */
export function solarAimFromDirection(
  dx: number,
  dy: number,
  dz: number,
  out: { azimuth: number; elevation: number } = { azimuth: 0, elevation: 0 },
): { azimuth: number; elevation: number } {
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
  out.azimuth = Math.atan2(dx, dz);
  out.elevation = len > 1e-9 ? Math.asin(dy / len) : 0;
  return out;
}

// ---- internals ----------------------------------------------------------------------------------------------------

const TAU = Math.PI * 2;
const LOD_STRIDE = 3;
const MAX_STACK = 24;
const STACK_PER_COLUMN = 8;
const STACK_TILE_SCALE = 0.4;
const SOLAR_STOW_ELEVATION = Math.PI / 2;
const BLADE_SPREAD = 0.55;
const BLADE_OPEN_SECONDS = 1.5;

const _stackM = new Matrix4();
const _stackQ = new Quaternion();
const _stackP = new Vector3();
const _stackS = new Vector3();

interface Anchor {
  x: number;
  y: number;
  z: number;
}

interface Machine {
  id: number | string;
  kind: ProductionViewKind;
  kit: ProductionKit;
  node: Group;
  seen: number;
  seed: number;
  tick: number;
  acc: number;
  time: number;
  // blends / phases
  pose: number;
  spin: number;
  pulse: number;
  phase: number;
  az: number;
  el: number;
  open: number;
  door: number;
  charge: number;
  placed: boolean;
  lamps: number; // -1 unknown, 0 off, 1 on
  // cached pivots and their rest positions
  press: Object3D | null;
  pusher: Object3D | null;
  ring: Object3D | null;
  probe: Object3D | null;
  drum: Object3D | null;
  doorPivot: Object3D | null;
  yaw: Object3D | null;
  tilt: Object3D | null;
  emitter: Object3D | null;
  blades: Object3D[];
  pressY: number;
  pusherZ: number;
  emitterY: number;
  // held item and rack
  held: Mesh | null;
  heldAnchor: Anchor;
  stack: InstancedMesh | null;
  stackAnchors: Anchor[];
  stackShown: number;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function approach(current: number, target: number, rate: number, dt: number): number {
  return current + (target - current) * Math.min(1, rate * dt);
}

function smooth(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

/** 0..1 ramp of `p` across [a, b]. */
function seg(p: number, a: number, b: number): number {
  return clamp01((p - a) / (b - a));
}

/** Anticipation lift of a press before it drops (fraction of the stroke, upward). */
const PRESS_LIFT = 0.1;
/** Rebound after the slam (fraction of the stroke). */
const PRESS_REBOUND = 0.06;

/**
 * Press stroke over a cycle phase p (0 = up, 1 = fully down; slightly negative = cocked up): a short anticipation lift
 * ending at `drop`, an accelerating (ease-in) slam to the bottom at `hit`, a small rebound, a dwell, and an eased rise from
 * `rise` to `top`. Pure; the strokes read as heavy and deliberate instead of a sine.
 */
export function pressCurve(p: number, drop: number, hit: number, rise: number, top: number): number {
  const cock = drop - (hit - drop) * 0.8;
  if (p < cock) return 0;
  if (p < drop) return -PRESS_LIFT * smooth((p - cock) / (drop - cock));
  if (p < hit) {
    const k = (p - drop) / (hit - drop);
    return -PRESS_LIFT + (1 + PRESS_LIFT) * k * k;
  }
  if (p < rise) {
    const k = (p - hit) / Math.max(1e-6, Math.min(0.08, rise - hit));
    return k < 1 ? 1 - PRESS_REBOUND * Math.sin(Math.PI * k) : 1;
  }
  return 1 - smooth((p - rise) / (top - rise));
}

/** Impact shudder after a slam at `hit` (decaying ring, 0 outside; the machine body jolts with it). */
export function impactShake(p: number, hit: number, cycleSeconds: number): number {
  if (p < hit) return 0;
  const tS = (p - hit) * cycleSeconds;
  if (tS > 0.35) return 0;
  return Math.exp(-tS * 12) * Math.cos(tS * 55);
}

/** Fast-out shove (ease-out) from a to b, then a slower eased return from c to d. */
function shove(p: number, a: number, b: number, c: number, d: number): number {
  const k = seg(p, a, b);
  const out = 1 - (1 - k) * (1 - k) * (1 - k);
  return out - smooth(seg(p, c, d));
}

function wrapPi(a: number): number {
  const r = (a + Math.PI) % TAU;
  return (r < 0 ? r + TAU : r) - Math.PI;
}

function hashId(id: number | string): number {
  if (typeof id === "number") return ((id * 2654435761) >>> 0) / 4294967296;
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

function anchorOf(kit: ProductionKit, name: string): Anchor {
  const a = kit.anchors.get(name);
  return a === undefined ? { x: 0, y: 0, z: 0 } : { x: a.x, y: a.y, z: a.z };
}

/** Cycle length in seconds for the free-run clock, per kind. */
const CYCLE_SECONDS: Readonly<Record<ProductionViewKind, number>> = {
  puck_former: 1.6,
  tile_sinterer: 2.4,
  bead_kiln: 12,
  remote_assay: 2.4,
  field_gate: 1.0,
  sun_sprig: 1,
  sun_fan: 1,
  heliostat: 1,
  night_cell: 1,
  power_pole: 1,
};

/** Visual solar slew limits, radians per second (heliostat 3 deg/s per the animation spec). */
const SOLAR_SLEW: Readonly<Partial<Record<ProductionViewKind, number>>> = {
  sun_sprig: 0.35,
  sun_fan: 0.17,
  heliostat: 0.0524,
};

export class ProductionViews {
  /** Add this to the scene; every active machine, rail, cargo item and overlay is a child. */
  readonly group = new Group();
  /** Settings > Reduce motion: no impact shudder on the presses (the working strokes themselves stay). */
  reducedMotion = false;
  readonly rails = new ProductionRails();
  readonly cargo = new ProductionCargo();
  readonly powerRings = new PowerRadiusRings();
  readonly dustFill = new DustFillOverlay();

  private readonly scenes = new Map<ProductionKitId, Object3D>();
  private readonly pool = new Map<ProductionViewKind, Machine[]>();
  private readonly byId = new Map<number | string, Machine>();
  private readonly active: Machine[] = [];
  private readonly all: Machine[] = [];
  private readonly nearSq: number;
  private readonly hideSq: number;
  private frame = 0;
  private viewerX = 0;
  private viewerY = 0;
  private viewerZ = 0;
  private hasViewer = false;
  private disposed = false;

  constructor(options: ProductionViewsOptions = {}) {
    this.group.name = "production_views";
    const near = options.nearDistance ?? 60;
    const hide = options.hideDistance ?? 500;
    this.nearSq = near * near;
    this.hideSq = hide * hide;
    this.group.add(this.rails.group, this.cargo.group, this.powerRings.group, this.dustFill.group);
  }

  /** Fetches and parses the GLB of each kit once (cached). Resolves the kinds that are ready; a failed kit just stays unavailable. */
  async load(
    kinds: readonly ProductionKitId[] = [...PRODUCTION_MACHINE_KINDS, "glide_rail", "cargo_kit"],
    options: { readonly base?: string; readonly fetchFn?: typeof fetch } = {},
  ): Promise<readonly ProductionKitId[]> {
    const todo = kinds.filter(
      (k) =>
        !this.scenes.has(k) && !(k === "glide_rail" && this.rails.ready) && !(k === "cargo_kit" && this.cargo.ready),
    );
    if (todo.length > 0) {
      try {
        const base = options.base ?? PRODUCTION_KIT_BASE_URL;
        const fetchFn = options.fetchFn ?? fetch;
        const [{ GLTFLoader }, { MeshoptDecoder }, manifest] = await Promise.all([
          import("three/addons/loaders/GLTFLoader.js"),
          import("three/addons/libs/meshopt_decoder.module.js"),
          fetchProductionManifest(base, fetchFn),
        ]);
        await Promise.all(
          todo.map(async (id) => {
            try {
              const entry = manifest.assets[id];
              if (entry === undefined || !/^[\w.-]+\.glb$/.test(entry.file)) throw new Error(`no "${id}" in manifest`);
              const response = await fetchFn(`${base}${entry.file}`);
              if (!response.ok) throw new Error(`${entry.file}: HTTP ${response.status}`);
              const loader = new GLTFLoader();
              loader.setMeshoptDecoder(MeshoptDecoder);
              const gltf = await loader.parseAsync(await response.arrayBuffer(), base);
              if (this.disposed) disposeScene(gltf.scene);
              else this.registerScene(id, gltf.scene);
            } catch (error) {
              console.warn(`[production] ${id} view unavailable`, error);
            }
          }),
        );
      } catch (error) {
        console.warn("[production] production assets unavailable", error);
      }
    }
    return kinds.filter((k) => this.isReady(k));
  }

  /** Supplies an already parsed scene for a kit (tests, or a loader the integrator owns). Ownership transfers here. */
  registerScene(id: ProductionKitId, scene: Object3D): void {
    if (this.disposed) {
      disposeScene(scene);
      return;
    }
    if (id === "glide_rail" || id === "cargo_kit") {
      try {
        const kit = productionKitFromScene(id, scene);
        if (id === "glide_rail") this.rails.setKit(kit);
        else this.cargo.setKit(kit);
      } catch (error) {
        console.warn(`[production] ${id} kit build failed`, error);
      }
      disposeScene(scene);
      return;
    }
    if (!this.scenes.has(id)) this.scenes.set(id, scene);
  }

  /** True when this kit can be shown; otherwise the caller keeps its stand-in. */
  isReady(id: ProductionKitId): boolean {
    if (id === "glide_rail") return this.rails.ready;
    if (id === "cargo_kit") return this.cargo.ready;
    return this.scenes.has(id);
  }

  has(id: number | string): boolean {
    return this.byId.has(id);
  }

  get activeCount(): number {
    return this.active.length;
  }

  /** Camera/viewer position for the update-rate LOD (optional; without it everything animates at full rate). */
  setViewer(x: number, y: number, z: number): void {
    this.viewerX = x;
    this.viewerY = y;
    this.viewerZ = z;
    this.hasViewer = true;
  }

  /**
   * Drives every machine. `states[0..count)` is the full machine set for this frame: ids not present are released to the
   * pool, new ids acquire a pooled (or newly built) kit. Kinds whose asset is not ready are skipped.
   */
  update(states: ArrayLike<ProductionViewState>, dtSeconds: number, count: number = states.length): void {
    if (this.disposed) return;
    const dt = dtSeconds > 0.1 ? 0.1 : dtSeconds > 0 ? dtSeconds : 0;
    this.frame++;
    for (let i = 0; i < count; i++) {
      const s = states[i];
      if (s === undefined) continue;
      let m = this.byId.get(s.id);
      if (m === undefined || m.kind !== s.kind) {
        if (m !== undefined) this.release(m);
        m = this.acquire(s);
        if (m === undefined) continue;
      }
      m.seen = this.frame;
      this.step(m, s, dt);
    }
    for (let i = this.active.length - 1; i >= 0; i--) {
      const m = this.active[i];
      if (m !== undefined && m.seen !== this.frame) this.release(m);
    }
    this.rails.tick(dt, this.cargo.total);
  }

  /** Rewrites the rail instances (see `ProductionRails.set`). */
  setRails(rails: ArrayLike<RailViewState>, count: number = rails.length): void {
    if (!this.disposed) this.rails.set(rails, count);
  }

  /** Rewrites the cargo instances (see `ProductionCargo.set`); call every frame. */
  setCargo(items: ArrayLike<CargoViewState>, count: number = items.length): void {
    if (!this.disposed) this.cargo.set(items, count);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.group.removeFromParent();
    for (const m of this.all) {
      this.dropExtras(m);
      m.node.removeFromParent();
      m.kit.dispose();
    }
    this.all.length = 0;
    this.active.length = 0;
    this.byId.clear();
    this.pool.clear();
    for (const scene of this.scenes.values()) disposeScene(scene);
    this.scenes.clear();
    this.rails.dispose();
    this.cargo.dispose();
    this.powerRings.dispose();
    this.dustFill.dispose();
  }

  // ---- pooling ----

  private acquire(s: ProductionViewState): Machine | undefined {
    let m = this.pool.get(s.kind)?.pop();
    if (m === undefined) {
      const scene = this.scenes.get(s.kind);
      if (scene === undefined) return undefined;
      let kit: ProductionKit;
      try {
        kit = productionKitFromScene(s.kind, scene);
      } catch (error) {
        console.warn(`[production] ${s.kind} kit build failed`, error);
        this.scenes.delete(s.kind);
        return undefined;
      }
      m = this.build(s.id, s.kind, kit);
      this.all.push(m);
    }
    m.id = s.id;
    m.seed = hashId(s.id);
    m.seen = 0;
    m.tick = 0;
    m.acc = 0;
    m.pose = 0;
    m.spin = 0;
    m.pulse = 0;
    m.phase = m.seed;
    m.open = 0;
    m.door = 0;
    m.charge = clamp01(s.power01);
    m.placed = false;
    m.lamps = -1;
    m.stackShown = -1;
    m.node.visible = true;
    this.group.add(m.node);
    this.byId.set(s.id, m);
    this.active.push(m);
    return m;
  }

  private release(m: Machine): void {
    this.byId.delete(m.id);
    const at = this.active.indexOf(m);
    if (at >= 0) {
      const last = this.active.pop();
      if (last !== undefined && last !== m) this.active[at] = last;
    }
    m.node.visible = false;
    m.node.removeFromParent();
    let free = this.pool.get(m.kind);
    if (free === undefined) {
      free = [];
      this.pool.set(m.kind, free);
    }
    free.push(m);
  }

  private dropExtras(m: Machine): void {
    if (m.held !== null) {
      m.held.removeFromParent();
      m.held = null;
    }
    if (m.stack !== null) {
      m.stack.removeFromParent();
      m.stack.dispose();
      m.stack = null;
    }
  }

  private build(id: number | string, kind: ProductionViewKind, kit: ProductionKit): Machine {
    const node = new Group();
    node.name = `production_${kind}`;
    node.add(kit.root);
    const n = (name: string): Object3D | null => kit.nodes.get(name) ?? null;
    const blades = kit.instanced["blade"];
    const press = n("press_pivot");
    const pusher = n("pusher_pivot");
    const emitter = n("emitter_pivot");
    const heldAnchor =
      kind === "puck_former"
        ? anchorOf(kit, "puck_anchor")
        : kind === "tile_sinterer"
          ? anchorOf(kit, "die_anchor")
          : anchorOf(kit, "tray_anchor");
    const stackAnchors: Anchor[] = [];
    if (kind === "tile_sinterer") for (let i = 0; i < 3; i++) stackAnchors.push(anchorOf(kit, `stack_anchor_${i}`));
    return {
      id,
      kind,
      kit,
      node,
      seen: 0,
      seed: 0,
      tick: 0,
      acc: 0,
      time: 0,
      pose: 0,
      spin: 0,
      pulse: 0,
      phase: 0,
      az: 0,
      el: SOLAR_STOW_ELEVATION,
      open: 0,
      door: 0,
      charge: 0,
      placed: false,
      lamps: -1,
      press,
      pusher,
      ring: n("ring_pivot"),
      probe: n("probe_pivot"),
      drum: n("drum_pivot"),
      doorPivot: n("door_pivot"),
      yaw: n("yaw_pivot"),
      tilt: n("tilt_pivot"),
      emitter,
      blades: blades === undefined ? [] : [...blades],
      pressY: press === null ? 0 : press.position.y,
      pusherZ: pusher === null ? 0 : pusher.position.z,
      emitterY: emitter === null ? 0 : emitter.position.y,
      held: null,
      heldAnchor,
      stack: null,
      stackAnchors,
      stackShown: -1,
    };
  }

  /** Builds the held-item mesh / tile rack once the cargo kit is available. */
  private ensureExtras(m: Machine): void {
    const kit = this.cargo.cargoKit;
    if (kit === null) return;
    if (m.held === null && (m.kind === "puck_former" || m.kind === "tile_sinterer" || m.kind === "bead_kiln")) {
      const t = kit.templates.get(
        m.kind === "puck_former" ? "dust_puck" : m.kind === "tile_sinterer" ? "sinter_tile" : "bead_sack",
      );
      if (t !== undefined) {
        const mesh = new Mesh(t.geometry, t.material);
        mesh.name = "held_item";
        mesh.castShadow = false;
        mesh.visible = false;
        if (m.kind === "tile_sinterer") mesh.scale.setScalar(0.9);
        m.kit.root.add(mesh);
        m.held = mesh;
      }
    }
    if (m.stack === null && m.kind === "tile_sinterer") {
      const t = kit.templates.get("sinter_tile");
      if (t !== undefined) {
        const mesh = new InstancedMesh(t.geometry, t.material, MAX_STACK);
        mesh.name = "tile_rack";
        mesh.frustumCulled = false;
        mesh.castShadow = false;
        mesh.count = 0;
        mesh.visible = false;
        m.kit.root.add(mesh);
        m.stack = mesh;
        m.stackShown = -1;
      }
    }
  }

  // ---- per-machine step ----

  private step(m: Machine, s: ProductionViewState, dt: number): void {
    const node = m.node;
    node.position.set(s.x, s.y, s.z);
    const q = s.orient;
    if (q !== undefined) node.quaternion.set(q.x, q.y, q.z, q.w);
    else node.rotation.set(0, s.yaw, 0);

    m.acc += dt;
    m.tick++;
    if (this.hasViewer) {
      const dx = s.x - this.viewerX;
      const dy = s.y - this.viewerY;
      const dz = s.z - this.viewerZ;
      const dsq = dx * dx + dy * dy + dz * dz;
      if (dsq > this.hideSq) {
        node.visible = false;
        return;
      }
      node.visible = true;
      if (dsq > this.nearSq && m.tick % LOD_STRIDE !== 0 && m.placed) return;
    } else node.visible = true;

    const adt = m.acc;
    m.acc = 0;
    m.time += adt;
    if (m.held === null || (m.kind === "tile_sinterer" && m.stack === null)) this.ensureExtras(m);

    const mode = s.state;
    const active = mode === "active";
    const powered = mode !== "unpowered";
    m.pose = approach(m.pose, active ? 1 : 0, 8, adt);
    this.applyLamps(m, mode);

    // Cycle phase: sim progress, or the free-run clock while active when progress is negative.
    let p: number;
    if (s.progress01 >= 0) p = clamp01(s.progress01);
    else {
      if (active) m.phase = (m.phase + adt / CYCLE_SECONDS[m.kind]) % 1;
      p = m.phase;
    }

    switch (m.kind) {
      case "puck_former":
        this.animPuckFormer(m, s, p);
        break;
      case "tile_sinterer":
        this.animSinterer(m, s, p, powered);
        break;
      case "bead_kiln":
        this.animKiln(m, s, p, adt, active, powered);
        break;
      case "remote_assay":
        this.animAssay(m, p, active, powered);
        break;
      case "field_gate":
        this.animGate(m, p, adt, active, powered);
        break;
      case "power_pole":
        this.animPole(m, s, adt, active, powered);
        break;
      case "night_cell":
        m.charge = approach(m.charge, clamp01(s.power01), 2.5, adt);
        m.kit.setCharge(m.charge);
        break;
      case "sun_sprig":
      case "heliostat":
      case "sun_fan":
        this.animSolar(m, s, adt);
        break;
    }
    m.placed = true;
  }

  private applyLamps(m: Machine, mode: ProductionViewMode): void {
    // Blocked blinks (about 3 Hz), unpowered is dark, otherwise steady.
    const on = mode === "unpowered" ? 0 : mode === "blocked" ? (Math.sin(m.time * 19) > 0 ? 1 : 0) : 1;
    if (on !== m.lamps) {
      m.lamps = on;
      m.kit.setLamps(on === 1);
    }
  }

  private animPuckFormer(m: Machine, s: ProductionViewState, p: number): void {
    const pose = m.pose;
    // Press cocks up, slams 0.2 m (translate -Y) with a rebound, dwells, rises; the pusher shoves 0.5 m (+Z) fast and
    // retracts slower. The body shudders on the slam.
    const down = pressCurve(p, 0.14, 0.3, 0.52, 0.72);
    const push = shove(p, 0.76, 0.86, 0.9, 1);
    if (m.press !== null) m.press.position.y = m.pressY - 0.2 * down * pose;
    if (m.pusher !== null) m.pusher.position.z = m.pusherZ + 0.5 * push * pose;
    m.kit.root.position.y = this.reducedMotion ? 0 : -0.012 * pose * impactShake(p, 0.3, CYCLE_SECONDS[m.kind]);
    const held = m.held;
    if (held !== null) {
      const show = this.heldVisible(s, "dust_puck", m.pose > 0.5 && p < 0.92);
      held.visible = show;
      if (show) held.position.set(m.heldAnchor.x, m.heldAnchor.y, m.heldAnchor.z + 0.5 * push);
    }
  }

  private animSinterer(m: Machine, s: ProductionViewState, p: number, powered: boolean): void {
    const pose = m.pose;
    const down = pressCurve(p, 0.18, 0.36, 0.55, 0.8);
    if (m.press !== null) m.press.position.y = m.pressY - 0.35 * down * pose;
    m.kit.root.position.y = this.reducedMotion ? 0 : -0.015 * pose * impactShake(p, 0.36, CYCLE_SECONDS[m.kind]);
    const dn = down > 0 ? down : 0;
    const fire = powered ? 0.35 + 0.45 * pose + 1.1 * dn * pose : 0.05;
    m.kit.setFire(fire * (1 + 0.08 * Math.sin(m.time * 23 + m.seed * TAU)));
    const held = m.held;
    if (held !== null) {
      const show = this.heldVisible(s, "sinter_tile", m.pose > 0.5 && p > 0.04 && p < 0.9);
      held.visible = show;
      if (show) held.position.set(m.heldAnchor.x, m.heldAnchor.y, m.heldAnchor.z);
    }
    this.updateStack(m, s.stackCount === undefined ? 0 : s.stackCount);
  }

  private updateStack(m: Machine, count: number): void {
    const stack = m.stack;
    if (stack === null) return;
    const n = count < 0 ? 0 : count > MAX_STACK ? MAX_STACK : Math.floor(count);
    if (n === m.stackShown) return;
    m.stackShown = n;
    const cols = m.stackAnchors.length;
    if (cols === 0) return;
    _stackQ.identity();
    _stackS.set(STACK_TILE_SCALE, 1, STACK_TILE_SCALE);
    for (let i = 0; i < n; i++) {
      const a = m.stackAnchors[i % cols];
      if (a === undefined) continue;
      const level = Math.floor(i / cols);
      if (level >= STACK_PER_COLUMN) break;
      _stackM.compose(_stackP.set(a.x, a.y + level * 0.06, a.z), _stackQ, _stackS);
      stack.setMatrixAt(i, _stackM);
    }
    stack.count = n;
    stack.visible = n > 0;
    stack.instanceMatrix.needsUpdate = true;
  }

  private animKiln(m: Machine, s: ProductionViewState, p: number, dt: number, active: boolean, powered: boolean): void {
    // Drum 5 rpm with a ~2 s ramp.
    m.spin = approach(m.spin, active ? 0.5236 : 0, 1.5, dt);
    if (m.drum !== null) m.drum.rotation.z += m.spin * dt;
    // Door swings outward (+Y rotation, hinge on +X) to unload at the end of the batch; ajar while blocked.
    const unload = active ? smooth(seg(p, 0.9, 0.96)) - smooth(seg(p, 0.985, 1)) : 0;
    const target = s.state === "blocked" ? 0.4 : unload;
    m.door = approach(m.door, target, 7, dt);
    if (m.doorPivot !== null) m.doorPivot.rotation.y = 1.2 * m.door;
    const flicker = 1 + 0.15 * Math.sin(m.time * 17 + m.seed * TAU) + 0.1 * Math.sin(m.time * 29);
    const fire = !powered ? 0.04 : active ? 0.9 * flicker + 0.5 * m.door : 0.3;
    m.kit.setFire(fire);
    const held = m.held;
    if (held !== null) {
      const show = this.heldVisible(s, "bead_sack", false);
      held.visible = show;
      if (show) held.position.set(m.heldAnchor.x, m.heldAnchor.y, m.heldAnchor.z);
    }
  }

  private animAssay(m: Machine, p: number, active: boolean, powered: boolean): void {
    if (m.probe !== null) m.probe.rotation.y = 0.9 * Math.sin(p * TAU * 2) * m.pose;
    const flicker = 0.5 + 0.5 * Math.sin(m.time * 13 + m.seed * TAU) * Math.sin(m.time * 5);
    m.kit.setScreen(!powered ? 0 : active ? 0.9 + 0.4 * flicker : 0.45);
  }

  private animGate(m: Machine, p: number, dt: number, active: boolean, powered: boolean): void {
    m.pulse = approach(m.pulse, active ? Math.sin(Math.PI * p) : 0, 14, dt);
    const ring = m.ring;
    if (ring !== null) {
      if (powered) ring.rotation.z += (0.4 + 2.2 * m.pulse) * dt;
      ring.scale.setScalar(1 + 0.08 * m.pulse);
    }
    m.kit.setGlow(powered ? 0.6 + 1.4 * m.pulse : 0.08);
  }

  private animPole(m: Machine, s: ProductionViewState, dt: number, active: boolean, powered: boolean): void {
    m.pulse = approach(m.pulse, active ? 1 : 0, 5, dt);
    const e = m.emitter;
    if (e !== null) {
      e.rotation.y += (powered ? 0.7 + 2.2 * m.pulse : 0.05) * dt;
      e.position.y = m.emitterY + 0.04 * Math.sin(m.time * 1.7 + m.seed * TAU);
      e.scale.setScalar(1 + 0.05 * m.pulse * Math.sin(m.time * 6));
    }
    const load = clamp01(s.power01);
    m.kit.setGlow(powered ? 0.5 + 0.9 * load + 0.4 * m.pulse * (0.5 + 0.5 * Math.sin(m.time * 6)) : 0.08);
  }

  private animSolar(m: Machine, s: ProductionViewState, dt: number): void {
    const slew = SOLAR_SLEW[m.kind] ?? 0.2;
    const sunUp = s.aimAzimuth !== undefined && s.aimElevation !== undefined && s.aimElevation >= 0;
    let targetAz = m.az;
    let targetEl = SOLAR_STOW_ELEVATION;
    if (sunUp) {
      targetAz = s.aimAzimuth ?? 0;
      targetEl = Math.min(SOLAR_STOW_ELEVATION, s.aimElevation ?? 0);
    }
    if (!m.placed) {
      // First frame after placement: tracking starts at the target (no sweep from the pool's last pose); the fan still opens.
      m.az = targetAz;
      m.el = targetEl;
    } else {
      const maxStep = slew * dt;
      const da = wrapPi(targetAz - m.az);
      m.az = wrapPi(m.az + (da > maxStep ? maxStep : da < -maxStep ? -maxStep : da));
      const de = targetEl - m.el;
      m.el += de > maxStep ? maxStep : de < -maxStep ? -maxStep : de;
    }
    // Tracking convention: panels face +Z at zero tilt; yaw = azimuth, tilt.x = -elevation.
    if (m.yaw !== null) m.yaw.rotation.y = m.az;
    if (m.tilt !== null) m.tilt.rotation.x = -m.el;
    if (m.kind === "sun_fan") {
      // Blades open over 1.5 s after placement; a blocked fan stows closed.
      const target = s.state === "blocked" ? 0 : 1;
      const step = dt / BLADE_OPEN_SECONDS;
      m.open = m.open < target ? Math.min(target, m.open + step) : Math.max(target, m.open - step);
      const spread = BLADE_SPREAD * smooth(m.open);
      for (let k = 0; k < m.blades.length; k++) {
        const b = m.blades[k];
        if (b !== undefined) b.rotation.z = (k - 2) * spread;
      }
    }
  }

  private heldVisible(s: ProductionViewState, kind: ProductionCargoKind, byDefault: boolean): boolean {
    const c = s.carrying;
    if (c === null) return false;
    if (c === undefined) return byDefault;
    return c === kind;
  }
}

function disposeScene(scene: Object3D): void {
  scene.traverse((node) => {
    const m = node as { material?: { dispose(): void } | { dispose(): void }[]; geometry?: { dispose(): void } };
    if (Array.isArray(m.material)) for (const mat of m.material) mat.dispose();
    else m.material?.dispose();
    m.geometry?.dispose();
  });
}
