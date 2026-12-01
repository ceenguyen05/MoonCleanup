// CleanUp Crew HQ (the enclosed home base) and the Vehicle Yard outside it: scene objects, level of detail, presets.
//
// Draws: hall shell (near or far twin), interior, floor, light, signs; yard structure, floor, light, signs; up to three
// parked vehicles. Low: no casters, no lamps. Medium and up: one plain closed shadow proxy per building, drawn by the key
// light's cascades alone, and one range-culled lamp under the lantern so avatars and tools are lit like the room.
// Built once, static; per frame only the two anchor frames are compared (allocation-free).

import { Group, Matrix4, Mesh, Vector3, type BufferGeometry, type Camera, type Material } from "three/webgpu";
import { VEHICLE_YARD, vehicleYardForward } from "@moon-cleanup/game-data";
import type { QualitySettings } from "@moon-cleanup/shared";
import { LocalPointLight } from "../lighting/local-lights";
import { KEY_CASCADE_LAYER_BASE } from "../lighting/sun-rig";
import {
  buildHallFloor,
  buildHallGlow,
  buildHallInterior,
  buildHallShadow,
  buildHallShell,
  buildHallShellFar,
  buildHallSigns,
} from "./hall-geometry";
import { DIRECT_INSIDE, HallMaterials } from "./hall-materials";
import { createHallSignAtlas, HALL_SIGN_TEXT, type HallSignText } from "./hall-signs";
import { ParkedVehicles, type StoredVehicleRow } from "./parked-vehicles";
import { buildYard, buildYardFloor, buildYardGlow, buildYardShadow, buildYardSigns } from "./yard-geometry";

/** Camera distances (m, times the preset's object multiplier): shell twin, and the insides shown at all. */
export const HALL_FAR_M = 90;
export const HALL_INSIDE_M = 130;
export const YARD_INSIDE_M = 150;
/**
 * Lantern lamp (Medium and up), pre-exposed display units (same brightness day and night, like the baked light). It stands
 * in for the room's baked light on whatever moves in it (avatars, the player's hands): no distance falloff, only the fade
 * to its range, just past the walls. An inverse-square lamp left nothing at the doorways, where the hall's own shadow
 * already takes the Earth's light, and hands went black there.
 */
const LANTERN = { intensity: 0.6, decay: 0, rangeM: 14.5, y: 4.4 } as const;
/** Sun elevations (degrees) over which the doorway spill fades in. */
const DUSK_DEG = [0, 9] as const;

/** What the sites need from `OutpostView`. */
export interface SiteFrames {
  readonly root: Group;
  frameOf(position: Float64Array, front: Float64Array, out: Matrix4): void;
}

/** One anchored building group. */
class Site {
  readonly group = new Group();
  readonly position = new Float64Array(3);
  readonly front = new Float64Array(3);
  private readonly frame = new Matrix4();
  constructor(
    name: string,
    private readonly radius: number,
    private readonly flat: boolean,
  ) {
    this.group.name = name;
    this.group.matrixAutoUpdate = false;
  }

  add(geometry: BufferGeometry, material: Material, name: string): Mesh {
    const mesh = new Mesh(geometry, material);
    mesh.name = name;
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    this.group.add(mesh);
    return mesh;
  }

  /** Shadow proxy: on the cascades' own layers only, so no view ever draws it. */
  addCaster(geometry: BufferGeometry, material: Material, name: string): Mesh {
    const mesh = this.add(geometry, material, name);
    mesh.castShadow = true;
    mesh.layers.disableAll();
    for (let i = 0; i < 4; i++) mesh.layers.enable(KEY_CASCADE_LAYER_BASE + i);
    return mesh;
  }

  update(frames: SiteFrames): void {
    frames.frameOf(this.position, this.front, this.frame);
    if (this.flat) {
      // The flat worksite's ground is the curved cap: sit on it and follow its slope (as the Boreal rocks do).
      const m = this.frame.elements;
      const height = Math.sqrt(Math.max(1, this.radius * this.radius - m[12] * m[12] - m[14] * m[14]));
      m[13] = height - this.radius;
      m[1] = -(m[12] * m[0] + m[14] * m[2]) / height;
      m[9] = -(m[12] * m[8] + m[14] * m[10]) / height;
    }
    if (this.group.matrix.equals(this.frame)) return;
    this.group.matrix.copy(this.frame);
    this.group.matrixWorldNeedsUpdate = true;
  }
}

export interface HallAnchor {
  /** Unit direction of the Assay Counter. */
  readonly centre: Vector3;
  readonly east: Vector3;
  readonly south: Vector3;
}

export class HallView {
  readonly hall: Site;
  readonly yard: Site;
  readonly materials: HallMaterials;
  readonly parked: ParkedVehicles;
  readonly lantern: LocalPointLight;
  private readonly shell: Mesh;
  private readonly shellFar: Mesh;
  private readonly hallInside: Mesh[] = [];
  private readonly yardMain: Mesh;
  private readonly meshes: Mesh[] = [];
  private readonly cam = new Vector3();
  private mult = 1;
  private applied: QualitySettings | null = null;

