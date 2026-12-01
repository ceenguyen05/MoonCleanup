// Building presenter (M2-W8 wiring): draws the pieces placed with the Assembly Gun (decks, gantries, handrails, panels)
// with the instanced `BuildingViews` (visuals/vfx/building), the blueprint ghost (cyan valid / amber invalid) and the
// Assembly Gun beam, from the Solo host's building read-outs (sim-host/building-readout.ts: flat arrays at 10 Hz,
// moon-centred metres). Pieces are re-uploaded only when the structure array changed (or the floating origin moved);
// the views batch them per shape / finish, so a base is a few dozen draws. Presentation only; nothing here reads sim
// state beyond the read-outs, and nothing allocates per frame once warm (the piece list is rebuilt on change only).
//
// The controller (building-wiring.ts) feeds the ghost through `setGhost` every frame; this class smooths it toward the
// 10 Hz snapped pose. Online play has no building read-outs yet: nothing is drawn there.

import type { ClientModule, FrameInfo, ModuleContext, RoomHost } from "@moon-cleanup/shared";
import { Quaternion, Vector3, type Object3D, type PerspectiveCamera } from "three/webgpu";
import type { RenderMapper } from "../gameplay";
import {
  BLD_FINISH,
  BLD_FX,
  BLD_FY,
  BLD_FZ,
  BLD_ID,
  BLD_PIECE,
  BLD_PX,
  BLD_PY,
  BLD_PZ,
  BLD_STRUCT_STRIDE,
} from "../sim-host/building-readout";
import {
  AssemblyGunBeam,
  BlueprintGhost,
  BuildingViews,
  SnapAnchorMarkers,
  loadAllBuildingKits,
  tryLoadAssemblyGun,
  type PlacedPieceState,
  type SnapMarker,
  type WorldAnchor,
} from "../visuals/vfx/building";
import type { ClientServices } from "./services";

import { buildingReadoutsOf, type BuildingReadoutsView } from "./readouts-of";
export { buildingReadoutsOf, type BuildingReadoutsView };

/** Ghost request (moon-centred metres); `pieceId` null hides it. */
export interface GhostRequest {
  pieceId: string | null;
  valid: boolean;
  x: number;
  y: number;
  z: number;
  fx: number;
  fy: number;
  fz: number;
}

export interface BuildingPresenterOptions {
  /** Structures-tab piece ids in sim code order (read-out `BLD_PIECE` indexes it). */
  readonly pieceIds: readonly string[];
  /** build-pieces `finishes` ids (read-out `BLD_FINISH` indexes it). */
  readonly finishIds: readonly string[];
  readonly reducedMotion?: boolean;
}

const GHOST_FOLLOW = 30;
// A full grid cell is a distinct placement, not a path through the intervening structures.
const GHOST_SNAP_M = 1;
/** Held Assembly Gun view-model offset in camera space (right, up, forward), metres. */
const GUN_OFFSET = new Vector3(0.24, -0.22, -0.38);
/** The gun model faces +Z (glTF); the camera looks down -Z. */
const GUN_FLIP = new Quaternion(0, 1, 0, 0);
/** Snap markers: pieces within this distance of the ghost contribute anchors; at most this many pieces / markers. */
const MARKER_RANGE_M = 7;
const MARKER_PIECES = 10;
const MARKER_MAX = 64;
const MARKER_ACTIVE_M = 0.7;
const MARKER_EVERY_S = 0.1;

interface MutableMarker {
  x: number;
  y: number;
  z: number;
  active: boolean;
}

export class BuildingPresenter {
  views: BuildingViews | null = null;
  private ghost: BlueprintGhost | null = null;
  private beam: AssemblyGunBeam | null = null;
  private world: Object3D | null = null;
  private disposed = false;
  private readonly src = new Float64Array(3);
  private readonly pos = new Float64Array(3);
  private readonly dir = new Float64Array(3);
  // Structures.
  private lastStructs: readonly number[] | undefined = undefined;
  private copy = new Float64Array(0);
  private copyLen = 0;
  private dirty = true;
  private readonly probe = new Float64Array(3);
  private probeSet = false;
  private pieceCount = 0;
  // Ghost.
  private readonly want: GhostRequest = { pieceId: null, valid: false, x: 0, y: 0, z: 0, fx: 0, fy: 0, fz: 1 };
  private shownPiece: string | null = null;
  private gx = 0;
  private gy = 0;
  private gz = 0;
  private gyaw = 0;
  private ghostHas = false;
  private gunRoot: Object3D | null = null;
  private gunHeld = false;
  private readonly gunPos = new Vector3();
  private readonly gunQuat = new Quaternion();
  // Snap-anchor markers (anchors of the placed pieces near the ghost).
  private markers: SnapAnchorMarkers | null = null;
  private pieceIdList: number[] = [];
  private piecePos = new Float64Array(0);
  private readonly markerPool: MutableMarker[] = [];
  private readonly markerList: MutableMarker[] = [];
  private readonly anchorScratch: WorldAnchor[] = [];
  private markerClock = 0;
  private markerShown = false;

