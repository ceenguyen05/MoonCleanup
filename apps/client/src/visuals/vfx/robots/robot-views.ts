// Robot view layer: pooled per-robot visuals on top of the robot kits (`./robot-kits.ts`). Pure consumer: the integrator
// fills a `RobotViewState` array from sim readouts / interpolated snapshots each frame and calls `RobotViews.update`; nothing
// here touches sim state. Pivots are driven procedurally (no skinning): bird gait (hips + knees) scaled by speed, head bob /
// peck, beak sweep; albatross wing flap, landing legs and claws; roost pad ripple; nest bowl pulse; bale chute rollers, flap
// and a sliding bale. Kits are built once per kind from a cached parsed GLB scene (one fetch + parse per kind, however many
// robots) and recycled through a free list when a robot id disappears from the state array. No per-frame allocation: the
// update loop only mutates pooled objects; the id lookup is a Map get and the sweep is an indexed array walk.
//
// Update-rate LOD: robots farther than `nearDistance` (default 45 m) from the viewer (`setViewer`) animate every third
// frame (with the accumulated dt); their transform still follows every frame. Far-hidden robots (`hideDistance`) are
// invisible and skip animation entirely.
//
// Game frame: +Z forward, +Y up. Robot placement: `pos` is the ground point under the robot; orientation is `orient`
// (quaternion, e.g. surface-frame * yaw) when given, otherwise a pure Y rotation by `yaw`.

import { BoxGeometry, Group, Mesh, MeshStandardNodeMaterial, type Object3D } from "three/webgpu";
import {
  ROBOT_KIT_IDS,
  ROBOT_STATE_LIGHTS,
  fetchRobotManifest,
  robotKitFromScene,
  stateLightIntensity,
  type RobotKit,
  type RobotKitId,
  type RobotState,
} from "./robot-kits";

export type RobotViewKind = RobotKitId;
export type RobotViewMode = "idle" | "working" | "charging" | "full" | "blocked";

/**
 * Per-robot input row. Integrator mapping (sim readout -> field):
 *   id         stable robot entity id (number or string); a missing id next frame releases its view to the pool
 *   kind       "sandpiper" | "plover" | "albatross" | "roost" | "nest" | "bale_chute"
 *   x, y, z    ground point under the robot, world space (already interpolated with frame.alpha)
 *   yaw        heading about local up in radians (used when `orient` is absent)
 *   orient     optional quaternion {x,y,z,w} (surface frame * yaw); preferred on the moon sphere
 *   speed      ground speed m/s (sim velocity magnitude; 0 for static machines)
 *   state      idle | working | charging | full | blocked
 *   fill01     crop (birds) / bale heap (nest) fill, 0..1
 *   baleVisible albatross: carrying a bale; bale_chute: a bale is moving through the chute
 *   lampsOn    state-light master (false = lens dark)
 *   flying     albatross only: airborne (wings flap, landing legs retract)
 *   altitude   albatross only: metres above the ground point while flying
 */
export interface RobotViewState {
  id: number | string;
  kind: RobotViewKind;
  x: number;
  y: number;
  z: number;
  yaw: number;
  orient?: { x: number; y: number; z: number; w: number } | undefined;
  speed: number;
  state: RobotViewMode;
  fill01: number;
  baleVisible: boolean;
  lampsOn: boolean;
  flying?: boolean | undefined;
  altitude?: number | undefined;
}

export interface RobotViewsOptions {
  /** Distance beyond which animation runs at 1/3 rate (default 45). */
  readonly nearDistance?: number;
  /** Distance beyond which a robot is hidden (default 400). */
  readonly hideDistance?: number;
}

const TAU = Math.PI * 2;
const LOD_STRIDE = 3;

