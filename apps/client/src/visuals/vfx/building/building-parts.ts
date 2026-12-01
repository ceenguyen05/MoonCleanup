// Shape resolution shared by the placed-piece views and the blueprint ghost: catalogue id (or bare kit shape) -> kit, body
// piece, extra parts (lamp lens, gate leaf, banner cloth, Shine screen, glass pane) and world-space anchors. Pure: no GPU.

import {
  DECK_MODEL_THICKNESS_M,
  buildingShapeOf,
  type BuildingKit,
  type BuildingKitId,
  type BuildingPiece,
} from "./building-kits";

export type PartRole = "body" | "glass" | "lens" | "screen" | "leaf" | "cloth";

export interface PartRef {
  readonly role: PartRole;
  readonly piece: BuildingPiece;
}

/** Extra kit pieces drawn with a shape (modelled about the same origin; leaf and cloth about their own pivot). */
const EXTRA_PARTS: Readonly<Record<string, readonly { readonly role: PartRole; readonly piece: string }[]>> = {
  lamp_pylon: [{ role: "lens", piece: "lamp_pylon_lens" }],
  handrail_swing_gate: [{ role: "leaf", piece: "handrail_swing_gate_leaf" }],
  brightside_banner: [{ role: "cloth", piece: "brightside_banner_cloth" }],
  panel_shine_display_4m: [{ role: "screen", piece: "panel_shine_display_screen_4m" }],
};

export interface ResolvedShape {
  readonly kitId: BuildingKitId;
  /** Kit shape name (`deck_square_2m`). */
  readonly shape: string;
  /** Instance Y scale (deck thickness). */
  readonly scaleY: number;
}

/**
 * `idOrShape` is a `build-pieces.json` id (`piece.deck_square_2m_t050`) or a bare kit shape. `thicknessM` overrides the
 * thickness suffix for flat deck plates (ramps are never scaled). Null for shapes without a model here.
 */
export function resolveShape(idOrShape: string, thicknessM?: number): ResolvedShape | null {
  const found = buildingShapeOf(idOrShape);
  if (found === null) return null;
  let scaleY = found.scaleY;
  if (
    thicknessM !== undefined &&
    thicknessM > 0 &&
    found.kit === "building_decks" &&
    !found.shape.startsWith("deck_ramp")
  ) {
    scaleY = thicknessM / DECK_MODEL_THICKNESS_M;
  }
  return { kitId: found.kit, shape: found.shape, scaleY };
}

/** Body piece first, then every extra the kit actually contains. Null when the kit lacks the body. */
export function resolveParts(kit: BuildingKit, shape: string): PartRef[] | null {
  const body = kit.pieces.get(shape);
  if (body === undefined) return null;
  const parts: PartRef[] = [{ role: "body", piece: body }];
  if (body.glass.length > 0) parts.push({ role: "glass", piece: body });
  for (const extra of EXTRA_PARTS[shape] ?? []) {
    const piece = kit.pieces.get(extra.piece);
    if (piece !== undefined) parts.push({ role: extra.role, piece });
  }
  return parts;
}

export interface WorldAnchor {
  readonly name: string;
  x: number;
  y: number;
  z: number;
}

/** Writes the world position of every anchor of `piece` for a placement (yaw about +Y, Y scaled by `scaleY`). */
export function worldAnchors(
  piece: BuildingPiece,
  x: number,
  y: number,
  z: number,
  yaw: number,
  scaleY: number,
  out: WorldAnchor[],
): void {
  out.length = 0;
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  for (const [name, a] of piece.anchors) {
    out.push({ name, x: x + a.x * c + a.z * s, y: y + a.y * scaleY, z: z - a.x * s + a.z * c });
  }
}
