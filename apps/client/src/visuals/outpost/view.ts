import { Group, LOD, Matrix4, Mesh, Texture, Vector3, type Camera, type Material, type Object3D } from "three/webgpu";
import { BASE_HALL, type BaseCounterKind } from "@moon-cleanup/game-data";
import type { QualitySettings } from "@moon-cleanup/shared";
import {
  interiorTwin,
  OUTPOST_FULL_KEY,
  OUTPOST_LITE_KEY,
  RAILSHOT_NODES,
  type OutpostKit,
  type OutpostPiece,
} from "./assets";
import { railshotAnchorFromPoints } from "./railshot-geometry";
import { createBorealRocks } from "./boreal-rocks";
import { createBorealNameboard } from "./nameboard";
import { HallView } from "./hall";
import type { StoredVehicleRow } from "./parked-vehicles";
import { sphereDrop } from "../lookdev/cap-geometry";

export interface OutpostPoint {
  readonly kind: "assay_counter" | "receiving_gate";
  readonly x: number;
  readonly y: number;
  readonly z: number;
}
export interface OutpostMapper {
  point(src: Float64Array, so: number, out: Float64Array, o: number): void;
  direction(src: Float64Array, so: number, out: Float64Array, o: number): void;
}
export interface OutpostPlacement {
  readonly piece: OutpostPiece;
  readonly position: Float64Array;
  readonly front: Float64Array;
  /** Uniform scale (default 1). */
  readonly scale?: number;
  /** Stands inside CleanUp Crew HQ: wears the interior material twin (the hall light is baked, see hall-materials.ts). */
  readonly indoors?: boolean;
}

/** Flood masts stand outside the hall between the gates (m from the Assay Counter). */
export const FLOOD_MAST_M = 20;
/** Turn of the masts off the diagonals (rad, counter-clockwise from above): clear of the roof sign seen from the spawn. */
const FLOOD_MAST_TURN = (16 * Math.PI) / 180;

/** Authored layout anchored to the same service points as selling; no independent guessed station coordinates. */
export function outpostLayout(points: readonly OutpostPoint[], radius: number, habitats = false): OutpostPlacement[] {
  const counter = points.find((point) => point.kind === "assay_counter");
  if (!counter) return [];
  const result: OutpostPlacement[] = [];
  const centre = new Vector3(counter.x, counter.y, counter.z).normalize();
  const add = (piece: OutpostPiece, normal: Vector3, front: Vector3, scale = 1, indoors = false): void => {
    result.push({
      piece,
      position: new Float64Array(normal.clone().multiplyScalar(radius).toArray()),
      front: new Float64Array(front.toArray()),
      scale,
      indoors,
    });
  };
  const east = new Vector3(1, 0, 0).addScaledVector(centre, -centre.x).normalize();
  add("assay_counter", centre, east, 1, true);
  const gates = points.filter((point) => point.kind === "receiving_gate");
  for (let i = 0; i < gates.length; i++) {
    const point = gates[i]!;
    const normal = new Vector3(point.x, point.y, point.z).normalize();
    const inward = centre.clone().addScaledVector(normal, -centre.dot(normal)).normalize();
    add("dump_plate", normal, inward);
    add("receiving_gate", normal.clone().multiplyScalar(radius).addScaledVector(inward, -2.6).normalize(), inward);
    const next = gates[(i + 1) % gates.length]!;
    const diagonal = normal
      .clone()
      .add(new Vector3(next.x, next.y, next.z))
      .normalize();
    const outward = diagonal.clone().addScaledVector(centre, -centre.dot(diagonal)).normalize();
    outward.applyAxisAngle(centre, FLOOD_MAST_TURN);
    const mast = centre.clone().multiplyScalar(radius).addScaledVector(outward, FLOOD_MAST_M).normalize();
    const mastFront = centre.clone().addScaledVector(mast, -centre.dot(mast)).normalize();
    add("flood_mast", mast, mastFront);
  }
  // Kit part 2: authored offsets in the counter's tangent frame (east = +x, z = east x up).
  const south = east.clone().cross(centre).normalize();
  if (habitats) {
    // A pair of crew modules south of the hall, off the line from the landing apron to its doors and sign.
    for (const [x, z] of [
      [-4, 31],
      [-13, 34],
    ] as const) {
      const normal = centre
        .clone()
        .multiplyScalar(radius)
        .addScaledVector(east, x)
        .addScaledVector(south, z)
        .normalize();
      add("boreal_hab_module", normal, south);
    }
  }
  for (const service of BOREAL_SERVICE_LAYOUT) {
    const normal = centre
      .clone()
      .multiplyScalar(radius)
      .addScaledVector(east, service.east)
      .addScaledVector(south, service.south)
      .normalize();
    const front = east.clone().multiplyScalar(service.frontEast).addScaledVector(south, service.frontSouth).normalize();
    add(service.piece, normal, front, service.scale, true);
  }
  return result;
}

