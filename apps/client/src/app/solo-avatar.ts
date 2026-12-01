// Lazy gameplay presentation: no network imports; tool work only from authoritative Solo telemetry (never speculated).
import {
  AVATAR_ACTION_STATES,
  type ClientModule,
  type FrameInfo,
  type ModuleContext,
  type RoomHost,
  type ViewportSize,
} from "@moon-cleanup/shared";
import { VEHICLE_FEEL } from "@moon-cleanup/game-data";
import {
  ANIM_EVENT,
  AnimationModule,
  TOOL,
  strokeCurveIO,
  toolClassOf,
  type AnimGround,
  type AnimInputProvider,
  type AvatarAnimInput,
} from "../animation";
import type { GameplayModule, RenderMapper } from "../gameplay";
import type { AvatarAudioEmitter } from "./avatar-audio";

/** Structural view of LocalRoomHostImpl.toolAnim (sim-host/tool-telemetry.ts); the app never imports sim-host internals. */
export interface ToolAnimSnapshot {
  readonly valid: boolean;
  readonly sweeping: boolean;
  readonly detailing: boolean;
  readonly inContact: boolean;
  readonly headValid: boolean;
  readonly toolCode: number;
  readonly phase01: number;
  readonly periodMs: number;
  readonly headX: number;
  readonly headY: number;
  readonly headZ: number;
  readonly serial: number;
}
/** Per-tool sim stroke shape (packages/sim ToolTuning): push length (m) and contact fraction of the period. */
export interface ToolStrokeShape {
  readonly pushM: number;
  readonly contactMs: number;
  readonly periodMs: number;
}
interface ShiftSeed {
  readonly players: readonly { readonly slot: number; readonly equippedTool: number }[];
}
import { BlockoutCast, CustodianAvatarView } from "../visuals/characters/blockout";
import type { AnimationBinder } from "./online-launch";
import type { ClientServices } from "./services";

export const SOLO_AVATAR_SLOT = 15;
/** Sim action state index the animator maps to the vehicle base state. */
const ACT_SEATED = AVATAR_ACTION_STATES.indexOf("seated");
/** Render time without a new telemetry serial after which tool work is treated as stale (sim ticks at 20 Hz). */
export const STALE_TELEMETRY_S = 0.25;
export const FLAT_AVATAR_GROUND: AnimGround = {
  heightsAt(_dirs, out, n) {
    out.fill(0, 0, n);
  },
};

/**
 * View kicks of the own avatar's presentation events (radians; small, visual only, gated by the rig's reduced motion).
 * A stroke reversal sways the view sideways with the swing, a tool contact taps it down, a hop nudges it up and a landing
 * nods it down in proportion to the impact.
 */
export const CAMERA_KICK = {
  turnYawRad: 0.0045,
  turnPitchRad: 0.0015,
  contactPitchRad: -0.004,
  hopPitchRad: 0.012,
  landBaseRad: 0.004,
  landPerMpsRad: 0.0025,
  landMaxRad: 0.024,
  /** Impacts softer than this (m/s) do not nod the view. */
  landMinMps: 1.5,
} as const;

