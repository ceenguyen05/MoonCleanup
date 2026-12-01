// Gameplay client module (M1-W3-T05 client input, Solo prediction, camera rig, tool aim). Per rendered frame, in the
// frame loop's `gameplay` slot (before animation / visuals / render):
//   gamepad poll -> look integrate -> online-room check -> live input peek -> avatar pose (Solo predictor, host FRAME
//   or online predictor) -> camera rig + tool aim -> one input per sim tick to the sink (Solo: predicted at send) ->
//   camera + placeholder avatar / tool-head marker.
//
// SOLO FIRST: the default sink is `roomHost.current` (the LocalRoom worker host) and the own avatar is predicted on
// the render thread with the worker's own `stepAvatar` (avatar/solo-predictor.ts), so look AND walking reach the screen
// in the next rendered frame (E13). No network code is imported. An online room is picked up from the app's slot
// (filled after its own dynamic import): inputs go to `OnlineRoom.sendInput`, the pose comes from its predictor.

import {
  CapsuleGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  RingGeometry,
  Vector3,
  type PerspectiveCamera,
} from "three/webgpu";
import {
  INPUT_BUTTON_MASK,
  STANDARD_GRID_PARAMS,
  type ClientModule,
  type FrameInfo,
  type ModuleContext,
  type RoomHost,
  type Unsubscribe,
} from "@moon-cleanup/shared";
import { yawFromCode } from "@moon-cleanup/protocol";
import { createWorksiteGround, type SimConfig, type SimGround, type VehicleTuning } from "@moon-cleanup/sim";
import { sharedPlotGrid } from "@moon-cleanup/world";
import { VehicleDriveView } from "./vehicles/vehicle-drive";
import { SeatedTrundle } from "./vehicles/seated-trundle";
import { TrundlePredictor } from "./vehicles/trundle-predictor";
import type { RenderServices } from "../render";
import { DEFAULT_BINDINGS, type BindingTable } from "./input/bindings";
import { DomInput, type DomInputHost, type PointerLockTarget } from "./input/dom-input";
import { InputPump, type InputSink } from "./input/input-pump";
import { InputState } from "./input/input-state";
import {
  FrameAvatarSource,
  PredictorPoseSource,
  type AvatarPoseSource,
  type PredictorLike,
} from "./avatar/pose-source";
import { SoloPredictor } from "./avatar/solo-predictor";
import { CameraRig, TangentPlaneMapper, type RenderMapper } from "./camera/camera-rig";
import { LandingDetector } from "./camera/landing-detector";

/** What the module needs of an open online room (app/online-room.ts OnlineRoom satisfies it structurally). */
export interface OnlineRoomLike extends InputSink {
  readonly predictor: PredictorLike;
}

/** Flat ground (H = 0): the Solo worker's world until the terrain module hands it a height cube (app/solo-host.ts). */
export const FLAT_GROUND: SimGround = { heightAtXYZ: () => 0 };

let worksiteGround: SimGround | null = null;
/**
 * Flat worksite ground WITH the scatter obstacles (boulders, tors, crates): the Solo worker's and the server's flat world
 * (sim-host/worker-core.ts, server createShiftWorld), so the predictors collide exactly like the authority. Built once.
 */
export function flatWorksiteGround(): SimGround {
  return (worksiteGround ??= createWorksiteGround(sharedPlotGrid(STANDARD_GRID_PARAMS)));
}