interface Instance {
  id: number | string;
  kind: RobotKitId;
  kit: RobotKit;
  node: Group;
  seen: number;
  seed: number;
  tick: number;
  acc: number;
  time: number;
  // blends / phases
  phase: number;
  amp: number;
  work: number;
  flyBlend: number;
  flap: number;
  alt: number;
  chargeBlend: number;
  baleT: number;
  // M4-24 idle / working layer: state blends, head spring, glance scheduler, peck phase, wing ruffle.
  fullBlend: number;
  blockBlend: number;
  headYaw: number;
  headYawV: number;
  headPitch: number;
  headPitchV: number;
  headTilt: number;
  scanYaw: number;
  scanPitch: number;
  scanTilt: number;
  scanIn: number;
  scanN: number;
  peck: number;
  ruffle: number;
  /**
   * Event jolts (heave m, pitch rad, with velocities) on an under-damped spring: brace on starting work, settle shake
   * after it, heft on a bale pickup, unload pop and settle after a drop. Plus the edge memory that fires them.
   */
  joltY: number;
  joltYV: number;
  joltP: number;
  joltPV: number;
  clawOpen: number;
  lastBale: boolean;
  lastWorking: boolean;
  stateKey: number;
  stateStart: number;
  lampsApplied: boolean;
  // cached pivots
  head: Object3D | null;
  beaks: Object3D[];
  thighs: Object3D[];
  knees: Object3D[];
  wingsIn: Object3D[];
  wingsOut: Object3D[];
  wingSide: number[];
  landLegs: Object3D[];
  claws: Object3D[];
  clawSide: number[];
  pads: Object3D[];
  padBaseY: number[];
  rollers: Object3D[];
  flapPivot: Object3D | null;
  bowl: Object3D | null;
  bale: Mesh | null;
  intakeX: number;
  intakeY: number;
  intakeZ: number;
  outX: number;
  outY: number;
  outZ: number;
}

function pivots(kit: RobotKit, key: string): Object3D[] {
  const list = kit.instanced[key];
  return list === undefined ? [] : [...list];
}