/** Actual presented Solo feet plus predicted physical state. Nothing is inferred from key presses. */
export class SoloAvatarFeed {
  private toolClass = 0;
  private prevJumped = false;
  private previousSeq = -1;
  private fresh = true;
  /** Own footstep / jump / landing audio events (set by boot when audio is on); null = silent. */
  audio: AvatarAudioEmitter | null = null;
  /** The last provider call posed the walking own avatar (not seated, not absent): its animation events are the player's. */
  onFoot = false;
  private readonly audioSample = {
    px: 0,
    py: 0,
    pz: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    grounded: true,
    jumped: false,
    impactMps: 0,
  };
  readonly provider: AnimInputProvider = (slot, frame, input) => {
    if (slot !== SOLO_AVATAR_SLOT) return false;
    const p = this.gameplay.predictor;
    if (this.host()?.kind === "local" && this.gameplay.drive.isActive) {
      // M1-W8-T02: at the Trundle handle the custodian stays visible in the vehicle pose (sim "seated"): feet on the
      // handle point behind the drive view's chassis, moving with it. Presentation only.
      const v = this.gameplay.drive.vehiclePose;
      const back = this.handleBackM;
      input.pos[0] = v.px - v.fx * back;
      input.pos[1] = v.py - v.fy * back;
      input.pos[2] = v.pz - v.fz * back;
      input.vel[0] = v.fx * v.speed;
      input.vel[1] = v.fy * v.speed;
      input.vel[2] = v.fz * v.speed;
      input.facing[0] = v.fx;
      input.facing[1] = v.fy;
      input.facing[2] = v.fz;
      input.grounded = true;
      input.heightAboveGround = 0;
      input.impactMps = 0;
      input.jumped = false;
      input.actionState = ACT_SEATED;
      input.teleport = this.fresh;
      this.fresh = false;
      input.toolClass = this.toolClass;
      this.stopWork(input);
      this.audio?.reset();
      this.onFoot = false;
      return true;
    }
    if (this.host()?.kind !== "local" || p === null || !p.ready || this.gameplay.drive.isActive) {
      this.onFoot = false;
      this.fresh = true;
      this.lastSerial = -1;
      this.sinceSerialS = 0;
      this.audio?.reset();
      return false;
    }
    const st = p.state;
    input.pos.set(this.gameplay.rig.feet);
    input.vel[0] = st.vx;
    input.vel[1] = st.vy;
    input.vel[2] = st.vz;
    input.facing[0] = st.fx;
    input.facing[1] = st.fy;
    input.facing[2] = st.fz;
    input.grounded = st.moveState === 0;
    input.heightAboveGround = st.heightAboveGround;
    input.impactMps = st.lastImpactMps;
    const seq = this.gameplay.pump.cmd.seq;
    // A jump is consumed on a new predicted input (seq change) or a fresh rising edge of the flag, so a jump on a frame
    // where seq did not advance is not dropped, and a held flag is never replayed.
    input.jumped = st.jumped && (seq !== this.previousSeq || !this.prevJumped);
    this.prevJumped = st.jumped;
    this.previousSeq = seq;
    this.onFoot = true;
    if (input.jumped) this.gameplay.kickCamera(CAMERA_KICK.hopPitchRad, 0);
    input.actionState = 0;
    input.teleport = this.fresh;
    this.fresh = false;
    if (this.audio !== null) {
      // Footsteps land on the animator's foot plants (drained by the module); the distance model is the fallback.
      this.audio.animatedSteps = true;
      const a = this.audioSample;
      a.px = input.pos[0]!;
      a.py = input.pos[1]!;
      a.pz = input.pos[2]!;
      a.vx = st.vx;
      a.vy = st.vy;
      a.vz = st.vz;
      a.grounded = input.grounded;
      a.jumped = input.jumped;
      a.impactMps = input.impactMps;
      this.audio.observe(a, frame.dt);
    }
    // Tool work comes only from the authoritative telemetry of the concrete local host (never fabricated). Absent,
    // stale (other tool equipped) or inactive data shows the held tool only.
    const tele = (this.host() as unknown as { toolAnim?: ToolAnimSnapshot } | null)?.toolAnim;
    // A host can start emitting frames before a shift-state snapshot reaches this subscriber. Seed only an unknown
    // tool from a valid frame; once shift state selects a tool, mismatching older frames must still be rejected.
    if (
      this.toolCode < 0 &&
      tele?.valid &&
      Number.isInteger(tele.toolCode) &&
      this.toolIds[tele.toolCode] !== undefined
    ) {
      this.setTool(tele.toolCode);
    }
    input.toolClass = this.toolClass;
    this.applyTool(tele, frame.dt, input);
    return true;
  };

