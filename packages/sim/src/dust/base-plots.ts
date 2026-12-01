// The plots the home base stands on (2026-11-24): nothing to sweep there, so they start Empty. Shared by every host through
// `createRoomDustLedger` (pure, deterministic; construction time only).
import type { PlotGrid, PlotId } from "@moon-cleanup/shared";
import {
  BASE_HALL,
  outpostLocalToUnit,
  VEHICLE_YARD,
  vehicleYardPoint,
  WORLD_CONTENT,
  type VehicleYardDef,
} from "@moon-cleanup/game-data";
import { landingApronPlots } from "../room/landing-apron";

/** Deck in front of the garage (metres along the yard's forward axis) that also covers the ground. */
const FORECOURT_M = 1;
/** Sample spacing over the garage deck; plots are about 18 m across. */
const STEP_M = 0.5;

/** Fills `out` with the plots under the garage deck of `yard`. */
function addYardPlots(out: Set<number>, grid: PlotGrid, moonRadiusM: number, yard: VehicleYardDef): void {
  const pad = WORLD_CONTENT.outposts.find((o) => o.id === yard.outpostId);
  if (pad === undefined) return;
  const w = yard.garageHalfWidthM + yard.wallThicknessM / 2;
  const b = yard.garageDepthM + yard.wallThicknessM / 2;
  const nf = Math.ceil((b + FORECOURT_M) / STEP_M);
  const nr = Math.ceil((2 * w) / STEP_M);
  for (let i = 0; i <= nf; i++) {
    for (let k = 0; k <= nr; k++) {
      const q = vehicleYardPoint(-b + ((b + FORECOURT_M) * i) / nf, -w + (2 * w * k) / nr, yard);
      out.add(grid.plotAt(outpostLocalToUnit(pad, q.eastM, q.northM, moonRadiusM)));
    }
  }
}

/**
 * Plots under CleanUp Crew HQ (the plot of `home` and `rings` rings around it) and, when `home` is the HQ's outpost, under
 * the Vehicle Yard's garage. Never a Landing Apron plot. Sorted; allocates.
 */
export function homeBasePlots(
  grid: PlotGrid,
  home: { readonly x: number; readonly y: number; readonly z: number },
  rings: number,
  apronCount: number,
  moonRadiusM: number,
): readonly number[] {
  const l = Math.sqrt(home.x * home.x + home.y * home.y + home.z * home.z) || 1;
  const dir = { x: home.x / l, y: home.y / l, z: home.z / l };
  const centre = grid.plotAt(dir);
  const out = new Set<number>([centre]);
  let edge: number[] = [centre];
  for (let r = 0; r < rings; r++) {
    const next: number[] = [];
    for (const p of edge) {
      const around = grid.neighbors(p as PlotId);
      for (let i = 0; i < around.length; i++) {
        const n = around[i]!;
        if (out.has(n)) continue;
        out.add(n);
        next.push(n);
      }
    }
    edge = next;
  }
  const hq = WORLD_CONTENT.outposts.find((o) => o.id === BASE_HALL.outpostId);
  if (hq !== undefined && grid.plotAt(outpostLocalToUnit(hq, 0, 0, moonRadiusM)) === centre) {
    addYardPlots(out, grid, moonRadiusM, VEHICLE_YARD);
  }
  for (const p of landingApronPlots(grid, dir, apronCount)) out.delete(p);
  return [...out].sort((a, b) => a - b);
}
