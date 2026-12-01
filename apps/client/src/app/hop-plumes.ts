// Hop Pack plumes on the visuals module (M2-W2-T03): a thin wrapper that owns a `HopPlumes` layer in `roots.vfx`, fires a
// burst on the own avatar's jump (when the suit owns a Hop Pack) and on every spent Hop charge in the air, and a landing
// puff when it comes down. Flat worksite only (the plume pool assumes +Y up), like the juicy moments: the caller passes
// the moments' own-avatar port (render-space feet and heading) and nothing is wrapped without it.
// Triggers: `avatar.jumped` / `avatar.landed` (own actor; the avatar audio emitter publishes them, so they need audio on)
// and the HUD `suit.hop.bursts` slice dropping (10 Hz, works without audio).

import type { ClientModule, ModuleContext, UiStore } from "@moon-cleanup/shared";
import { HopPlumes } from "../visuals/vfx/suit";
import type { SparkEmission } from "../visuals/vfx/sparks";
import type { AvatarSample } from "../visuals/vfx/moments/moments-rig";
import type { ClientServices } from "./services";

export interface HopPlumesWiring {
  /** Own avatar feet and heading in render space (the moments port's `avatar`). */
  readonly avatar: (out: AvatarSample) => boolean;
  readonly ownSlot: () => number;
  readonly store: Pick<UiStore, "getState">;
}

const BURST_DEDUPE_S = 0.3;

/**
 * A footfall's dust puff: a few grey grains kicked low and wide, gone in a fifth of a second (soft, below the bloom
 * threshold). Drawn on the plumes' own spark layer; steps slower than `STEP_PUFF_MIN_SPEED01` leave none.
 */
export const STEP_DUST: SparkEmission = {
  count: 3,
  speedMin: 0.35,
  speedMax: 0.9,
  cone: 1.1,
  lifeMin: 0.14,
  lifeMax: 0.24,
  size0: 0.03,
  size1: 0.16,
  gravity: 0,
  stretchS: 0,
  color: [0.5, 0.47, 0.43],
  radiance: 0.4,
  scatter: 0.05,
};
export const STEP_PUFF_MIN_SPEED01 = 0.3;

export function withHopPlumes(
  visuals: ClientModule<ClientServices>,
  wiring: HopPlumesWiring,
): ClientModule<ClientServices> {
  let plumes: HopPlumes | null = null;
  let ctx: ModuleContext<ClientServices> | null = null;
  const offs: (() => void)[] = [];
  const sample: AvatarSample = { x: 0, y: 0, z: 0, dirX: 0, dirZ: 1 };
  let clock = 0;
  let lastBurstAt = -1;
  let lastBursts = -1;
  let hopped = false;
  let takeoffY = 0;

  const level = (): number => {
    const hop = wiring.store.getState().suit.hop;
    return hop === null ? 0 : Math.max(1, Math.min(3, hop.max));
  };
  const burst = (): void => {
    const lv = level();
    if (plumes === null || lv === 0 || !wiring.avatar(sample)) return;
    if (!hopped) takeoffY = sample.y;
    hopped = true;
    lastBurstAt = clock;
    plumes.burst(sample.x, sample.y, sample.z, Math.atan2(sample.dirX, sample.dirZ), lv, takeoffY);
  };

  return {
    id: visuals.id,
    async init(c) {
      await visuals.init(c);
      ctx = c;
      plumes = new HopPlumes();
      plumes.attachTo(c.services.get("sceneRoots").vfx);
      const bus = c.services.get("eventBus");
      offs.push(
        bus.on("avatar.jumped", (e) => {
          if (e.actorSlot === wiring.ownSlot()) burst();
        }),
        // Footfall dust at the own avatar's feet (the animator's foot plants, via the avatar audio emitter).
        bus.on("avatar.stepped", (e) => {
          if (e.actorSlot !== wiring.ownSlot() || plumes === null || e.speed01 < STEP_PUFF_MIN_SPEED01) return;
          if (wiring.avatar(sample))
            plumes.pool.emitBurst(sample.x, sample.y + 0.03, sample.z, 0, 1, 0, sample.y, STEP_DUST);
        }),
        bus.on("avatar.landed", (e) => {
          if (e.actorSlot !== wiring.ownSlot() || !hopped || plumes === null) return;
          hopped = false;
          if (wiring.avatar(sample)) plumes.land(sample.x, sample.y, sample.z, sample.y);
        }),
      );
    },
    update(frame) {
      visuals.update(frame);
      clock += frame.dt;
      const hop = wiring.store.getState().suit.hop;
      const bursts = hop === null ? -1 : hop.bursts;
      // A charge spent while the last burst is not just the takeoff one: an air boost.
      if (lastBursts >= 0 && bursts >= 0 && bursts < lastBursts && clock - lastBurstAt > BURST_DEDUPE_S) burst();
      lastBursts = bursts;
      const renderer = ctx?.services.get("renderer").renderer ?? null;
      if (plumes !== null && renderer !== null) plumes.update(frame.dt, renderer);
    },
    resize(size) {
      visuals.resize?.(size);
    },
    dispose() {
      for (const off of offs.splice(0)) off();
      plumes?.dispose();
      plumes = null;
      ctx = null;
      visuals.dispose();
    },
  };
}