function sideOf(o: Object3D): number {
  return o.position.x >= 0 ? 1 : -1;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function approach(current: number, target: number, rate: number, dt: number): number {
  return current + (target - current) * Math.min(1, rate * dt);
}

function hashId(id: number | string): number {
  if (typeof id === "number") return ((id * 2654435761) >>> 0) / 4294967296;
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

function lightState(kind: RobotKitId, mode: RobotViewMode, flying: boolean): RobotState {
  if (mode === "blocked") return "grounded";
  if (mode === "charging") return "molting";
  if (mode === "full") return kind === "roost" || kind === "nest" ? "roostBrimming" : "cropFull";
  if (kind === "albatross" && flying) return "flying";
  if (mode === "working") return kind === "roost" ? "inbound" : "foraging";
  return "resting";
}

const LIGHT_STATE_INDEX: Readonly<Record<RobotState, number>> = {
  foraging: 0,
  flying: 1,
  inbound: 2,
  molting: 3,
  resting: 4,
  cropFull: 5,
  roostBrimming: 6,
  patchPickedClean: 7,
  grounded: 8,
};

export class RobotViews {
  /** Settings > Reduce motion: no idle breath, glances, weight shift, ruffles or roost wave (work loops stay). */
  reducedMotion = false;
  /** Add this to the scene (or a robots root); every active robot is a child. */
  readonly group = new Group();

  private readonly scenes = new Map<RobotKitId, Object3D>();
  private readonly pool = new Map<RobotKitId, Instance[]>();
  private readonly byId = new Map<number | string, Instance>();
  private readonly active: Instance[] = [];
  private readonly all: Instance[] = [];
  private readonly baleGeometry = new BoxGeometry(1, 0.7, 0.7);
  private readonly baleMaterial = new MeshStandardNodeMaterial({ color: 0xc9b178, roughness: 0.9, metalness: 0 });
  private readonly nearSq: number;
  private readonly hideSq: number;
  private frame = 0;
  private viewerX = 0;
  private viewerY = 0;
  private viewerZ = 0;
  private hasViewer = false;
  private disposed = false;

  constructor(options: RobotViewsOptions = {}) {
    this.group.name = "robot_views";
    const near = options.nearDistance ?? 45;
    const hide = options.hideDistance ?? 400;
    this.nearSq = near * near;
    this.hideSq = hide * hide;
  }

  /** Fetches and parses the GLB of each kind once (cached). Resolves the kinds that are ready; a failed kind just stays unavailable. */
  async load(
    kinds: readonly RobotKitId[] = ROBOT_KIT_IDS,
    options: { readonly base?: string; readonly fetchFn?: typeof fetch } = {},
  ): Promise<readonly RobotKitId[]> {
    const todo = kinds.filter((k) => !this.scenes.has(k));
    if (todo.length > 0) {
      try {
        const [{ GLTFLoader }, { MeshoptDecoder }, manifest] = await Promise.all([
          import("three/addons/loaders/GLTFLoader.js"),
          import("three/addons/libs/meshopt_decoder.module.js"),
          fetchRobotManifest(options.base, options.fetchFn),
        ]);
        const base = options.base ?? "/assets/robots/";
        const fetchFn = options.fetchFn ?? fetch;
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
              else this.scenes.set(id, gltf.scene);
            } catch (error) {
              console.warn(`[robots] ${id} view unavailable`, error);
            }
          }),
        );
      } catch (error) {
        console.warn("[robots] robot assets unavailable", error);
      }
    }
    return kinds.filter((k) => this.scenes.has(k));
  }

  /** Supplies an already parsed scene for a kind (tests, or a loader the integrator owns). Ownership transfers here. */
  registerScene(kind: RobotKitId, scene: Object3D): void {
    if (!this.scenes.has(kind)) this.scenes.set(kind, scene);
  }

  /** True when robots of this kind can be shown; otherwise the caller keeps its stand-in for that kind. */
  isReady(kind: RobotKitId): boolean {
    return this.scenes.has(kind);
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
   * Drives every robot. `states[0..count)` is the full robot set for this frame: ids not present are released to the pool,
   * new ids acquire a pooled (or newly built) kit. Kinds whose asset is not ready are skipped.
   */
  update(states: ArrayLike<RobotViewState>, dtSeconds: number, count: number = states.length): void {
    if (this.disposed) return;
    const dt = dtSeconds > 0.1 ? 0.1 : dtSeconds > 0 ? dtSeconds : 0;
    this.frame++;
    for (let i = 0; i < count; i++) {
      const s = states[i];
      if (s === undefined) continue;
      let inst = this.byId.get(s.id);
      if (inst === undefined || inst.kind !== s.kind) {
        if (inst !== undefined) this.release(inst);
        inst = this.acquire(s);
        if (inst === undefined) continue;
      }
      inst.seen = this.frame;
      this.step(inst, s, dt);
    }
    for (let i = this.active.length - 1; i >= 0; i--) {
      const inst = this.active[i];
      if (inst !== undefined && inst.seen !== this.frame) this.release(inst);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.group.removeFromParent();
    for (const inst of this.all) {
      inst.node.removeFromParent();
      inst.kit.dispose();
    }
    this.all.length = 0;
    this.active.length = 0;
    this.byId.clear();
    this.pool.clear();
    for (const scene of this.scenes.values()) disposeScene(scene);
    this.scenes.clear();
    this.baleGeometry.dispose();
    this.baleMaterial.dispose();
  }

  // ---- pooling ----

  private acquire(s: RobotViewState): Instance | undefined {
    const free = this.pool.get(s.kind);
    let inst = free?.pop();
    if (inst === undefined) {
      const scene = this.scenes.get(s.kind);
      if (scene === undefined) return undefined;
      let kit: RobotKit;
      try {
        kit = robotKitFromScene(s.kind, scene);
      } catch (error) {
        console.warn(`[robots] ${s.kind} kit build failed`, error);
        this.scenes.delete(s.kind);
        return undefined;
      }
      inst = this.build(s.id, s.kind, kit);
      this.all.push(inst);
    }
    inst.id = s.id;
    inst.seed = hashId(s.id);
    inst.seen = 0;
    inst.tick = 0;
    inst.acc = 0;
    inst.phase = inst.seed * TAU;
    inst.amp = 0;
    inst.work = 0;
    inst.flyBlend = s.flying === true ? 1 : 0;
    inst.flap = inst.seed * TAU;
    inst.alt = s.flying === true ? (s.altitude ?? 0) : 0;
    inst.chargeBlend = 0;
    inst.baleT = inst.seed;
    resetIdleLayer(inst);
    // Edge memory starts from the first observed state: a robot appearing mid-task does not jolt.
    inst.lastWorking = s.state === "working";
    inst.lastBale = s.baleVisible;
    inst.stateKey = -1;
    inst.stateStart = inst.time;
    inst.lampsApplied = true;
    inst.node.visible = true;
    this.group.add(inst.node);
    this.byId.set(s.id, inst);
    this.active.push(inst);
    return inst;
  }

  private release(inst: Instance): void {
    this.byId.delete(inst.id);
    const at = this.active.indexOf(inst);
    if (at >= 0) {
      const last = this.active.pop();
      if (last !== undefined && last !== inst) this.active[at] = last;
    }
    inst.node.visible = false;
    inst.node.removeFromParent();
    let free = this.pool.get(inst.kind);
    if (free === undefined) {
      free = [];
      this.pool.set(inst.kind, free);
    }
    free.push(inst);
  }

  private build(id: number | string, kind: RobotKitId, kit: RobotKit): Instance {
    const node = new Group();
    node.name = `robot_${kind}`;
    node.add(kit.root);
    const inst: Instance = {
      id,
      kind,
      kit,
      node,
      seen: 0,
      seed: 0,
      tick: 0,
      acc: 0,
      time: 0,
      phase: 0,
      amp: 0,
      work: 0,
      flyBlend: 0,
      flap: 0,
      alt: 0,
      chargeBlend: 0,
      baleT: 0,
      fullBlend: 0,
      blockBlend: 0,
      headYaw: 0,
      headYawV: 0,
      headPitch: 0,
      headPitchV: 0,
      headTilt: 0,
      scanYaw: 0,
      scanPitch: 0,
      scanTilt: 0,
      scanIn: 0,
      scanN: 0,
      peck: 0,
      ruffle: 0,
      joltY: 0,
      joltYV: 0,
      joltP: 0,
      joltPV: 0,
      clawOpen: 0,
      lastBale: false,
      lastWorking: false,
      stateKey: -1,
      stateStart: 0,
      lampsApplied: true,
      head: kit.nodes.get("head_pivot") ?? null,
      beaks: [],
      thighs: pivots(kit, "thigh"),
      knees: pivots(kit, "shin"),
      wingsIn: pivots(kit, "wing_inner"),
      wingsOut: pivots(kit, "wing_outer"),
      wingSide: [],
      landLegs: pivots(kit, "landing_leg"),
      claws: pivots(kit, "claw"),
      clawSide: [],
      pads: pivots(kit, "pad"),
      padBaseY: [],
      rollers: pivots(kit, "roller"),
      flapPivot: kit.nodes.get("flap_pivot") ?? null,
      bowl: kit.nodes.get("bowl") ?? null,
      bale: null,
      intakeX: 0,
      intakeY: 0,
      intakeZ: 0,
      outX: 0,
      outY: 0,
      outZ: 0,
    };
    if (kind === "sandpiper") {
      const beak = kit.nodes.get("beak_pivot");
      if (beak !== undefined) inst.beaks.push(beak);
    } else if (kind === "plover") {
      inst.beaks = pivots(kit, "beak");
    }
    for (const w of inst.wingsIn) inst.wingSide.push(sideOf(w));
    for (const w of inst.wingsOut) if (inst.wingSide.length < inst.wingsOut.length) inst.wingSide.push(sideOf(w));
    for (const c of inst.claws) inst.clawSide.push(sideOf(c));
    for (const p of inst.pads) inst.padBaseY.push(p.position.y);
    if (kind === "bale_chute") {
      const intake = kit.nodes.get("intake_anchor");
      const out = kit.nodes.get("output_anchor");
      if (intake !== undefined && out !== undefined) {
        inst.intakeX = intake.position.x;
        inst.intakeY = intake.position.y;
        inst.intakeZ = intake.position.z;
        inst.outX = out.position.x;
        inst.outY = out.position.y;
        inst.outZ = out.position.z;
        const dx = inst.outX - inst.intakeX;
        const dy = inst.outY - inst.intakeY;
        const dz = inst.outZ - inst.intakeZ;
        const size = Math.max(0.2, Math.sqrt(dx * dx + dy * dy + dz * dz) * 0.35);
        const bale = new Mesh(this.baleGeometry, this.baleMaterial);
        bale.name = "chute_bale";
        bale.scale.setScalar(size);
        bale.castShadow = true;
        bale.visible = false;
        kit.root.add(bale);
        inst.bale = bale;
      }
    }
    return inst;
  }

  // ---- per-robot step ----

  private step(inst: Instance, s: RobotViewState, dt: number): void {
    const node = inst.node;
    node.position.set(s.x, s.y, s.z);
    const q = s.orient;
    if (q !== undefined) node.quaternion.set(q.x, q.y, q.z, q.w);
    else node.rotation.set(0, s.yaw, 0);

    inst.acc += dt;
    inst.tick++;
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
      if (dsq > this.nearSq && inst.tick % LOD_STRIDE !== 0) return;
    } else node.visible = true;

    const adt = inst.acc;
    inst.acc = 0;
    inst.time += adt;
    const flying = s.flying === true;

    // State light.
    const key = LIGHT_STATE_INDEX[lightState(inst.kind, s.state, flying)];
    if (key !== inst.stateKey) {
      inst.stateKey = key;
      inst.stateStart = inst.time;
    }
    this.applyLight(inst, s, key);

    inst.kit.setFill(s.fill01);
    if (inst.kind === "albatross") inst.kit.setBaleVisible(s.baleVisible);

    const working = s.state === "working";
    inst.work = approach(inst.work, working ? 1 : 0, 8, adt);
    inst.chargeBlend = approach(inst.chargeBlend, s.state === "charging" ? 1 : 0, 6, adt);
    inst.fullBlend = approach(inst.fullBlend, s.state === "full" ? 1 : 0, 4, adt);
    inst.blockBlend = approach(inst.blockBlend, s.state === "blocked" ? 1 : 0, 6, adt);

    switch (inst.kind) {
      case "sandpiper":
      case "plover":
        this.animBird(inst, s, adt);
        break;
      case "albatross":
        this.animAlbatross(inst, s, adt, flying);
        break;
      case "roost":
        this.animRoost(inst, s);
        break;
      case "nest":
        this.animNest(inst, s);
        break;
      case "bale_chute":
        this.animChute(inst, s, adt);
        break;
    }
  }

  private applyLight(inst: Instance, s: RobotViewState, key: number): void {
    if (!s.lampsOn) {
      if (inst.lampsApplied) {
        inst.kit.setLamps(false);
        inst.lampsApplied = false;
      }
      return;
    }
    inst.lampsApplied = true;
    const spec = STATE_SPECS[key];
    if (spec === undefined) return;
    inst.kit.setStateLight(spec.color, stateLightIntensity(spec.pattern, inst.time - inst.stateStart));
  }

  private animBird(inst: Instance, s: RobotViewState, dt: number): void {
    const speed = s.speed > 8 ? 8 : s.speed;
    const target = speed > 0.05 ? clamp01(speed / 3) : 0;
    inst.amp = approach(inst.amp, target, 10, dt);
    inst.phase += dt * (speed * 2.6 + 0.4 * inst.amp);
    const amp = inst.amp;
    const p = inst.phase;
    const t = inst.time;
    const work = inst.work;
    const charge = inst.chargeBlend;
    const full = inst.fullBlend;
    const block = inst.blockBlend;
    // Idle weight: standing still, not working, not docked. Drives the breath, weight shift and glance layer.
    const calm = this.reducedMotion ? 0 : 1;
    const idle = calm * (1 - amp) * (1 - work) * (1 - charge);
    // Working loop: anticipation lift, fast strike, scrub hold, eased recovery (one peck per cycle).
    inst.peck = (inst.peck + dt * (1.5 + 0.3 * inst.seed)) % 1;
    const peckHead = work * peckCurve(inst.peck);
    const strike = peckHead > 0 ? peckHead : 0;
    const scrub = inst.peck > 0.32 && inst.peck < 0.62 ? 1 : 0;
    // Crouch: docked birds settle low; working birds dip the body with each strike.
    const crouch = charge * 0.7 + work * 0.25 + 0.35 * strike;
    // Edges: starting work braces (squat, nose down) before the first strike lands; stopping straightens up and settles.
    const workingNow = s.state === "working";
    if (workingNow !== inst.lastWorking) {
      inst.lastWorking = workingNow;
      if (calm > 0) {
        if (workingNow) {
          inst.joltYV -= 0.32;
          inst.joltPV += 1.6;
        } else {
          inst.joltYV += 0.22;
          inst.joltPV -= 1.2;
        }
      }
    }
    stepJolt(inst, dt);
    // Legs: hips swing, knees flex in the swing half; alternate legs half a cycle apart; crouch folds both.
    for (let i = 0; i < inst.thighs.length; i++) {
      const lp = p + i * Math.PI;
      const hip = inst.thighs[i];
      const knee = inst.knees[i];
      const sn = Math.sin(lp);
      if (hip !== undefined) hip.rotation.x = 0.55 * amp * sn - 0.3 * crouch;
      if (knee !== undefined) knee.rotation.x = amp * (0.15 + 0.7 * (sn < 0 ? -sn : 0)) + 0.6 * crouch;
    }
    // Breath: slow while docked, quick and deep when brimming or blocked, faint otherwise; plus an idle weight shift.
    const breathRate = 1.7 - 0.8 * charge + 1.1 * (full > block ? full : block);
    const breathAmp = calm * (0.006 + 0.006 * full + 0.004 * charge);
    const breathe = breathAmp * Math.sin(t * breathRate + inst.seed * TAU);
    const root = inst.kit.root;
    root.position.y = 0.025 * amp * Math.abs(Math.sin(p)) + breathe - 0.045 * crouch + inst.joltY;
    root.rotation.x = 0.04 * amp + 0.12 * strike - 0.05 * full + inst.joltP;
    root.rotation.z = 0.025 * idle * Math.sin(t * 0.45 + inst.seed * 7) + 0.04 * block * Math.sin(t * 9);

    const head = inst.head;
    if (head !== null) {
      // Glance scheduler: idle birds snap their sensor head to a new look target every 1.2..3.6 s and hold it.
      inst.scanIn -= dt;
      if (inst.scanIn <= 0) {
        const n = ++inst.scanN;
        inst.scanIn = 1.2 + 2.4 * hash01(inst.seed, n);
        const quiet = hash01(inst.seed, n + 101) < 0.3;
        inst.scanYaw = quiet ? 0 : (hash01(inst.seed, n + 7) * 2 - 1) * 0.75;
        inst.scanPitch = (hash01(inst.seed, n + 13) - 0.4) * 0.3;
        inst.scanTilt = hash01(inst.seed, n + 29) < 0.25 ? (hash01(inst.seed, n + 31) * 2 - 1) * 0.3 : 0;
      }
      const yawT = idle * inst.scanYaw + 0.15 * amp * Math.sin(t * 0.6 + inst.seed * TAU);
      const pitchT = idle * inst.scanPitch + 0.3 * full + 0.4 * charge;
      // Critically damped servo (fast saccade, no overshoot): state changes and glances never pop.
      const dd = dt > 0.05 ? 0.05 : dt;
      const w = 14;
      inst.headYawV += (w * w * (yawT - inst.headYaw) - 2 * w * inst.headYawV) * dd;
      inst.headYaw += inst.headYawV * dd;
      inst.headPitchV += (w * w * (pitchT - inst.headPitch) - 2 * w * inst.headPitchV) * dd;
      inst.headPitch += inst.headPitchV * dd;
      inst.headTilt = approach(inst.headTilt, idle * inst.scanTilt, 6, dt);
      // Strike and gait bob ride on top directly (a spring would smear the peck).
      head.rotation.x =
        inst.headPitch + 0.08 * amp * Math.sin(2 * p) + 0.75 * peckHead + 0.03 * scrub * work * Math.sin(t * 40);
      head.rotation.y = inst.headYaw + 0.3 * block * Math.sin(t * 14);
      head.rotation.z = inst.headTilt;
    }
    // Beaks: sandpiper sweeps one beak, plover alternates its two brush beaks; hardest during the scrub hold.
    const sweep = work * (0.2 + 0.25 * scrub);
    for (let i = 0; i < inst.beaks.length; i++) {
      const b = inst.beaks[i];
      if (b !== undefined) b.rotation.x = sweep * Math.sin(t * 11 + inst.seed * TAU + i * Math.PI);
    }
  }

  private animAlbatross(inst: Instance, s: RobotViewState, dt: number, flying: boolean): void {
    inst.flyBlend = approach(inst.flyBlend, flying ? 1 : 0, 4, dt);
    const fb = inst.flyBlend;
    const targetAlt = flying ? (s.altitude ?? 0) : 0;
    inst.alt = approach(inst.alt, targetAlt, 8, dt);
    const speed = s.speed > 20 ? 20 : s.speed;
    inst.flap += dt * TAU * (2.0 + 0.12 * speed) * fb;
    const hover = Math.sin(inst.time * 1.3 + inst.seed * TAU);
    const root = inst.kit.root;
    // Grounded idle: slow breath and now and then a wing ruffle (scheduled like the birds' glances).
    const grounded = this.reducedMotion ? 0 : 1 - fb;
    inst.scanIn -= dt;
    if (inst.scanIn <= 0) {
      const n = ++inst.scanN;
      inst.scanIn = 2 + 3 * hash01(inst.seed, n);
      if (hash01(inst.seed, n + 57) < 0.35) inst.ruffle = 1;
    }
    inst.ruffle = approach(inst.ruffle, 0, 2.2, dt);
    const ruffle = grounded * inst.ruffle * Math.sin(inst.time * 17);
    // Bale edges: a pickup hefts (dip, nose down, then lift) and snaps the claws shut; a drop pops the body up as the
    // weight leaves, flicks the claws open and settles on the spring.
    const bale = s.baleVisible;
    if (bale !== inst.lastBale) {
      inst.lastBale = bale;
      if (!this.reducedMotion) {
        if (bale) {
          inst.joltYV -= 0.55;
          inst.joltPV += 1.4;
        } else {
          inst.joltYV += 0.45;
          inst.joltPV -= 0.9;
          inst.clawOpen = 0.95;
        }
      }
    }
    stepJolt(inst, dt);
    root.position.y =
      inst.alt + fb * 0.05 * hover + grounded * 0.008 * Math.sin(inst.time * 1.1 + inst.seed * TAU) + inst.joltY;
    root.rotation.x = fb * Math.min(0.35, speed * 0.03) + inst.joltP;
    root.rotation.z = fb * 0.05 * Math.sin(inst.time * 0.9 + inst.seed * TAU);

    for (let i = 0; i < inst.wingsIn.length; i++) {
      const side = inst.wingSide[i] ?? 1;
      const inner = inst.wingsIn[i];
      if (inner !== undefined)
        inner.rotation.z = side * (fb * 0.55 * Math.sin(inst.flap) + fb * 0.12 - (1 - fb) * 0.35 + 0.12 * ruffle);
      const outer = inst.wingsOut[i];
      if (outer !== undefined) outer.rotation.z = side * (fb * 0.7 * Math.sin(inst.flap - 0.9) - (1 - fb) * 0.2);
    }
    // Landing legs retract in flight (positive pitch folds the foot back and up).
    const legAngle = fb * 1.25;
    for (let i = 0; i < inst.landLegs.length; i++) {
      const leg = inst.landLegs[i];
      if (leg !== undefined) leg.rotation.x = legAngle;
    }
    // Claws: open while approaching or working a patch, closed when a bale is carried.
    // Fast to close (a grab), slower to relax open.
    const openT = s.baleVisible ? 0 : 0.35 + 0.35 * inst.work;
    inst.clawOpen = approach(inst.clawOpen, openT, openT < inst.clawOpen ? 22 : 5, dt);
    const open = inst.clawOpen;
    for (let i = 0; i < inst.claws.length; i++) {
      const claw = inst.claws[i];
      if (claw !== undefined) claw.rotation.z = (inst.clawSide[i] ?? 1) * open;
    }
  }

  private animRoost(inst: Instance, s: RobotViewState): void {
    const charge = inst.chargeBlend;
    const t = inst.time;
    // An idle roost still breathes (slow, faint pad wave) so it never reads as a dead prop.
    const busy = Math.max(charge, inst.work * 0.6, this.reducedMotion ? 0 : 0.12);
    for (let i = 0; i < inst.pads.length; i++) {
      const pad = inst.pads[i];
      if (pad === undefined) continue;
      const wave = 0.5 + 0.5 * Math.sin(t * 4 - i * 1.05);
      pad.position.y = (inst.padBaseY[i] ?? 0) + 0.025 * wave * busy;
      pad.rotation.z = 0.04 * busy * Math.sin(t * 4 - i * 1.05);
    }
    inst.kit.setFill(s.fill01);
  }

  private animNest(inst: Instance, s: RobotViewState): void {
    const bowl = inst.bowl;
    if (bowl === null) return;
    // Catch pulse while a delivery is landing; slow settle otherwise.
    const pulse = inst.work * 0.03 * (0.5 + 0.5 * Math.sin(inst.time * 7 + inst.seed * TAU));
    bowl.scale.y = 1 + pulse + (s.state === "full" ? 0.01 : 0);
  }

  private animChute(inst: Instance, s: RobotViewState, dt: number): void {
    const running = s.state === "working";
    const spin = running ? 6.5 : s.state === "blocked" ? 0.8 * Math.sin(inst.time * 20) : 0;
    for (let i = 0; i < inst.rollers.length; i++) {
      const r = inst.rollers[i];
      if (r === undefined) continue;
      if (running) r.rotation.x += spin * dt * (i % 2 === 0 ? 1 : 1.1);
      else if (s.state === "blocked") r.rotation.x += spin * dt;
    }
    const flap = inst.flapPivot;
    if (flap !== null) flap.rotation.x = approach(flap.rotation.x, s.baleVisible ? -0.8 : 0, 12, dt);
    const bale = inst.bale;
    if (bale !== null) {
      bale.visible = s.baleVisible;
      if (s.baleVisible) {
        if (running) inst.baleT = (inst.baleT + dt * 0.9) % 1;
        else if (s.state !== "blocked") inst.baleT = 0;
        const u = inst.baleT;
        bale.position.set(
          inst.intakeX + (inst.outX - inst.intakeX) * u,
          inst.intakeY + (inst.outY - inst.intakeY) * u,
          inst.intakeZ + (inst.outZ - inst.intakeZ) * u,
        );
      }
    }
  }
}