  private applyTool(tele: ToolAnimSnapshot | undefined, dt: number, input: AvatarAnimInput): void {
    const work =
      tele !== undefined &&
      tele.valid &&
      (tele.sweeping || tele.detailing) &&
      tele.toolCode === this.toolCode &&
      tele.periodMs > 0;
    if (!work) {
      this.stopWork(input);
      return;
    }
    if (tele.serial !== this.lastSerial) {
      this.lastSerial = tele.serial;
      this.sinceSerialS = 0;
    } else this.sinceSerialS += dt;
    // Telemetry arrives every sim tick; a stalled serial means the data is stale, so work stops instead of freezing.
    // lastSerial is kept so the same stale serial cannot restart work; only a new serial resumes it.
    if (this.sinceSerialS > STALE_TELEMETRY_S) {
      input.toolActive = false;
      input.toolInContact = false;
      input.headValid = false;
      input.toolPhase = 0;
      return;
    }
    const periodS = tele.periodMs / 1000;
    // Sim phase at the newest 20 Hz tick, advanced by the render time since it arrived (bounded to one tick).
    const ahead = Math.min(this.sinceSerialS, 0.05);
    // A phase of exactly 1 is the held end of a detailing stroke (not a wrap), so it stays clamped there.
    let phase = tele.phase01 >= 1 ? 1 : tele.phase01 + ahead / periodS;
    if (phase < 1) phase -= Math.floor(phase);
    const code = this.toolCode;
    const cf = this.contactFrac[code] ?? TOOL.defaultContactFrac;
    input.toolActive = true;
    input.toolPhase = phase;
    input.toolPeriodS = periodS;
    input.toolContactFrac = cf;
    input.toolInContact = tele.inContact;
    if (!tele.headValid) {
      input.headValid = false;
      return;
    }
    // The sim head (moon-centred, the frame of input.pos) at the newest tick, carried to render time along the sim's
    // own stroke curve (head = aim - L + L * curve(phase), along the body facing) plus the body's travel since the
    // tick, so the tool-head IK sees a continuous point instead of 20 Hz steps. Detailing holds still (no push).
    const st = this.gameplay.predictor!.state;
    const c = this.curve;
    const L = tele.detailing ? 0 : (this.pushM[code] ?? 0);
    c[0] = tele.phase01;
    c[1] = cf;
    strokeCurveIO(c);
    const sTick = c[2]!;
    c[0] = phase;
    strokeCurveIO(c);
    const dHead = tele.detailing ? 0 : L * (c[2]! - sTick);
    const dCentre = L * (0.5 - sTick);
    const travel = ahead;
    const h = input.headTarget;
    const m = input.headCentre;
    h[0] = tele.headX + st.vx * travel;
    h[1] = tele.headY + st.vy * travel;
    h[2] = tele.headZ + st.vz * travel;
    m[0] = h[0] + st.fx * dCentre;
    m[1] = h[1] + st.fy * dCentre;
    m[2] = h[2] + st.fz * dCentre;
    h[0] += st.fx * dHead;
    h[1] += st.fy * dHead;
    h[2] += st.fz * dHead;
    input.headValid = true;
  }

  private stopWork(input: AvatarAnimInput): void {
    input.toolActive = false;
    input.toolInContact = false;
    input.headValid = false;
    input.toolPhase = 0;
    this.lastSerial = -1;
    this.sinceSerialS = 0;
  }

  /** Trundle handle offset behind the chassis (the sim's table). */
  private readonly handleBackM = VEHICLE_FEEL["vehicle.trundle"]?.handleBackM ?? 0.9;
  private toolCode = -1;
  private lastSerial = -1;
  private sinceSerialS = 0;
  /** strokeCurveIO scratch: [0] phase, [1] contact fraction -> [2] normalised reach. */
  private readonly curve = new Float64Array(3);
  /** Per tool code: sim push length (m; 0 until known) and contact fraction. */
  private pushM: Float64Array;
  private contactFrac: Float64Array;

  constructor(
    private readonly gameplay: GameplayModule,
    private readonly host: () => RoomHost | null,
    private readonly toolIds: readonly string[],
  ) {
    this.pushM = new Float64Array(toolIds.length);
    this.contactFrac = new Float64Array(toolIds.length).fill(TOOL.defaultContactFrac);
  }