export interface GameplayModuleOptions {
  /** Device events (default `window`); null = no DOM input (tests, capture lanes). */
  readonly win?: DomInputHost | null;
  /** Pointer-lock target (the canvas stage). */
  readonly lockTarget?: PointerLockTarget | null;
  /** Moon-centred metres -> render space. Default: a floating-origin tangent frame centred on the first pose. */
  readonly mapper?: RenderMapper;
  /** The rig drives `sceneRoots.camera` (false on look-dev / capture scenes that own their camera). */
  readonly cameraControl?: boolean;
  /** Placeholder capsule avatar (third person) and tool-head marker. */
  readonly placeholder?: boolean;
  readonly bindings?: BindingTable;
  /**
   * Ground of the Solo prediction. MUST be the Solo worker's ground (same world config), or every tick corrects;
   * default flat, like the worker today.
   */
  readonly ground?: SimGround;
  /** Sim config of the prediction; default built from game data (lazy chunk) for the host's tick rate. */
  readonly simConfig?: SimConfig;
  /**
   * Vehicle tuning of the Solo Trundle prediction (with `simConfig`); default built from game data in the same lazy
   * chunk as the sim config. Without it (but with `simConfig`) the seated view stays the interpolated FRAME.
   */
  readonly vehicleTuning?: VehicleTuning;
  /** Solo prediction (default on). Off: the pose is the interpolated worker FRAME (one tick behind). */
  readonly prediction?: boolean;
  /** The app's online room slot (`app/online-launch.ts` OnlineRoomSlot); polled once per frame (one null check). */
  readonly online?: { readonly current: OnlineRoomLike | null };
  readonly now?: () => number;
  /**
   * Dev / `?perf=1` only: installs `__mcGameplay()` on this object (a snapshot built only when called). Null or absent
   * in production: nothing is installed and nothing extra runs per frame.
   */
  readonly debugHost?: GameplayDebugHost | null;
}

/** What `__mcGameplay()` returns (dev / perf readout for smoke tests). */
export interface GameplaySnapshot {
  readonly pose: { x: number; y: number; z: number; yawRad: number; pitchRad: number; mode: string } | null;
  readonly predicted: boolean;
  readonly input: { lastSeq: number; sent: number; toolInputs: number; buttons: number; toolParam: number };
  readonly worker: { tick: number; ackInputSeq: number; framesDecoded: number; decodeErrors: number };
  readonly strokes: { chainsAcked: number; framesWithStrokes: number; lastStrokeTick: number };
  readonly dust: { cellGrams: number };
  readonly prediction: Readonly<Record<string, number>> | null;
  /** Solo Trundle prediction counters (null until the vehicle tuning is loaded). */
  readonly vehiclePrediction: Readonly<Record<string, number>> | null;
  readonly host: { kind: string; state: string } | null;
}

export interface GameplayDebugHost {
  __mcGameplay?: () => GameplaySnapshot;
  /** Dev / perf only: shift the avatar's presented position onto the moon-centred direction (x,y,z); returns false while unposed. */
  __mcGameplayTeleportDir?: (x: number, y: number, z: number) => boolean;
}

/** Re-centre the default floating origin once the avatar is this far from it (m). */
const RECENTER_M = 1000;
/** Vehicle landing shake (M4-25): none below this impact (m/s), full strength this much above it. */
const VEHICLE_SHAKE_MIN_MPS = 1;
const VEHICLE_SHAKE_SPAN_MPS = 3;

