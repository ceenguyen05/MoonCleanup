import type { ClientModule, ModuleContext } from "@moon-cleanup/shared";
import { WORLD_CONTENT } from "@moon-cleanup/game-data";
import { worldSellPoints, type SellPoint } from "@moon-cleanup/sim";
import {
  disposeOutpostKit,
  loadOutpostKit,
  MonumentView,
  OutpostMachines,
  OutpostView,
  type OutpostKit,
  type OutpostMapper,
  type StoredVehicleRow,
} from "../visuals/outpost";
import type { ClientServices } from "./services";

/**
 * The sim's own sell points (`worldSellPoints`, home outpost first) for the home outpost only: its Assay Counter and the
 * Receiving Gates that follow it, up to the next outpost's counter. The view lays out one outpost around one counter.
 */
function homeOutpostSellPoints(radius: number): SellPoint[] {
  const all = worldSellPoints(WORLD_CONTENT, radius);
  const next = all.findIndex((point, i) => i > 0 && point.kind === "assay_counter");
  return next < 0 ? all : all.slice(0, next);
}

/**
 * Monument tier from the current host's Brightside read-out (Solo worker host, 10 Hz), or null when the host has none
 * (remote room: the view then runs on `monument.tier_built` / `progression.state_changed` alone).
 */
function readoutMonumentTier(host: unknown): number | null {
  if (host === null || typeof host !== "object" || !("readouts" in host)) return null;
  const readouts = (host as { readouts?: { progression?: { state?: { monumentTier?: unknown } } | null } }).readouts;
  const tier = readouts?.progression?.state?.monumentTier;
  return typeof tier === "number" ? tier : null;
}

/**
 * Motor Pool rows of the current host's read-out (Solo worker or remote room), or null when it has none: what the Vehicle
 * Yard parks in its bays. Returns the host's own array, so an unchanged read-out is an identity check for the view.
 */
function readoutStoredVehicles(host: unknown): readonly StoredVehicleRow[] | null {
  if (host === null || typeof host !== "object" || !("readouts" in host)) return null;
  const rows = (host as { readouts?: { motorPool?: unknown } | null }).readouts?.motorPool;
  return Array.isArray(rows) ? (rows as readonly StoredVehicleRow[]) : null;
}

/** Sun elevation (degrees) of the visuals' look state, or null when the module has none (tests, other scenes). */
function sunElevationOf(visuals: unknown): number | null {
  const state = (visuals as { state?: { sunElevationDeg?: unknown } | null }).state;
  return typeof state?.sunElevationDeg === "number" ? state.sunElevationDeg : null;
}

/** Lazy gameplay-only wrapper: preserves the visuals lifecycle and survives a renderer replacement or late load. */
export function withOutpost(
  visuals: ClientModule<ClientServices>,
  mapper: OutpostMapper,
  radius: number,
  flat: boolean,
  report: (source: string, error: unknown) => void,
): ClientModule<ClientServices> {
  let context: ModuleContext<ClientServices> | null = null;
  let kit: OutpostKit | null = null;
  let view: OutpostView | null = null;
  // Machine motion overlays (M1-W8-T02): Assay decks / flaps, Gate scanner + shutter, Railshot, Motor Pool door.
  let machines: OutpostMachines | null = null;
  // Brightside Monument (custom progression): 7 procedural tiers west of the Assay Counter, built up per `monument_build`.
  let monument: MonumentView | null = null;
  let generation = 0;
  let off: (() => void) | null = null;
  const clear = (): void => {
    monument?.dispose();
    monument = null;
    machines?.dispose();
    machines = null;
    view?.dispose();
    view = null;
    if (kit) disposeOutpostKit(kit);
    kit = null;
  };
  const load = (): void => {
    const current = ++generation;
    clear();
    const renderer = context?.services.get("renderer").renderer;
    if (!renderer) return;
    // The pipeline warm-up waits for the Outpost (perf pass 2026-11-19: on WebGL2 its gate, dump plate and machine
    // programs compiled after warm-up, 10 late pipelines and 0.4-0.8 s hitches right after Clock In).
    const releaseWarmup = context?.services.get("renderer").holdWarmup?.() ?? null;
    void loadOutpostKit(renderer)
      .then((loaded) => {
        if (current !== generation || !context) {
          disposeOutpostKit(loaded);
          return;
        }
        kit = loaded;
        const points = homeOutpostSellPoints(radius);
        view = new OutpostView(loaded, points, radius, mapper, flat);
        const roots = context.services.get("sceneRoots");
        roots.world.add(view.root);
        // Before the first draw: the preset decides the hall's lamp, and the warm-up must compile with it.
        view.applyQuality(context.services.get("quality").current);
        view.update(roots.camera);
        machines = new OutpostMachines(view, context.services.get("eventBus"));
        machines.update(0, roots.camera);
        const services = context.services;
        monument = new MonumentView(view, points, radius, services.get("eventBus"), () =>
          readoutMonumentTier(services.get("roomHost").current),
        );
        monument.update(0, roots.camera);
      })
      .catch((error: unknown) => {
        if (current === generation && context) report("Outpost Boreal assets", error);
      })
      .finally(() => releaseWarmup?.());
  };
  return {
    id: visuals.id,
    async init(ctx) {
      await visuals.init(ctx);
      context = ctx;
      off = ctx.services.get("renderer").onRecreated(load);
      load();
    },
    update(frame) {
      visuals.update(frame);
      if (context && view) {
        const camera = context.services.get("sceneRoots").camera;
        view.applyQuality(frame.quality); // identity check per frame; Low: no outpost shadows, lite materials
        const sun = sunElevationOf(visuals);
        if (sun !== null) view.setSunElevation(sun);
        view.setStoredVehicles(readoutStoredVehicles(context.services.get("roomHost").current));
        view.update(camera);
        machines?.update(frame.dt, camera);
        monument?.update(frame.dt, camera);
      }
    },
    resize(size) {
      visuals.resize?.(size);
    },
    dispose() {
      ++generation;
      off?.();
      off = null;
      context = null;
      clear();
      visuals.dispose();
    },
  };
}