export interface OutpostServiceSpot {
  readonly piece: "requisitions_desk" | "ops_console";
  /** Metres from the Assay Counter along the counter's east / south tangents. */
  readonly east: number;
  readonly south: number;
  /** Direction the piece's front (+X: where the custodian stands) faces, same tangent frame. */
  readonly frontEast: number;
  readonly frontSouth: number;
  readonly scale: number;
}

/** A kit piece as the counter block of a CleanUp Crew HQ shop: `backM` behind the customer's standing point, facing the centre. */
function shopCounter(
  kind: BaseCounterKind,
  piece: OutpostServiceSpot["piece"],
  backM: number,
  scale: number,
): OutpostServiceSpot {
  const c = BASE_HALL.counters.find((x) => x.kind === kind)!;
  return {
    piece,
    east: c.eastM - c.frontEast * backM,
    south: -(c.northM - c.frontNorth * backM),
    frontEast: c.frontEast,
    frontSouth: -c.frontNorth,
    scale,
  };
}

/**
 * Kit part 2 layout: the Requisitions Desk is the Upgrades counter and the Ops Console (scaled to the wall) the Promotions
 * board of CleanUp Crew HQ; the other two shops are part of the hall model. The kit
 * has a Motor Pool garage too, unused: the Vehicle Yard (yard-geometry.ts) is the garage.
 */
export const BOREAL_SERVICE_LAYOUT: readonly OutpostServiceSpot[] = [
  shopCounter("upgrade_bench", "requisitions_desk", 1.2, 1),
  shopCounter("promotions_board", "ops_console", 1.5, 0.78),
];

/** Owns clones, not the shared kit. Update after gameplay applies the current render frame. */
export class OutpostView {
  readonly root = new Group();
  /** Railshot launcher clone (GLB node names: `RAILSHOT_NODES`), or null when the kit has no Railshot or no Gate. */
  readonly railshot: Object3D | null = null;
  /** Railshot foot (moon-centred) and launch heading; valid when `hasRailshotAnchor`. */
  readonly railshotPosition = new Float64Array(3);
  readonly railshotFront = new Float64Array(3);
  readonly hasRailshotAnchor: boolean;
  private readonly instances: { placement: OutpostPlacement; lod: LOD }[] = [];
  private readonly scratch = new Float64Array(9);
  private readonly up = new Vector3();
  private readonly front = new Vector3();
  private readonly side = new Vector3();
  private readonly basis = new Matrix4();
  private readonly railFrame = new Matrix4();
  private readonly railScale = new Vector3();
  private readonly rocks: ReturnType<typeof createBorealRocks> | null;
  private readonly rockAnchor: OutpostPlacement | undefined;
  private nameboard: ReturnType<typeof createBorealNameboard> = null;
  /** CleanUp Crew HQ and the Vehicle Yard (null without an Assay Counter). */
  readonly hall: HallView | null = null;
  private readonly indoorTwins = new Map<Material, Material>();
  private readonly scaleM = new Matrix4();
  private appliedQuality: QualitySettings | null = null;
  private lowApplied = false;
  private anisoApplied = 4;
  constructor(
    kit: OutpostKit,
    points: readonly OutpostPoint[],
    private readonly radius: number,
    private readonly mapper: OutpostMapper,
    private readonly flat = true,
  ) {
    this.root.name = "Outpost Boreal";
    const placements = outpostLayout(points, radius, kit.has("boreal_hab_module"));
    this.rockAnchor = placements.find((placement) => placement.piece === "assay_counter");
    this.rocks = flat && this.rockAnchor ? createBorealRocks(radius) : null;
    for (const placement of placements) {
      const lod = new LOD();
      const levels = kit.get(placement.piece);
      if (!levels) throw new Error(`Outpost kit missing ${placement.piece}`);
      levels.forEach((level, index) => lod.addLevel(level.clone(true), [0, 18, 50][index]!, 0.1));
      lod.autoUpdate = false;
      lod.matrixAutoUpdate = false;
      if (placement.indoors === true) this.wearIndoors(lod);
      if (placement.piece === "boreal_hab_module" && !this.nameboard) {
        this.nameboard = createBorealNameboard();
        if (this.nameboard) lod.add(this.nameboard);
      }
      this.root.add(lod);
      this.instances.push({ placement, lod });
    }
    // Same pure anchor as the launch VFX port (app/moments-port.ts), so the model and the VFX line up.
    if (this.rocks) this.root.add(this.rocks);
    this.hasRailshotAnchor = railshotAnchorFromPoints(points, radius, this.railshotPosition, this.railshotFront);
    if (this.hasRailshotAnchor && kit.railshot) {
      const railshot = kit.railshot.clone(true);
      railshot.name = RAILSHOT_NODES.root;
      this.root.add(railshot);
      this.railshot = railshot;
    }
    const counter = points.find((point) => point.kind === "assay_counter");
    if (counter) {
      const centre = new Vector3(counter.x, counter.y, counter.z).normalize();
      const east = new Vector3(1, 0, 0).addScaledVector(centre, -centre.x).normalize();
      const south = east.clone().cross(centre).normalize();
      this.hall = new HallView(this, { centre, east, south }, radius, flat);
    }
  }

