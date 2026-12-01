// Micrometeor shower presentation on the visuals module (M4-21): a thin wrapper that owns a `MeteorShower` layer in
// `roots.vfx`, follows the room host's `hazard.shower` / `hazard.impact` events (directly, like the HUD writer, so it
// works with audio off), scales streak counts by the quality preset, honours reduced motion (fewer, shorter streaks;
// no camera shake is ever added) and plays a soft far-off ground thump per decorative impact. Flat worksite only (the
// spark pool assumes +Y up), like the Hop Pack plumes: the caller passes the moments' own-avatar port.

import type { ClientModule, ModuleContext, RoomHost, RoomSimEvent, Unsubscribe } from "@moon-cleanup/shared";
import { MeteorShower } from "../visuals/vfx/meteor";
import type { AvatarSample } from "../visuals/vfx/moments/moments-rig";
import type { AudioModule, PlayOptions } from "../audio";
import type { ClientServices } from "./services";

type CuePlayParams = NonNullable<Parameters<AudioModule<ClientServices>["play"]>[1]>;

/** The slice of the audio module this wiring uses. */
export interface MeteorAudioPort {
  play(id: "hazard.impact_thump", params: CuePlayParams, opts?: PlayOptions): boolean;
}

export interface MeteorShowerWiring {
  /** Own avatar feet and heading in render space (the moments port's `avatar`). */
  readonly avatar: (out: AvatarSample) => boolean;
  readonly ownSlot: () => number;
  readonly host: () => RoomHost | null;
  readonly reducedMotion: () => boolean;
  readonly audio: () => MeteorAudioPort | null;
}

/** Ground thumps travel slower than light: a small delay per metre sells the distance. */
const THUMP_DELAY_S_PER_M = 1 / 900;
const THUMP_PARAMS: CuePlayParams = {};

export function withMeteorShower(
  visuals: ClientModule<ClientServices>,
  wiring: MeteorShowerWiring,
): ClientModule<ClientServices> {
  let shower: MeteorShower | null = null;
  let ctx: ModuleContext<ClientServices> | null = null;
  let boundHost: RoomHost | null = null;
  let offHost: Unsubscribe | null = null;
  const sample: AvatarSample = { x: 0, y: 0, z: 0, dirX: 0, dirZ: 1 };
  const thumpOpts: { gain: number; pan: number; distanceM: number; delayS: number } = {
    gain: 1,
    pan: 0,
    distanceM: 10,
    delayS: 0,
  };

  const onEvent = (event: RoomSimEvent): void => {
    if (shower === null) return;
    if (event.name === "hazard.shower") shower.onPhase(event.payload.phase, event.payload.leadS);
    else if (event.name === "hazard.impact" && event.payload.actorSlot === wiring.ownSlot()) shower.ownHit();
  };
  const bind = (host: RoomHost | null): void => {
    if (host === boundHost) return;
    offHost?.();
    offHost = null;
    boundHost = host;
    shower?.onPhase("ended");
    if (host !== null) offHost = host.onEvent(onEvent);
  };

  return {
    id: visuals.id,
    async init(c) {
      await visuals.init(c);
      ctx = c;
      shower = new MeteorShower();
      shower.attachTo(c.services.get("sceneRoots").vfx);
      shower.onImpact = (dx, dz, dist) => {
        const audio = wiring.audio();
        if (audio === null || dist < 1e-3) return;
        // Pan from the facing: right = facing x up = (-dirZ, 0, dirX).
        thumpOpts.pan = (dx * -sample.dirZ + dz * sample.dirX) / dist;
        thumpOpts.distanceM = dist;
        thumpOpts.delayS = dist * THUMP_DELAY_S_PER_M;
        thumpOpts.gain = dist < 5 ? 1 : 0.8;
        audio.play("hazard.impact_thump", THUMP_PARAMS, thumpOpts);
      };
      bind(wiring.host());
    },
    update(frame) {
      visuals.update(frame);
      const s = shower;
      if (s === null || ctx === null) return;
      bind(wiring.host());
      s.preset = ctx.services.get("quality").current.preset;
      s.reducedMotion = wiring.reducedMotion();
      if (s.schedule.phase === "idle" && !s.layer.pool.busy) return;
      if (!wiring.avatar(sample)) return;
      s.update(frame.dt, sample.x, sample.y, sample.z, ctx.services.get("renderer").renderer ?? null);
    },
    resize(size) {
      visuals.resize?.(size);
    },
    dispose() {
      offHost?.();
      offHost = null;
      boundHost = null;
      shower?.dispose();
      shower = null;
      ctx = null;
      visuals.dispose();
    },
  };
}