  /** The sim's stroke shapes by tool code (cold; from the Solo sim config). Before this the head steps at 20 Hz. */
  setToolStrokes(tools: readonly ToolStrokeShape[]): void {
    const n = this.toolIds.length;
    const push = new Float64Array(n);
    const frac = new Float64Array(n).fill(TOOL.defaultContactFrac);
    for (let i = 0; i < n && i < tools.length; i++) {
      const t = tools[i]!;
      push[i] = t.pushM > 0 ? t.pushM : 0;
      if (t.periodMs > 0 && t.contactMs >= 0 && t.contactMs <= t.periodMs) frac[i] = t.contactMs / t.periodMs;
    }
    this.pushM = push;
    this.contactFrac = frac;
  }

  setTool(code: number): void {
    this.toolCode = code;
    this.toolClass = toolClassOf(this.toolIds[code] ?? "");
  }

  reset(): void {
    this.previousSeq = -1;
    this.prevJumped = false;
    this.fresh = true;
    this.toolClass = 0;
    this.toolCode = -1;
    this.lastSerial = -1;
    this.sinceSerialS = 0;
  }

  /** reset() then seed the held tool from the host's last shift state (onShiftState does not replay on subscribe). */
  resetFrom(host: RoomHost | null): void {
    this.reset();
    const last = (host as unknown as { shiftState?: ShiftSeed | null } | null)?.shiftState;
    const me = last?.players.find((p) => p.slot === 0);
    if (me !== undefined) this.setTool(me.equippedTool);
  }
}

/** Online's cold bind/unbind path restores Solo immediately on room close, without polling the network per frame. */
export function soloRestoringBinder(
  animation: AnimationModule,
  feed: SoloAvatarFeed,
  ground: AnimGround,
  radiusM: number,
  setLocal: (slot: number) => void,
): AnimationBinder {
  return {
    bind(provider, remoteGround, remoteRadius) {
      animation.bind(
        provider ?? feed.provider,
        provider === null ? ground : remoteGround,
        provider === null ? radiusM : remoteRadius,
      );
    },
    setLocalSlot(slot) {
      const own = slot < 0 ? SOLO_AVATAR_SLOT : slot;
      animation.setLocalSlot(own);
      setLocal(own);
    },
  };
}

/** Shares the animation frame slot: predict -> animate -> pose the view -> render. */
export class SoloAvatarModule implements ClientModule<ClientServices> {
  readonly id = "animation" as const;
  readonly feed: SoloAvatarFeed;
  readonly view: CustodianAvatarView;
  readonly binder: AnimationBinder;
  private camera: import("three/webgpu").PerspectiveCamera | null = null;
  private heightPx = 720;
  private offHost: (() => void) | null = null;
  private offShift: (() => void) | null = null;
  private offWarmup: (() => void) | null = null;
  private disposed = false;

  constructor(
    private readonly animation: AnimationModule,
    private readonly gameplay: GameplayModule,
    private readonly cast: BlockoutCast,
    mapper: RenderMapper,
    ground: AnimGround,
    radiusM: number,
    toolIds: readonly string[],
    host: () => RoomHost | null,
  ) {
    this.feed = new SoloAvatarFeed(gameplay, host, toolIds);
    this.view = new CustodianAvatarView(cast, animation, mapper);
    this.binder = soloRestoringBinder(animation, this.feed, ground, radiusM, (slot) => {
      this.view.localSlot = slot;
    });
    this.binder.bind(null, null, 0);
    this.binder.setLocalSlot(-1);
  }

  init(ctx: ModuleContext<ClientServices>): void {
    this.animation.init(ctx);
    // The sim's per-tool stroke shapes (push length, contact fraction) for the continuous tool-head target. Cold, lazy
    // (the sim and game data chunks are already loaded for Solo prediction); without them the head steps at 20 Hz.
    void Promise.all([import("@moon-cleanup/sim"), import("@moon-cleanup/game-data")])
      .then(([sim, data]) => {
        if (!this.disposed) this.feed.setToolStrokes(sim.createSimConfig(data.loadGameData()).tools);
      })
      .catch((error: unknown) => console.warn("[avatar] tool stroke shapes unavailable:", error));
    const roots = ctx.services.get("sceneRoots");
    this.camera = roots.camera;
    roots.world.add(this.view.root);
    // Held-tool models join the pipeline warm-up (first-use compile hitch after Clock In, perf pass 2026-11-19).
    const fpTool = this.view.fpTool;
    const world = roots.world;
    // The full-body custodian (third person, `V`) is spawned only when the host's animator binds, after the boot warm-up:
    // a stand-in from the same cast draws every LOD level (and its shadow) during each warm-up instead (perf pass
    // 2026-11-19: 317-617 ms gaps on the first `V`).
    this.offWarmup = ctx.services.get("renderer").addWarmupSource((active) => {
      fpTool.setWarmup(active);
      this.setCustodianWarmup(active, world);
    });
    const hosts = ctx.services.get("roomHost");
    this.bindHost(hosts.current);
    this.offHost = hosts.onChange((host) => this.bindHost(host));
  }