export class GameplayModule implements ClientModule<RenderServices> {
  readonly id = "gameplay" as const;
  readonly input: InputState;
  readonly pump: InputPump;
  readonly rig = new CameraRig();
  /** Driving: the chase camera (rebuilt from the frame pose) and its blend with the on-foot camera. */
  readonly drive = new VehicleDriveView();
  /** Solo Trundle prediction while seated (M1-W7-T01): predicted chassis + handle feet, no frame delay. */
  readonly seated = new SeatedTrundle();
  private offEvents: Unsubscribe | null = null;
  private useMix = false;
  private readonly mixEye = new Float64Array(3);
  private readonly mixFwd = new Float64Array(3);
  /** Vehicle landings (free fall then touchdown of the driven point) for the camera impact shake (M4-25). */
  private readonly vehicleLanding = new LandingDetector();
  private baseFov = 0;
  private fovTouched = false;
  readonly framePose: FrameAvatarSource;
  /** Solo predictor (null until the sim config is ready, or with `prediction: false`). */
  predictor: SoloPredictor | null = null;
  /** Own slot browned out (worker's `suit.warning`), kept so a predictor created later starts at the right speed. */
  private soloBrownout = false;
  /** `cfg.suitPower.brownoutSpeedMult` of the Solo sim config (x1 until it loads, or with suit power off). */
  private brownoutSpeedMult = 1;
  /** Own board levels (last Solo shift state's `sharedUpgrades`) and Lope Training, kept for a later predictor. */
  private soloUpgrades: Readonly<Record<string, number>> | null = null;
  private soloLopeMult = 1;
  /** `boardMoveSpeedMult` over a `sharedUpgrades` record (built with the predictor's lazy sim chunk). */
  private moveSpeedOf: ((levels: Readonly<Record<string, number>>) => number) | null = null;
  private dom: DomInput | null = null;
  private pose: AvatarPoseSource;
  private onlineRoom: OnlineRoomLike | null = null;
  private host: RoomHost | null = null;
  private offShift: Unsubscribe | null = null;
  private camera: PerspectiveCamera | null = null;
  private readonly mapper: RenderMapper;
  private readonly ownMapper: TangentPlaneMapper | null;
  private readonly now: () => number;
  private readonly feet = new Float64Array(3);
  /** Reused frame clock (hot-path calls take objects, never double arguments). */
  private readonly clock = { dt: 0, nowMs: 0 };
  private readonly body3 = new Float64Array(3);
  private readonly r = new Float64Array(9);
  private readonly v = new Vector3();
  private body: Mesh | null = null;
  private marker: Mesh | null = null;
  private hasPose = false;
  /** Dev-only presented-position shift set by `__mcGameplayTeleportDir`; zero cost while unset (one boolean test). */
  private hasDebugShift = false;
  private readonly debugShift = new Float64Array(3);
  private disposed = false;
  private readonly disposers: (() => void)[] = [];
  readonly stats = { frames: 0, posedFrames: 0, intents: 0 };
  /** This frame's pose came from the seated Trundle prediction (drive camera reads `seated.pose`). */
  private seatedPredicted = false;
  private readonly predictFn = (cmd: Parameters<SoloPredictor["predict"]>[0]): void => {
    this.predictor?.predict(cmd);
    this.seated.predict(cmd);
  };
  private readonly reconcileFn = (
    self: Parameters<NonNullable<FrameAvatarSource["selfListener"]>>[0],
    ack: number,
  ): void => {
    this.predictor?.reconcile(self, ack);
    this.seated.reconcile(self, ack);
  };

  constructor(private readonly options: GameplayModuleOptions = {}) {
    this.now = options.now ?? (() => performance.now());
    this.input = new InputState(options.bindings ?? DEFAULT_BINDINGS);
    this.pump = new InputPump(this.input);
    this.framePose = new FrameAvatarSource(this.now);
    this.pose = this.framePose;
    if (options.mapper !== undefined) {
      this.mapper = options.mapper;
      this.ownMapper = null;
    } else {
      this.ownMapper = new TangentPlaneMapper();
      this.mapper = this.ownMapper;
    }
    this.input.mirrored = this.mapper.mirrored === true;
    if (options.simConfig !== undefined && options.prediction !== false)
      this.createPredictor(options.simConfig, options.vehicleTuning ?? null);
  }

  init(ctx: ModuleContext<RenderServices>): void {
    const win = this.options.win === undefined ? (globalThis as unknown as DomInputHost) : this.options.win;
    const target =
      this.options.lockTarget ??
      ((globalThis as { document?: { body?: PointerLockTarget } }).document?.body as PointerLockTarget | undefined) ??
      null;
    if (win !== null && target !== null && typeof win.addEventListener === "function") {
      this.dom = new DomInput(win, target, this.input);
      this.dom.attach();
      this.disposers.push(() => this.dom?.detach());
    }
    // OS-level "reduce motion": no bob, landing dip, kick or camera glide (Settings can override via the rig).
    const win0 = globalThis as { matchMedia?: (q: string) => { matches: boolean } };
    if (typeof win0.matchMedia === "function") {
      this.rig.settings.reducedMotion = win0.matchMedia("(prefers-reduced-motion: reduce)").matches;
    }
    const roots = ctx.services.get("sceneRoots");
    if (this.options.cameraControl !== false) this.camera = roots.camera;
    if (this.options.placeholder !== false) {
      const bodyMat = new MeshStandardNodeMaterial({ color: 0xe8e4da, roughness: 0.6, metalness: 0.05 });
      const body = new Mesh(new CapsuleGeometry(0.32, 1.0, 4, 12), bodyMat);
      body.name = "mc:gameplay-avatar";
      body.castShadow = true;
      body.visible = false;
      const markerMat = new MeshBasicNodeMaterial({ color: 0x9fe8ff, transparent: true, opacity: 0.85 });
      const marker = new Mesh(new RingGeometry(0.06, 0.1, 24), markerMat);
      marker.name = "mc:gameplay-tool-aim";
      marker.rotation.x = -Math.PI / 2;
      marker.visible = false;
      roots.world.add(body, marker);
      this.body = body;
      this.marker = marker;
      this.disposers.push(() => {
        body.removeFromParent();
        marker.removeFromParent();
        body.geometry.dispose();
        bodyMat.dispose();
        marker.geometry.dispose();
        markerMat.dispose();
      });
    }
    const debug = this.options.debugHost;
    if (debug !== undefined && debug !== null) {
      debug.__mcGameplay = () => this.snapshot();
      debug.__mcGameplayTeleportDir = (x, y, z) => this.debugTeleportDir(x, y, z);
      this.disposers.push(() => {
        delete debug.__mcGameplay;
        delete debug.__mcGameplayTeleportDir;
      });
    }
    const service = ctx.services.get("roomHost");
    this.bindHost(service.current);
    this.disposers.push(service.onChange((host) => this.bindHost(host)));
  }