  constructor(
    private readonly mapper: RenderMapper,
    private readonly host: () => RoomHost | null,
    private readonly report: (source: string, error: unknown) => void,
    private readonly options: BuildingPresenterOptions,
  ) {}

  /** Placed pieces currently drawn (HUD / debug). */
  get placedCount(): number {
    return this.pieceCount;
  }

  attach(world: Object3D): void {
    this.world = world;
    loadAllBuildingKits().then(
      (kits) => {
        if (this.disposed || this.world === null) return;
        const views = new BuildingViews(kits, { reducedMotion: this.options.reducedMotion ?? false }, true);
        const ghost = new BlueprintGhost(kits, views.uniforms);
        const beam = new AssemblyGunBeam(views.uniforms);
        this.views = views;
        this.ghost = ghost;
        this.beam = beam;
        const markers = new SnapAnchorMarkers(MARKER_MAX);
        markers.setReducedMotion(this.options.reducedMotion ?? false);
        this.markers = markers;
        this.world.add(views.group, ghost.group, markers.object);
        if (this.gunRoot !== null) beam.attach(this.gunRoot);
        this.dirty = true;
      },
      (error: unknown) => this.report("building kits", error),
    );
    // The held Assembly Gun (view-model): the beam hangs on its `socket_muzzle`; shown only while the gun is equipped.
    tryLoadAssemblyGun().then(
      (gun) => {
        if (gun === null) return;
        if (this.disposed || this.world === null) return;
        gun.visible = this.gunHeld;
        // One detail level only (the asset carries LOD0..2 as sibling meshes); the view-model is always close.
        gun.traverse((o) => {
          if (/_LOD[12]$/.test(o.name)) o.visible = false;
          o.frustumCulled = false;
        });
        this.world.add(gun);
        this.attachGun(gun);
      },
      (error: unknown) => this.report("assembly gun", error),
    );
  }

  /** The controller: the Assembly Gun is the equipped tool (shows the view-model and the snap markers). */
  setGunHeld(held: boolean): void {
    this.gunHeld = held;
    if (this.gunRoot !== null) this.gunRoot.visible = held;
  }

  /** Hooks the Assembly Gun beam to the held gun's model (`socket_muzzle`); null detaches. */
  attachGun(gunRoot: Object3D | null): void {
    this.gunRoot = gunRoot;
    if (this.beam === null) return;
    if (gunRoot === null) this.beam.detach();
    else this.beam.attach(gunRoot);
  }

  /** Per frame, from the controller: what the ghost should show (copied; the request object is reused by the caller). */
  setGhost(request: GhostRequest): void {
    const w = this.want;
    w.pieceId = request.pieceId;
    w.valid = request.valid;
    w.x = request.x;
    w.y = request.y;
    w.z = request.z;
    w.fx = request.fx;
    w.fy = request.fy;
    w.fz = request.fz;
  }

  update(dt: number, time: number, camera: PerspectiveCamera): void {
    const views = this.views;
    if (views === null) return;
    const r = buildingReadoutsOf(this.host());
    const structs = r?.bldStructs;
    if (structs !== undefined && structs.length > 0) this.updateStructs(views, structs);
    else if (this.pieceCount > 0 || this.lastStructs !== undefined) {
      this.lastStructs = undefined;
      this.copyLen = 0;
      this.pieceCount = 0;
      this.probeSet = false;
      this.pieceIdList.length = 0;
      views.setPieces([]);
    }
    views.update(dt, time, camera.position);
    this.updateGun(camera);
    this.updateGhost(dt);
    this.updateMarkers(dt, views);
  }

  /** Camera-attached view-model: the gun follows the camera (render space), pointing where the camera looks. */
  private updateGun(camera: PerspectiveCamera): void {
    const gun = this.gunRoot;
    if (gun === null || !this.gunHeld) return;
    camera.updateWorldMatrix(true, false);
    camera.getWorldQuaternion(this.gunQuat);
    this.gunPos.copy(GUN_OFFSET).applyQuaternion(this.gunQuat);
    this.gunPos.x += camera.matrixWorld.elements[12]!;
    this.gunPos.y += camera.matrixWorld.elements[13]!;
    this.gunPos.z += camera.matrixWorld.elements[14]!;
    gun.position.copy(this.gunPos);
    gun.quaternion.copy(this.gunQuat).multiply(GUN_FLIP);
  }