  private warmCustodian: ReturnType<BlockoutCast["spawn"]> | null = null;

  private setCustodianWarmup(active: boolean, world: import("three/webgpu").Object3D): void {
    if (active) {
      if (this.warmCustodian !== null) return;
      const stand = this.cast.spawn(0);
      stand.lod.autoUpdate = false;
      for (const level of stand.lod.levels) level.object.visible = true;
      stand.object.traverse((child) => {
        child.frustumCulled = false;
      });
      world.add(stand.object);
      this.warmCustodian = stand;
    } else if (this.warmCustodian !== null) {
      this.warmCustodian.dispose();
      this.warmCustodian = null;
    }
  }

  private bindHost(host: RoomHost | null): void {
    this.offShift?.();
    this.offShift = null;
    this.feed.resetFrom(host);
    if (host?.kind === "local")
      this.offShift = host.onShiftState((state) => {
        const me = state.players.find((p) => p.slot === 0);
        if (me !== undefined) this.feed.setTool(me.equippedTool);
      });
  }

  update(frame: FrameInfo): void {
    this.animation.update(frame);
    this.drainAnimEvents();
    // At the Trundle the chase camera shows the custodian pushing (hidden again while the camera is near the helmet).
    this.view.hideLocal = this.gameplay.rig.mode === "first" && this.gameplay.drive.camera.blend01 < 0.5;
    this.view.fpTool.reducedMotion = this.gameplay.rig.settings.reducedMotion;
    this.view.update(frame.dt, this.camera, this.heightPx);
  }

  resize(size: ViewportSize): void {
    this.heightPx = size.heightCssPx;
  }

  /**
   * Presentation events of the own walking avatar (pooled records, drained once per frame): foot plants -> footstep audio
   * (+ the dust puff that follows the bus event), stroke reversal / tool contact / landing -> small camera kicks. Never
   * touches the sim; the rig drops kicks under reduced motion.
   */
  private drainAnimEvents(): void {
    const events = this.animation.events;
    const n = events.length;
    const feed = this.feed;
    if (n === 0 || !feed.onFoot) return;
    const gameplay = this.gameplay;
    const k = CAMERA_KICK;
    for (let i = 0; i < n; i++) {
      const e = events.at(i);
      if (e.slot !== SOLO_AVATAR_SLOT) continue;
      switch (e.type) {
        case ANIM_EVENT.footPlanted:
          feed.audio?.step(e.value);
          break;
        case ANIM_EVENT.toolTurn:
          gameplay.kickCamera(k.turnPitchRad, e.value * k.turnYawRad);
          break;
        case ANIM_EVENT.toolContact:
          if (e.code === 1) gameplay.kickCamera(k.contactPitchRad, 0);
          break;
        case ANIM_EVENT.landed:
          if (e.value >= k.landMinMps) {
            const nod = k.landBaseRad + e.value * k.landPerMpsRad;
            gameplay.kickCamera(-(nod > k.landMaxRad ? k.landMaxRad : nod), 0);
          }
          break;
        default:
          break;
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.offHost?.();
    this.offWarmup?.();
    this.warmCustodian?.dispose();
    this.warmCustodian = null;
    this.offShift?.();
    this.offHost = null;
    this.offShift = null;
    this.view.dispose();
    this.cast.dispose();
    this.animation.dispose();
    this.camera = null;
  }
}

export { BlockoutCast };