  /**
   * Online room: inputs go to `sink` (OnlineRoom.sendInput, which also predicts) and the pose comes from `pose` (its
   * predictor). `null` returns to the room host (Solo). Called by the per-frame slot check, or directly.
   */
  setOnline(sink: InputSink | null, pose: AvatarPoseSource | null): void {
    this.pose = pose ?? this.soloPose();
    this.pump.setSink(sink ?? this.host);
    this.pump.listener = sink === null ? this.predictFn : null;
    this.hasPose = false;
    this.rig.reset();
  }

  /**
   * View kick for presentation events (a stroke reversal, a hop thrust, a heavy pour): `pitchRad` + up, `yawRad` + right
   * (small: a few hundredths of a radian). Visual only; never reaches the aim or the sim input.
   */
  kickCamera(pitchRad: number, yawRad: number): void {
    this.rig.kick(pitchRad, yawRad);
  }

  /** Reduced motion on or off for the on-foot camera. */
  setReducedMotion(on: boolean): void {
    this.rig.settings.reducedMotion = on;
  }

  /** Rebind from settings. */
  setBindings(table: BindingTable): void {
    this.input.setBindings(table);
  }

  update(frame: FrameInfo): void {
    const clock = this.clock;
    clock.nowMs = this.now();
    clock.dt = frame.dt;
    this.stats.frames++;
    this.checkOnline();
    this.dom?.sync();
    this.dom?.pollGamepads();
    const input = this.input;
    input.advance(clock);
    for (let n = input.takeCameraToggles(); n > 0; n--) this.rig.toggleMode();
    const slot = input.takeSlot();
    if (slot >= 0) {
      this.host?.sendIntent({ kind: "select_tool", slot });
      this.stats.intents++;
    }

    // Seated: the Solo Trundle prediction (handle feet, no frame delay) once it has started; until then (or online) the
    // interpolated worker FRAME carries the avatar on the handle. No walking prediction while driving.
    let posed: boolean;
    const seated = this.seated;
    this.seatedPredicted = this.drive.isActive && seated.sample(clock);
    if (this.seatedPredicted) {
      const f = this.feet;
      f[0] = seated.feet[0]!;
      f[1] = seated.feet[1]!;
      f[2] = seated.feet[2]!;
      input.airborne = false;
      posed = true;
    } else {
      const pose = this.drive.isActive ? this.framePose : this.pose;
      const predictor = this.predictor;
      if (predictor !== null && pose === predictor) input.peek(predictor.live);
      input.airborne = pose.airborne;
      posed = pose.sample(clock, this.feet);
    }
    if (posed) {
      if (this.hasDebugShift) {
        this.feet[0]! += this.debugShift[0]!;
        this.feet[1]! += this.debugShift[1]!;
        this.feet[2]! += this.debugShift[2]!;
      }
      this.stats.posedFrames++;
      this.rig.airborne = input.airborne;
      this.rig.driving = this.drive.engaged;
      this.rig.update(this.feet, input, clock);
      this.useMix = false;
      if (this.drive.engaged) {
        // Hard vehicle landing: a small impact shake (presentation only; the rig drops it under reduced motion).
        if (this.vehicleLanding.step(this.feet, clock)) {
          const imp = this.vehicleLanding.impactMps[0]!;
          if (imp >= VEHICLE_SHAKE_MIN_MPS)
            this.rig.shake(0.3 + (0.7 * (imp - VEHICLE_SHAKE_MIN_MPS)) / VEHICLE_SHAKE_SPAN_MPS);
        }
        this.updateDriveCamera(input, clock);
      } else {
        this.vehicleLanding.reset();
        if (this.fovTouched) this.restoreFov();
      }
      input.toolParam = this.rig.toolParam;
      this.recenterIfFar(!this.hasPose);
      this.hasPose = true;
    }
    this.pump.update(clock);
    if (posed) this.present();
  }