/** Peck profile over one cycle u in [0, 1): lift (negative), strike to 1, scrub hold, eased recovery to 0. */
export function peckCurve(u: number): number {
  if (u < 0.2) return -0.2 * Math.sin((u / 0.2) * Math.PI * 0.5);
  if (u < 0.32) {
    const k = (u - 0.2) / 0.12;
    return -0.2 + 1.2 * k * k;
  }
  if (u < 0.62) return 1;
  const k = (u - 0.62) / 0.38;
  return 1 - k * k * (3 - 2 * k);
}

/** Deterministic 0..1 noise from a robot seed and a counter (glance and ruffle scheduling). */
function hash01(seed: number, n: number): number {
  const x = Math.sin(seed * 127.1 + n * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function resetIdleLayer(inst: Instance): void {
  inst.fullBlend = inst.blockBlend = 0;
  inst.headYaw = inst.headYawV = inst.headPitch = inst.headPitchV = inst.headTilt = 0;
  inst.scanYaw = inst.scanPitch = inst.scanTilt = 0;
  inst.scanIn = inst.seed * 2;
  inst.scanN = 0;
  inst.peck = inst.seed;
  inst.ruffle = 0;
  inst.joltY = inst.joltYV = inst.joltP = inst.joltPV = 0;
  inst.lastBale = inst.lastWorking = false;
}

/** Event jolt spring (Hz, damping ratio): lively but settles within ~0.6 s. */
const JOLT_W = TAU * 2.4;
const JOLT_ZETA = 0.38;

/** Steps the event jolt springs (two semi-implicit substeps; dt clamped). */
export function stepJolt(inst: Pick<Instance, "joltY" | "joltYV" | "joltP" | "joltPV">, dt: number): void {
  const d = (dt > 0.05 ? 0.05 : dt) * 0.5;
  const w2 = JOLT_W * JOLT_W;
  const c = 2 * JOLT_ZETA * JOLT_W;
  for (let i = 0; i < 2; i++) {
    inst.joltYV += (-w2 * inst.joltY - c * inst.joltYV) * d;
    inst.joltY += inst.joltYV * d;
    inst.joltPV += (-w2 * inst.joltP - c * inst.joltPV) * d;
    inst.joltP += inst.joltPV * d;
  }
}

const STATE_SPECS: readonly (typeof ROBOT_STATE_LIGHTS)[RobotState][] = [
  ROBOT_STATE_LIGHTS.foraging,
  ROBOT_STATE_LIGHTS.flying,
  ROBOT_STATE_LIGHTS.inbound,
  ROBOT_STATE_LIGHTS.molting,
  ROBOT_STATE_LIGHTS.resting,
  ROBOT_STATE_LIGHTS.cropFull,
  ROBOT_STATE_LIGHTS.roostBrimming,
  ROBOT_STATE_LIGHTS.patchPickedClean,
  ROBOT_STATE_LIGHTS.grounded,
];

function disposeScene(scene: Object3D): void {
  scene.traverse((node) => {
    const m = node as { material?: { dispose(): void } | { dispose(): void }[]; geometry?: { dispose(): void } };
    if (Array.isArray(m.material)) for (const mat of m.material) mat.dispose();
    else m.material?.dispose();
    m.geometry?.dispose();
  });
}