  /** Swaps a piece standing in the hall to the interior twins of its materials (shared per source material). */
  private wearIndoors(root: Object3D): void {
    root.traverse((node) => {
      if (!(node instanceof Mesh) || Array.isArray(node.material)) return;
      const source = node.material as Material;
      let twin = this.indoorTwins.get(source);
      if (!twin) {
        twin = interiorTwin(source);
        this.indoorTwins.set(source, twin);
      }
      node.material = twin;
    });
  }

  /** Motor Pool rows of the host read-out (null: none): stored vehicles stand in the yard bays. */
  setStoredVehicles(rows: readonly StoredVehicleRow[] | null): void {
    this.hall?.setStored(rows);
  }

  /** Sun elevation (degrees): the hall's doorway light shows from dusk on. */
  setSunElevation(deg: number): void {
    this.hall?.setSunElevation(deg);
  }

  /**
   * Preset scaling (owner 2026-11-20: Low must hold 60 fps on UHD 620 class GPUs). Low: no shadow casting from any outpost
   * mesh (they still receive) and the lite material twins (no normal / roughness / metal / AO maps); Medium and up: the
   * full look. Idempotent and cheap (identity check), so the owner may call it every frame with `frame.quality`.
   */
  applyQuality(settings: QualitySettings): void {
    if (settings === this.appliedQuality) return;
    this.appliedQuality = settings;
    this.hall?.applyQuality(settings);
    // LOD switch distances follow the preset's object distance multiplier (Low 0.6 ... Ultra 1.3), pieces and Railshot.
    const mult = settings.distances.objectMult;
    this.root.traverse((node) => {
      if (!(node instanceof LOD)) return;
      const data = node.userData as { mcLodBase?: number[] };
      data.mcLodBase ??= node.levels.map((level) => level.distance);
      node.levels.forEach((level, i) => (level.distance = (data.mcLodBase![i] ?? level.distance) * mult));
    });
    // High / Ultra: sharper trim atlas along receding decks (anisotropy 8 / 16; the kit loads at 4). Raised only, never
    // lowered, so a preset round trip re-uploads at most once.
    const aniso = Math.min(16, settings.terrain.anisotropy);
    if (aniso > this.anisoApplied) {
      this.anisoApplied = aniso;
      const seen = new Set<Texture>();
      this.root.traverse((node) => {
        if (!(node instanceof Mesh) || Array.isArray(node.material)) return;
        const material = node.material as Material;
        const full = (material.userData[OUTPOST_FULL_KEY] as Material | undefined) ?? material;
        for (const value of Object.values(full)) {
          if (!(value instanceof Texture) || seen.has(value)) continue;
          seen.add(value);
          if (value.anisotropy < aniso) {
            value.anisotropy = aniso;
            value.needsUpdate = true;
          }
        }
      });
    }
    const low = settings.preset === "low";
    if (low === this.lowApplied) return;
    this.lowApplied = low;
    this.root.traverse((node) => {
      if (!(node instanceof Mesh)) return;
      const data = node.userData as { mcCast?: boolean };
      if (low) {
        data.mcCast ??= node.castShadow;
        node.castShadow = false;
      } else if (data.mcCast !== undefined) node.castShadow = data.mcCast;
      if (Array.isArray(node.material)) return;
      const material = node.material as Material;
      const twin = material.userData[low ? OUTPOST_LITE_KEY : OUTPOST_FULL_KEY] as Material | undefined;
      if (twin) node.material = twin;
    });
  }

