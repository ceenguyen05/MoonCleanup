// Own Trundle presentation wiring (M1-W7-T02): a cold chunk that wraps the gameplay module and drives a
// TrundlePresenter from the driven chassis (predicted drive view) or, after a Motor Pool call, the parked pose of the
// local host's 10 Hz read-out. Presentation only; nothing here decides gameplay.

import type { ClientModule, FrameInfo, ModuleContext, RoomHost } from "@moon-cleanup/shared";
import type { GameplayModule, RenderMapper } from "../gameplay";
import { TrundleMotion } from "../animation/trundle-motion";
import { TrundlePoseOut, TrundlePresenter, type TrundlePoseSource } from "../visuals/vfx/vehicles";
import { RemoteTrundles, type RemoteTrundleSource } from "./remote-trundles";
import type { MarkVehicle } from "./moments-port";
import type { ClientServices } from "./services";

interface HostReadoutsView {
  readonly vehicleMotion?: {
    readonly kindId?: string;
    readonly workIntensity01: number;
    readonly lights?: boolean;
    readonly load01?: number;
  } | null;
  readonly parkedVehicle?: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly fx: number;
    readonly fy: number;
    readonly fz: number;
  } | null;
}

/** Pose source: seated = the drive view's chassis; else the parked read-out pose; else nothing. */
export function createTrundleSource(gameplay: GameplayModule, host: () => RoomHost | null): TrundlePoseSource {
  return {
    read(out: TrundlePoseOut): boolean {
      const h = host();
      const readouts =
        h !== null && h.kind === "local" && "readouts" in h ? (h as { readouts: HostReadoutsView }).readouts : null;
      if (gameplay.drive.isActive || gameplay.drive.engaged) {
        // Another kind (Skiff, Carryall, Bulldust, Behemoth) is drawn by the vehicle kit presenter, not the Trundle.
        const seatedKind = readouts?.vehicleMotion?.kindId;
        if (seatedKind !== undefined && seatedKind !== "" && seatedKind !== "vehicle.trundle") return false;
        const v = gameplay.drive.vehiclePose;
        out.px = v.px;
        out.py = v.py;
        out.pz = v.pz;
        out.fx = v.fx;
        out.fy = v.fy;
        out.fz = v.fz;
        out.speed = v.speed;
        out.work01 = readouts?.vehicleMotion?.workIntensity01 ?? 0;
        out.lights = readouts?.vehicleMotion?.lights === true;
        out.hopper01 = readouts?.vehicleMotion?.load01 ?? 0;
        // Ground slope and air state straight from the predicted sim vehicle (suspension visuals), when it runs.
        const vs = gameplay.seated.vehicleState;
        out.simGround = vs !== null;
        if (vs !== null) {
          out.slopeF = vs.slopeF;
          out.slopeR = vs.slopeR;
          out.airborne = vs.moveState !== 0;
        }
        return true;
      }
      const p = readouts?.parkedVehicle;
      if (p === undefined || p === null) return false;
      out.px = p.x;
      out.py = p.y;
      out.pz = p.z;
      out.fx = p.fx;
      out.fy = p.fy;
      out.fz = p.fz;
      out.speed = 0;
      out.work01 = 0;
      out.lights = false;
      out.hopper01 = 0;
      out.simGround = false;
      return true;
    },
  };
}

/** The online room and local actor slot, for drawing other players' Trundles (absent / null room in solo). */
export interface RemoteTrundleWiring {
  readonly room: () => RemoteTrundleSource | null;
  readonly ownSlot: () => number;
}

export function withTrundle(
  gameplay: GameplayModule,
  mapper: RenderMapper,
  host: () => RoomHost | null,
  remote?: RemoteTrundleWiring,
): ClientModule<ClientServices> {
  let presenter: TrundlePresenter | null = null;
  let others: RemoteTrundles | null = null;
  let renderer: ModuleContext<ClientServices>["services"] | null = null;
  // Body spring / steer lean / intake spin (M1-W8-T02) on the own presenter's parts, from the same pose source.
  const source = createTrundleSource(gameplay, host);
  const motion = new TrundleMotion();
  const motionPose = new TrundlePoseOut();
  const offs: (() => void)[] = [];
  if (import.meta.env.DEV) (globalThis as { __mcTrundleMotion?: TrundleMotion }).__mcTrundleMotion = motion;
  const mine = (slot: number): boolean => slot === (remote?.ownSlot() ?? 0) || remote?.room() == null;
  return {
    id: "gameplay",
    init: async (ctx) => {
      await gameplay.init(ctx);
      const roots = ctx.services.get("sceneRoots");
      presenter = new TrundlePresenter(source, mapper);
      presenter.attach(roots.world, roots.vfx);
      const bus = ctx.services.get("eventBus");
      offs.push(
        bus.on("vehicle.entered", (p) => {
          if (mine(p.actorSlot)) motion.kickEnter();
        }),
        bus.on("vehicle.exited", (p) => {
          if (mine(p.actorSlot)) motion.kickExit();
        }),
      );
      if (remote !== undefined) {
        others = new RemoteTrundles(mapper);
        others.attach(roots.world, roots.vfx);
        others.reducedMotion = () => gameplay.rig.settings.reducedMotion;
      }
      renderer = ctx.services;
    },
    update: (frame: FrameInfo) => {
      gameplay.update(frame);
      const gpu = renderer?.get("renderer").renderer ?? null;
      presenter?.update(frame.dt, gpu);
      if (presenter !== null) {
        // Settings > Reduce motion (or the OS setting) is mirrored on the on-foot rig by the gameplay module.
        motion.reducedMotion = gameplay.rig.settings.reducedMotion;
        if (source.read(motionPose)) motion.update(presenter.parts, motionPose, frame.dt);
        else motion.reset();
      }
      // Other players' Trundles: the room is null in solo (one call, one null check).
      if (others !== null && remote !== undefined) others.update(frame.dt, remote.room(), remote.ownSlot(), gpu);
    },
    dispose: () => {
      for (const off of offs) off();
      offs.length = 0;
      others?.dispose();
      others = null;
      presenter?.dispose();
      presenter = null;
      gameplay.dispose();
    },
  };
}

/**
 * Own Trundle as a footprints / wheel-track vehicle (dust marks): the presenter's pose source mapped exactly like
 * `TrundlePresenter.update` (point, heading as a render-space direction). False while no Trundle is shown.
 */
export function createTrundleMarksVehicle(
  source: TrundlePoseSource,
  mapper: RenderMapper,
): (out: MarkVehicle) => boolean {
  const pose = new TrundlePoseOut();
  const src = new Float64Array(3);
  const dst = new Float64Array(3);
  return (out) => {
    if (!source.read(pose)) return false;
    src[0] = pose.px;
    src[1] = pose.py;
    src[2] = pose.pz;
    mapper.point(src, 0, dst, 0);
    out.x = dst[0]!;
    out.z = dst[2]!;
    src[0] = pose.fx;
    src[1] = pose.fy;
    src[2] = pose.fz;
    mapper.direction(src, 0, dst, 0);
    const l = Math.hypot(dst[0]!, dst[2]!);
    out.fwdX = l > 1e-6 ? dst[0]! / l : 0;
    out.fwdZ = l > 1e-6 ? dst[2]! / l : 1;
    out.work01 = pose.work01;
    return true;
  };
}