  /** Sits the own avatar down at a vehicle (or lets go): camera, input remap and prediction follow. */
  setDriving(on: boolean, kindId: string): void {
    if (on === this.drive.isActive) return;
    if (on && this.camera !== null) this.baseFov = this.camera.fov;
    this.drive.setActive(on, kindId);
    this.input.driving = on;
    this.predictor?.setSeated(on);
  }

  /** Runs the chase camera from the frame pose and mixes it over the on-foot camera by the enter / exit blend. */
  private updateDriveCamera(input: InputState, clock: { readonly dt: number }): void {
    const d = this.drive;
    const boostHeld = (input.heldButtons() & INPUT_BUTTON_MASK.lope) !== 0;
    if (this.seatedPredicted) d.updatePredicted(this.seated.pose, input.yawRad, input.pitchRad, clock);
    else d.update(this.feet, yawFromCode(this.framePose.yawCode), input.yawRad, input.pitchRad, boostHeld, clock);
    const v = d.camera;
    const b = v.blend01;
    const rig = this.rig;
    const eye = this.mixEye;
    const fwd = this.mixFwd;
    for (let i = 0; i < 3; i++) {
      eye[i] = rig.eye[i]! + (v.eye[i]! - rig.eye[i]!) * b;
      fwd[i] = rig.forward[i]! + (v.forward[i]! - rig.forward[i]!) * b;
    }
    const l = Math.hypot(fwd[0]!, fwd[1]!, fwd[2]!) || 1;
    fwd[0] = fwd[0]! / l;
    fwd[1] = fwd[1]! / l;
    fwd[2] = fwd[2]! / l;
    this.useMix = true;
    const cam = this.camera;
    if (cam !== null && this.baseFov > 0) {
      const fov = this.baseFov + (v.fovDeg - this.baseFov) * b;
      if (Math.abs(fov - cam.fov) > 0.01) {
        cam.fov = fov;
        cam.updateProjectionMatrix();
      }
      this.fovTouched = true;
    }
  }

