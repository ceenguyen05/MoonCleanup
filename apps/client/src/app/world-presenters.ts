// Cold chunk of the world presenters (vehicle kits, robots, logistics, production, building): they pull the heavy
// visuals/vfx kits, so boot loads this module with a dynamic import instead of linking it into the entry chunk. The chunk
// is awaited before the gameplay module is registered, so every view still exists (and is covered by the renderer
// warm-up / Play gate) before the first frame; behaviour is unchanged.

import type { ClientModule, RoomHost } from "@moon-cleanup/shared";
import type { GameplayModule, RenderMapper } from "../gameplay";
import type { AudioModule } from "../audio";
import type { ClientServices } from "./services";
import { createVehicleKitLibrary, type VehicleKitLibrary } from "./vehicle-kits";
import { withVehicleKits, type RemoteKitRoom } from "./vehicle-kit-presenter";
import { RobotPresenter, withRobots } from "./robot-presenter";
import { LogisticsPresenter, withLogistics } from "./logistics-presenter";
import { BuildingPresenter, withBuilding } from "./building-presenter";
import { ProductionPresenter } from "./production-presenter";

export interface WorldPresenterDeps {
  readonly gameplay: GameplayModule;
  /** Gameplay wrapped by the Trundle layer (or gameplay itself). */
  readonly withTrundled: ClientModule<ClientServices>;
  readonly mapper: RenderMapper;
  readonly host: () => RoomHost | null;
  readonly online: RemoteKitRoom;
  readonly readoutSlot: () => number;
  readonly report: (source: string, error: unknown) => void;
  readonly audio: AudioModule<ClientServices> | null;
  readonly onGateLoad: (load01: number) => void;
  readonly building: { readonly pieceIds: readonly string[]; readonly finishIds: readonly string[] };
  readonly buildingStep: (dt: number, time: number) => void;
}

export interface WorldPresenters {
  readonly module: ClientModule<ClientServices>;
  readonly robot: RobotPresenter;
  readonly logistics: LogisticsPresenter;
  readonly production: ProductionPresenter;
  readonly building: BuildingPresenter;
  readonly vehicleKits: VehicleKitLibrary;
}

export function createWorldPresenters(d: WorldPresenterDeps): WorldPresenters {
  const vehicleKits = createVehicleKitLibrary(d.report);
  const withVehicles = withVehicleKits(
    d.withTrundled,
    vehicleKits,
    d.gameplay,
    d.mapper,
    d.host,
    d.readoutSlot,
    d.online,
  );
  // Receiving Gates (Bale Chute position): the same sell points the sim was built with (world content layout).
  let robotGates: readonly { readonly kind?: string; readonly x: number; readonly y: number; readonly z: number }[] =
    [];
  void Promise.all([import("@moon-cleanup/sim"), import("@moon-cleanup/game-data")])
    .then(([sim, data]) => {
      robotGates = sim.worldSellPoints(data.WORLD_CONTENT, data.loadGameData().world.moonRadiusM);
    })
    .catch((error: unknown) => d.report("robot gate placement", error));
  const robot = new RobotPresenter(d.mapper, d.host, d.report, { audio: d.audio, gates: () => robotGates });
  robot.reducedMotion = () => d.gameplay.rig.settings.reducedMotion;
  const logistics = new LogisticsPresenter(d.mapper, d.host, d.report, { audio: d.audio, onGateLoad: d.onGateLoad });
  logistics.reducedMotion = robot.reducedMotion;
  // Kiln, Sinterer, Remote Assay, power pieces and Power Poles share the logistics presenter's ProductionViews.
  const production = new ProductionPresenter(d.mapper, logistics.views);
  logistics.attachExtra(production);
  const building = new BuildingPresenter(d.mapper, d.host, d.report, d.building);
  const module = withBuilding(withLogistics(withRobots(withVehicles, robot), logistics), building, (frame) =>
    d.buildingStep(frame.dt, frame.time),
  );
  return { module, robot, logistics, production, building, vehicleKits };
}