  /** Snap-anchor diamonds on nearby placed pieces while building; the anchor under the ghost pulses. */
  private updateMarkers(dt: number, views: BuildingViews): void {
    const markers = this.markers;
    if (markers === null) return;
    const w = this.want;
    const on = this.gunHeld && w.pieceId !== null && this.ghostHas && this.pieceIdList.length > 0;
    if (!on) {
      if (this.markerShown) {
        this.markerShown = false;
        this.markerList.length = 0;
        markers.setMarkers(this.markerList as unknown as readonly SnapMarker[]);
      }
      return;
    }
    this.markerClock += dt;
    if (this.markerShown && this.markerClock < MARKER_EVERY_S) {
      markers.update(dt);
      return;
    }
    this.markerClock = 0;
    this.markerShown = true;
    const list = this.markerList;
    list.length = 0;
    const gx = this.gx;
    const gy = this.gy;
    const gz = this.gz;
    const p = this.piecePos;
    const near = MARKER_RANGE_M * MARKER_RANGE_M;
    let pieces = 0;
    let best = -1;
    let bestD = MARKER_ACTIVE_M * MARKER_ACTIVE_M;
    for (let i = 0; i < this.pieceIdList.length && pieces < MARKER_PIECES && list.length < MARKER_MAX - 8; i++) {
      const dx = p[i * 3]! - gx;
      const dy = p[i * 3 + 1]! - gy;
      const dz = p[i * 3 + 2]! - gz;
      if (dx * dx + dy * dy + dz * dz > near) continue;
      pieces++;
      views.worldAnchorsOf(this.pieceIdList[i]!, this.anchorScratch);
      for (const a of this.anchorScratch) {
        if (list.length >= MARKER_MAX) break;
        let m = this.markerPool[list.length];
        if (m === undefined) {
          m = { x: 0, y: 0, z: 0, active: false };
          this.markerPool.push(m);
        }
        m.x = a.x;
        m.y = a.y;
        m.z = a.z;
        m.active = false;
        const d = (a.x - gx) ** 2 + (a.y - gy) ** 2 + (a.z - gz) ** 2;
        if (d < bestD) {
          bestD = d;
          best = list.length;
        }
        list.push(m);
      }
    }
    if (best >= 0) list[best]!.active = true;
    markers.setMarkers(list as unknown as readonly SnapMarker[]);
    markers.update(dt);
  }

  dispose(): void {
    this.disposed = true;
    this.beam?.dispose();
    this.gunRoot?.removeFromParent();
    this.gunRoot = null;
    this.markers?.object.removeFromParent();
    this.markers?.dispose();
    this.markers = null;
    this.ghost?.group.removeFromParent();
    this.ghost?.dispose();
    this.views?.dispose();
    this.beam = null;
    this.ghost = null;
    this.views = null;
    this.world = null;
    this.lastStructs = undefined;
  }

  // ---- Structures ----------------------------------------------------------------------------------------------------

