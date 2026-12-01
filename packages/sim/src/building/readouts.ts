// Allocation-free read-outs of placed structures (visuals / UI fill one reused instance per slot).

import type { BuildCategory } from "./tuning";

export class StructureReadout {
  structureId = 0;
  pieceId = "";
  category: BuildCategory = "deck";
  finishId = "";
  finish = 0;
  tint = 0;
  /** Placed mirrored (gun mirror toggle; presentation flag, footprint unchanged). */
  mirror = false;
  /** Base centre, moon-centred metres. */
  x = 0;
  y = 0;
  z = 0;
  /** Unit heading (piece forward / depth axis) and up. */
  fx = 0;
  fy = 0;
  fz = 0;
  ux = 0;
  uy = 0;
  uz = 0;
  widthM = 0;
  depthM = 0;
  heightM = 0;
  /** Placement record (plot-local cm, 15 degree rot step, absolute base height cm). */
  plotId = 0;
  uCm = 0;
  vCm = 0;
  rot = 0;
  hCm = 0;
  /** "settling" while the footprint settles (dust cleared at the end), else "built". */
  state: "settling" | "built" = "built";
  settle01 = 1;
  /** Author slot (-1 none). */
  authorSlot = -1;
  paidLm = 0;
}

export class BuildingSummaryReadout {
  structures = 0;
  capacity = 0;
  settling = 0;
  /** Lumens paid for every standing piece (total Reclaim value). */
  valueLm = 0;
}

/** Placement preview (ghost): snapped pose and validity, without placing. */
export class BuildPreviewReadout {
  valid = false;
  /** Reject code when invalid ("" when valid). */
  code = "";
  snapped = false;
  plotId = 0;
  uCm = 0;
  vCm = 0;
  rot = 0;
  hCm = 0;
  x = 0;
  y = 0;
  z = 0;
  fx = 0;
  fy = 0;
  fz = 0;
  priceLm = 0;
  settleS = 0;
}