  constructor(
    private readonly frames: SiteFrames,
    anchor: HallAnchor,
    radius: number,
    flat: boolean,
    text: HallSignText = HALL_SIGN_TEXT,
  ) {
    const mats = (this.materials = new HallMaterials(createHallSignAtlas(text), flat));
    const hall = (this.hall = new Site("CleanUp Crew HQ", radius, flat));
    hall.position.set(anchor.centre.clone().multiplyScalar(radius).toArray());
    hall.front.set(anchor.east.toArray());
    this.shell = hall.add(buildHallShell(), mats.opaque, "mc:hall-shell");
    this.shellFar = hall.add(buildHallShellFar(), mats.opaque, "mc:hall-shell-far");
    this.shellFar.visible = false;
    const floor = hall.add(buildHallFloor(radius), mats.hallFloor, "mc:hall-floor");
    const interior = hall.add(buildHallInterior(), mats.opaque, "mc:hall-interior");
    const glow = hall.add(buildHallGlow(radius), mats.glow, "mc:hall-glow");
    this.hallInside.push(interior);
    if (mats.signs) hall.add(buildHallSigns(), mats.signs, "mc:hall-signs");
    hall.addCaster(buildHallShadow(), mats.shadow, "mc:hall-shadow");
    this.lantern = new LocalPointLight(0xffdcae, LANTERN.intensity, LANTERN.rangeM, LANTERN.decay);
    this.lantern.name = "mc:hall-lantern";
    this.lantern.position.set(0, LANTERN.y, 0);
    hall.group.add(this.lantern);

    const yard = (this.yard = new Site("Vehicle Yard", radius, flat));
    const f = vehicleYardForward();
    const up = anchor.centre.clone().multiplyScalar(radius);
    up.addScaledVector(anchor.east, VEHICLE_YARD.eastM).addScaledVector(anchor.south, -VEHICLE_YARD.northM);
    yard.position.set(up.setLength(radius).toArray());
    const fwd = anchor.east.clone().multiplyScalar(f.eastM).addScaledVector(anchor.south, -f.northM);
    yard.front.set(fwd.toArray());
    this.yardMain = yard.add(buildYard(radius), mats.opaque, "mc:yard");
    const yardFloor = yard.add(buildYardFloor(radius), mats.yardFloor, "mc:yard-floor");
    const yardGlow = yard.add(buildYardGlow(radius), mats.glow, "mc:yard-glow");
    if (mats.signs) yard.add(buildYardSigns(), mats.signs, "mc:yard-signs");
    yard.addCaster(buildYardShadow(), mats.shadow, "mc:yard-shadow");
    this.parked = new ParkedVehicles(yard.group);

    for (const m of [this.shell, this.shellFar, interior, floor, this.yardMain, yardFloor]) m.receiveShadow = true;
    // The decks and walls go first, so the (dearer) ground under and behind them is depth-rejected.
    for (const m of [floor, yardFloor, this.shell, interior, this.yardMain]) m.renderOrder = -1;
    // Spill lies on the ground: after the opaque scene, before other effects.
    for (const m of [glow, yardGlow]) m.renderOrder = 1;
    for (const site of [hall, yard])
      for (const child of site.group.children) if (child instanceof Mesh) this.meshes.push(child);
    frames.root.add(hall.group, yard.group);
    this.setSunElevation(90);
  }

  applyQuality(settings: QualitySettings): void {
    if (settings === this.applied) return;
    this.applied = settings;
    this.mult = settings.distances.objectMult;
    const low = settings.preset === "low";
    this.materials.setDirect(low ? DIRECT_INSIDE.low : DIRECT_INSIDE.shadowed);
    this.lantern.visible = !low;
  }

  /** Sun elevation in degrees: the light spilling out of the doorways shows from dusk on. */
  setSunElevation(deg: number): void {
    const t = Math.min(1, Math.max(0, (DUSK_DEG[1] - deg) / (DUSK_DEG[1] - DUSK_DEG[0])));
    this.materials.setNight(t * t * (3 - 2 * t));
  }

  /** Motor Pool rows of the host read-out (null: none): owned vehicles that are not out stand in the bays. */
  setStored(rows: readonly StoredVehicleRow[] | null): void {
    this.parked.set(rows);
  }

  update(camera: Camera): void {
    this.hall.update(this.frames);
    this.yard.update(this.frames);
    camera.getWorldPosition(this.cam);
    this.frames.root.worldToLocal(this.cam);
    const h = this.hall.group.matrix.elements;
    const hd = Math.hypot(this.cam.x - h[12], this.cam.y - h[13], this.cam.z - h[14]);
    // Keep the shell stable when the player hovers near the distance boundary.
    const far = hd > HALL_FAR_M * this.mult * (this.shellFar.visible ? 0.9 : 1);
    this.shell.visible = !far;
    this.shellFar.visible = far;
    for (const m of this.hallInside) m.visible = hd < HALL_INSIDE_M * this.mult;
    const y = this.yard.group.matrix.elements;
    const yd = Math.hypot(this.cam.x - y[12], this.cam.y - y[13], this.cam.z - y[14]);
    this.parked.group.visible = yd < YARD_INSIDE_M * this.mult;
  }

  dispose(): void {
    this.parked.dispose();
    this.hall.group.removeFromParent();
    this.yard.group.removeFromParent();
    for (const m of this.meshes) m.geometry.dispose();
    this.lantern.dispose();
    this.materials.dispose();
    this.hall.group.clear();
    this.yard.group.clear();
  }
}