  private updateStructs(views: BuildingViews, f: readonly number[]): void {
    if (f !== this.lastStructs) {
      this.lastStructs = f;
      let same = f.length === this.copyLen;
      if (this.copy.length < f.length) {
        this.copy = new Float64Array(Math.max(f.length, this.copy.length * 2, 512));
        same = false;
      }
      if (same) for (let i = 0; i < f.length; i++) if (f[i] !== this.copy[i]) same = false;
      if (!same) {
        for (let i = 0; i < f.length; i++) this.copy[i] = f[i]!;
        this.copyLen = f.length;
        this.dirty = true;
      }
    }
    // The floating origin moved: the first piece maps to another render point.
    this.src[0] = f[BLD_PX]!;
    this.src[1] = f[BLD_PY]!;
    this.src[2] = f[BLD_PZ]!;
    this.mapper.point(this.src, 0, this.pos, 0);
    const p = this.probe;
    if (!this.probeSet || p[0] !== this.pos[0] || p[1] !== this.pos[1] || p[2] !== this.pos[2]) {
      p[0] = this.pos[0]!;
      p[1] = this.pos[1]!;
      p[2] = this.pos[2]!;
      this.probeSet = true;
      this.dirty = true;
    }
    if (!this.dirty) return;
    this.dirty = false;
    const c = this.copy;
    const list: PlacedPieceState[] = [];
    const ids = this.pieceIdList;
    ids.length = 0;
    const need = (this.copyLen / BLD_STRUCT_STRIDE) * 3;
    if (this.piecePos.length < need) this.piecePos = new Float64Array(need + 96);
    for (let o = 0; o + BLD_STRUCT_STRIDE <= this.copyLen; o += BLD_STRUCT_STRIDE) {
      const shape = this.options.pieceIds[c[o + BLD_PIECE]!];
      if (shape === undefined) continue;
      this.src[0] = c[o + BLD_PX]!;
      this.src[1] = c[o + BLD_PY]!;
      this.src[2] = c[o + BLD_PZ]!;
      this.mapper.point(this.src, 0, this.pos, 0);
      this.src[0] = c[o + BLD_FX]!;
      this.src[1] = c[o + BLD_FY]!;
      this.src[2] = c[o + BLD_FZ]!;
      this.mapper.direction(this.src, 0, this.dir, 0);
      this.piecePos[ids.length * 3] = this.pos[0]!;
      this.piecePos[ids.length * 3 + 1] = this.pos[1]!;
      this.piecePos[ids.length * 3 + 2] = this.pos[2]!;
      ids.push(c[o + BLD_ID]!);
      list.push({
        id: c[o + BLD_ID]!,
        shape,
        pos: [this.pos[0]!, this.pos[1]!, this.pos[2]!],
        orient: Math.atan2(this.dir[0]!, this.dir[2]!),
        finish: this.options.finishIds[c[o + BLD_FINISH]!] ?? "finish.brushed",
      });
    }
    this.pieceCount = list.length;
    views.setPieces(list);
  }

  // ---- Ghost and beam ------------------------------------------------------------------------------------------------

  private updateGhost(dt: number): void {
    const ghost = this.ghost;
    const beam = this.beam;
    if (ghost === null) return;
    const w = this.want;
    if (w.pieceId !== this.shownPiece) {
      this.shownPiece = w.pieceId;
      ghost.setShape(w.pieceId);
      this.ghostHas = false;
    }
    if (w.pieceId === null) {
      beam?.setTarget(null, true);
      beam?.update(dt);
      ghost.update(dt);
      return;
    }
    this.src[0] = w.x;
    this.src[1] = w.y;
    this.src[2] = w.z;
    this.mapper.point(this.src, 0, this.pos, 0);
    this.src[0] = w.fx;
    this.src[1] = w.fy;
    this.src[2] = w.fz;
    this.mapper.direction(this.src, 0, this.dir, 0);
    const tx = this.pos[0]!;
    const ty = this.pos[1]!;
    const tz = this.pos[2]!;
    const tyaw = Math.atan2(this.dir[0]!, this.dir[2]!);
    const jump = (tx - this.gx) ** 2 + (ty - this.gy) ** 2 + (tz - this.gz) ** 2;
    if (!this.ghostHas || this.options.reducedMotion || jump >= GHOST_SNAP_M ** 2) {
      this.gx = tx;
      this.gy = ty;
      this.gz = tz;
      this.gyaw = tyaw;
      this.ghostHas = true;
    } else {
      const k = 1 - Math.exp(-dt * GHOST_FOLLOW);
      this.gx += (tx - this.gx) * k;
      this.gy += (ty - this.gy) * k;
      this.gz += (tz - this.gz) * k;
      let d = tyaw - this.gyaw;
      d -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI;
      this.gyaw += d * k;
    }
    ghost.setPlacement(this.gx, this.gy, this.gz, this.gyaw);
    ghost.setValid(w.valid);
    ghost.update(dt);
    if (beam !== null) {
      beam.setTarget({ x: this.gx, y: this.gy, z: this.gz }, w.valid);
      beam.update(dt);
    }
  }
}

/** Gameplay-slot wrapper: runs the presenter (and the controller's per-frame step) after gameplay, like the other presenters. */
export function withBuilding(
  inner: ClientModule<ClientServices>,
  presenter: BuildingPresenter,
  beforePresent: ((frame: FrameInfo) => void) | null = null,
): ClientModule<ClientServices> {
  let camera: PerspectiveCamera | null = null;
  return {
    id: inner.id,
    init: async (ctx: ModuleContext<ClientServices>) => {
      await inner.init(ctx);
      const roots = ctx.services.get("sceneRoots");
      camera = roots.camera;
      presenter.attach(roots.world);
    },
    update: (frame: FrameInfo) => {
      inner.update(frame);
      beforePresent?.(frame);
      if (camera !== null) presenter.update(frame.dt, frame.time, camera);
    },
    ...(inner.resize !== undefined ? { resize: inner.resize.bind(inner) } : {}),
    dispose: () => {
      presenter.dispose();
      inner.dispose();
    },
  };
}