  /** Placed pieces (M1-W8-T02 machine motion reads `lod.matrix`, local to `root`, after `update`). */
  get placed(): readonly { readonly placement: OutpostPlacement; readonly lod: LOD }[] {
    return this.instances;
  }

  /**
   * Render-space frame (local to `root`) of an extra anchor (moon-centred position, tangent front) into `out`: +X =
   * front, +Y = up, as the pieces. Allocation-free.
   */
  frameOf(position: Float64Array, front: Float64Array, out: Matrix4): void {
    this.mapFoot(position);
    if (this.flat) this.up.set(0, 1, 0);
    else {
      this.mapper.direction(position, 0, this.scratch, 3);
      this.up.fromArray(this.scratch, 3).normalize();
    }
    this.mapper.direction(front, 0, this.scratch, 6);
    this.front.fromArray(this.scratch, 6).addScaledVector(this.up, -this.front.dot(this.up)).normalize();
    this.side.crossVectors(this.front, this.up).normalize();
    out.makeBasis(this.front, this.up, this.side).setPosition(this.scratch[0]!, this.scratch[1]!, this.scratch[2]!);
  }

  private mapFoot(position: Float64Array): void {
    this.mapper.point(position, 0, this.scratch, 0);
    // The plot mapper returns altitude above the sphere. The visible cap is
    // curved below its tangent plane, including after a plot recenter.
    if (this.flat) this.scratch[1]! += sphereDrop(Math.hypot(this.scratch[0]!, this.scratch[2]!), this.radius);
  }

  update(camera: Camera): void {
    if (this.rocks && this.rockAnchor) {
      this.frameOf(this.rockAnchor.position, this.rockAnchor.front, this.rocks.matrix);
      // The flat camera mapper reports zero ground height, but the visible
      // cap drops away from the current plot centre. Match its local slope.
      const m = this.rocks.matrix.elements;
      const radius = this.radius;
      const radialSq = m[12] * m[12] + m[14] * m[14];
      this.rocks.visible = radialSq < 160 * 160;
      const height = Math.sqrt(Math.max(1, radius * radius - radialSq));
      m[13] = height - radius;
      m[1] = -(m[12] * m[0] + m[14] * m[2]) / height;
      m[9] = -(m[12] * m[8] + m[14] * m[10]) / height;
      this.rocks.matrixWorldNeedsUpdate = true;
    }
    for (const { placement, lod } of this.instances) {
      this.frameOf(placement.position, placement.front, this.basis);
      if (placement.scale !== undefined && placement.scale !== 1)
        this.basis.multiply(this.scaleM.makeScale(placement.scale, placement.scale, placement.scale));
      if (!lod.matrix.equals(this.basis)) {
        lod.matrix.copy(this.basis);
        lod.matrix.decompose(lod.position, lod.quaternion, lod.scale);
        lod.matrixWorldNeedsUpdate = true;
      }
      // LOD selection only reads the root. The renderer updates descendants
      // after the machine animation pass; traversing them here did it twice.
      lod.updateWorldMatrix(true, false);
      lod.update(camera);
    }
    this.hall?.update(camera);
    const railshot = this.railshot;
    if (railshot) {
      this.frameOf(this.railshotPosition, this.railshotFront, this.railFrame);
      this.railFrame.decompose(railshot.position, railshot.quaternion, this.railScale);
      railshot.scale.set(1, 1, 1);
      railshot.updateWorldMatrix(true, false);
    }
  }
  dispose(): void {
    this.hall?.dispose();
    for (const twin of this.indoorTwins.values()) {
      (twin.userData[OUTPOST_LITE_KEY] as Material | undefined)?.dispose();
      twin.dispose();
    }
    this.indoorTwins.clear();
    this.nameboard?.material.map?.dispose();
    this.nameboard?.material.dispose();
    this.nameboard?.geometry.dispose();
    this.rocks?.geometry.dispose();
    this.rocks?.material.dispose();
    this.rocks?.dispose();
    this.root.removeFromParent();
    this.root.clear();
  }
}