  private restoreFov(): void {
    this.fovTouched = false;
    const cam = this.camera;
    if (cam !== null && this.baseFov > 0 && cam.fov !== this.baseFov) {
      cam.fov = this.baseFov;
      cam.updateProjectionMatrix();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.offEvents?.();
    this.offEvents = null;
    this.offShift?.();
    this.offShift = null;
    this.framePose.dispose();
    for (const fn of this.disposers.splice(0).reverse()) fn();
    this.camera = null;
  }

  /** The dev readout (allocates; called from the console or a smoke script only). */
  snapshot(): GameplaySnapshot {
    const f = this.framePose;
    const p = this.pump;
    return {
      pose: this.hasPose
        ? {
            x: this.rig.feet[0]!,
            y: this.rig.feet[1]!,
            z: this.rig.feet[2]!,
            yawRad: this.input.yawRad,
            pitchRad: this.input.pitchRad,
            mode: this.rig.mode,
          }
        : null,
      predicted: this.predictor !== null && this.pose === this.predictor,
      input: {
        lastSeq: p.cmd.seq,
        sent: p.sent,
        toolInputs: p.toolInputs,
        buttons: p.cmd.buttons,
        toolParam: p.cmd.toolParam,
      },
      worker: {
        tick: f.tick,
        ackInputSeq: f.ackInputSeq,
        framesDecoded: f.framesDecoded,
        decodeErrors: f.decodeErrors,
      },
      strokes: { chainsAcked: f.strokeChains, framesWithStrokes: f.strokeFrames, lastStrokeTick: f.lastStrokeTick },
      dust: { cellGrams: f.cellGrams },
      prediction: this.predictor === null ? null : { ...this.predictor.stats },
      vehiclePrediction: this.seated.stats === null ? null : { ...this.seated.stats },
      host: this.host === null ? null : { kind: this.host.kind, state: this.host.state },
    };
  }

  /** Dev only: presents the avatar at the same radius along direction (x,y,z); the sim avatar is not moved. */
  private debugTeleportDir(x: number, y: number, z: number): boolean {
    if (!this.hasPose) return false;
    const f = this.rig.feet;
    const cur = this.debugShift;
    const sx = f[0]! - cur[0]!;
    const sy = f[1]! - cur[1]!;
    const sz = f[2]! - cur[2]!;
    const r = Math.hypot(f[0]!, f[1]!, f[2]!);
    const l = Math.hypot(x, y, z);
    if (l === 0 || r === 0) return false;
    cur[0] = (x / l) * r - sx;
    cur[1] = (y / l) * r - sy;
    cur[2] = (z / l) * r - sz;
    this.hasDebugShift = true;
    return true;
  }

  private soloPose(): AvatarPoseSource {
    return this.predictor ?? this.framePose;
  }

  /** Solo predictor brownout speed from the own-slot `suit.warning` state (x1 exact when not browned out). */
  private applySoloSuit(): void {
    this.predictor?.setSuitSpeedMult(this.soloBrownout ? this.brownoutSpeedMult : 1);
  }

  /** Solo predictor board move speed and Lope Training (stepActor `mods.moveSpeedMult` / `mLope`); x1 until known. */
  private applySoloMods(): void {
    const p = this.predictor;
    if (p === null) return;
    const up = this.soloUpgrades;
    const of = this.moveSpeedOf;
    p.setMoveSpeedMult(up !== null && of !== null ? of(up) : 1);
    p.setLopeSpeedMult(this.soloLopeMult);
  }

  private checkOnline(): void {
    const slot = this.options.online;
    if (slot === undefined) return;
    const room = slot.current;
    if (room === this.onlineRoom) return;
    this.onlineRoom = room;
    if (room === null) this.setOnline(null, null);
    else this.setOnline(room, new PredictorPoseSource(room.predictor));
  }

  private createPredictor(cfg: SimConfig, vehicleTuning: VehicleTuning | null): void {
    if (this.disposed || this.predictor !== null) return;
    const ground = this.options.ground ?? flatWorksiteGround();
    this.predictor = new SoloPredictor(cfg, ground, this.now);
    this.brownoutSpeedMult = cfg.suitPower?.brownoutSpeedMult ?? 1;
    this.applySoloSuit();
    this.applySoloMods();
    // Third-person camera terrain and wall checks on the same ground and radius as the prediction.
    this.rig.setGround(ground, cfg.moonRadiusM);
    this.drive.camera.setGround(ground);
    // Same tuning, ground and config as the worker's vehicles; starts at once if already seated.
    if (vehicleTuning !== null) this.seated.attach(new TrundlePredictor(cfg, vehicleTuning, ground, this.now));
    this.framePose.selfListener = this.reconcileFn;
    if (this.onlineRoom === null) {
      this.pose = this.predictor;
      this.pump.listener = this.predictFn;
    }
  }

  /** Builds the Solo sim config from game data in a lazy chunk (never on the first-frame path). */
  private loadPredictor(tickHz: number): void {
    if (this.options.prediction === false || this.predictor !== null) return;
    void Promise.all([import("@moon-cleanup/sim"), import("@moon-cleanup/game-data")])
      .then(([sim, data]) => {
        const gameData = data.loadGameData();
        const cfg = sim.createSimConfig(gameData, { tickHz });
        const board = new sim.PromotionsBoard(gameData);
        const levels = new Uint8Array(board.count);
        this.moveSpeedOf = (rec) => sim.boardMoveSpeedMult(board, sim.boardLevelsFromRecord(board, rec, levels));
        this.createPredictor(cfg, sim.resolveVehicleTuning(gameData, cfg));
      })
      .catch((error: unknown) => console.warn("[gameplay] Solo prediction unavailable:", error));
  }

  private bindHost(host: RoomHost | null): void {
    this.host = host;
    this.offShift?.();
    this.offShift = null;
    this.offEvents?.();
    this.offEvents = null;
    this.setDriving(false, "");
    this.seated.reset();
    this.framePose.attach(host);
    this.predictor?.reset();
    this.soloBrownout = false;
    this.soloUpgrades = null;
    this.soloLopeMult = 1;
    this.applySoloSuit();
    this.applySoloMods();
    if (this.onlineRoom === null) this.pump.setSink(host);
    this.pump.setTickHz(host?.simTickHz ?? 20);
    this.hasPose = false;
    this.rig.reset();
    if (host === null) return;
    this.loadPredictor(host.simTickHz);
    // Own vehicle (Solo: actor slot 0): sit down / let go switches the camera, the Afterburner key and the prediction.
    if (host.kind === "local") {
      this.offEvents = host.onEvent((e) => {
        if (e.name === "vehicle.entered" && e.payload.actorSlot === 0) this.setDriving(true, e.payload.kindId);
        else if (e.name === "vehicle.exited" && e.payload.actorSlot === 0) this.setDriving(false, "");
        // Own suit brownout (rare): the prediction walks at the worker's speed (stepActor `brownoutPick`).
        else if (e.name === "suit.warning" && e.payload.actorSlot === 0 && e.payload.kind !== "low") {
          this.soloBrownout = e.payload.kind === "brownout";
          this.applySoloSuit();
        }
        // Own Lope Training (member Benefit): the prediction Lopes at the worker's speed (stepActor `mLope`).
        else if (e.name === "member.modifiers_changed" && e.payload.actorSlot === 0) {
          this.soloLopeMult = e.payload.modifiers.lopeSpeedMult;
          this.applySoloMods();
        }
        this.seated.onEvent(e);
      });
    }
    // Own equipped tool (Solo: actor slot 0): the predictor's speed multipliers follow it; the driven vehicle's upgrade
    // levels feed the Trundle prediction. Rare, may allocate.
    this.offShift = host.onShiftState((state) => {
      if (host.kind !== "local") return;
      const me = state.players.find((p) => p.slot === 0);
      if (me !== undefined) this.predictor?.setTool(me.equippedTool);
      // Board ground speed (Cadence, Second Wind): stepActor `mods.moveSpeedMult` from the shared node levels.
      this.soloUpgrades = state.sharedUpgrades;
      this.applySoloMods();
      this.seated.onShiftState(state);
    });
  }

  private recenterIfFar(first: boolean): void {
    const m = this.ownMapper;
    if (m === null) return;
    const f = this.rig.feet;
    const o = m.origin;
    const dx = f[0]! - o[0]!;
    const dy = f[1]! - o[1]!;
    const dz = f[2]! - o[2]!;
    if (first || dx * dx + dy * dy + dz * dz > RECENTER_M * RECENTER_M) m.recenter(f[0]!, f[1]!, f[2]!);
  }

  /** Writes the rig into the camera and the placeholder meshes (render space). */
  private present(): void {
    const rig = this.rig;
    const m = this.mapper;
    const r = this.r;
    m.point(this.useMix ? this.mixEye : rig.eye, 0, r, 0);
    // Lean and impact shake ride on the final view axes only (aim, heading and feet keep the live look).
    rig.applyView(this.useMix ? this.mixFwd : rig.forward);
    m.direction(rig.viewForward, 0, r, 3);
    m.direction(rig.viewUp, 0, r, 6);
    const cam = this.camera;
    if (cam !== null) {
      cam.position.set(r[0]!, r[1]!, r[2]!);
      cam.up.set(r[6]!, r[7]!, r[8]!);
      cam.lookAt(this.v.set(r[0]! + r[3]!, r[1]! + r[4]!, r[2]! + r[5]!));
      cam.updateMatrixWorld();
    }
    const body = this.body;
    if (body !== null) {
      body.visible = rig.mode === "third";
      if (body.visible) {
        const half = 0.82; // capsule centre above the feet
        const c = this.body3;
        c[0] = rig.feet[0]! + rig.up[0]! * half;
        c[1] = rig.feet[1]! + rig.up[1]! * half;
        c[2] = rig.feet[2]! + rig.up[2]! * half;
        m.point(c, 0, r, 0);
        body.position.set(r[0]!, r[1]!, r[2]!);
      }
    }
    const marker = this.marker;
    if (marker !== null) {
      marker.visible = true;
      m.point(rig.aim, 0, r, 0);
      marker.position.set(r[0]!, r[1]! + 0.02, r[2]!);
    }
  }
}
