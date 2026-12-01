// Trundle tail glow: two small red-amber tail lamps on the back of the body (a child of the chassis mesh, so they ride the
// body spring). Lit while the headlamps are on; brighter while braking; the hopper-full state pulses them amber. One tiny
// extra draw with a basic (unlit) node material; the colour is rewritten per frame (no allocation).

import { BoxGeometry, Color, Mesh, MeshBasicNodeMaterial, type Object3D } from "three/webgpu";

/** Tail lamp rest position on the chassis (chassis frame; the body ends near z = -0.5, the handle rises behind it). */
export const TAIL_Y_M = 0.42;
export const TAIL_Z_M = -0.51;
export const TAIL_X_M = 0.34;

const RED = new Color(0xff2418);
const AMBER = new Color(0xffa020);
const tmp = new Color();

export class TrundleTail {
  readonly mesh: Mesh;
  private readonly geometry: BoxGeometry;
  private readonly material: MeshBasicNodeMaterial;
  private lastSpeed = 0;
  private brake = 0;
  private time = 0;

  constructor() {
    // One thin lamp bar across the back of the body (one box, one draw).
    this.geometry = new BoxGeometry(2 * TAIL_X_M + 0.1, 0.05, 0.03);
    this.material = new MeshBasicNodeMaterial({ color: 0x000000 });
    this.material.fog = false;
    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.name = "trundle_tail";
    this.mesh.position.set(0, TAIL_Y_M, TAIL_Z_M);
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.visible = false;
  }

  attachTo(chassis: Object3D): void {
    chassis.add(this.mesh);
  }

  detach(): void {
    this.mesh.removeFromParent();
  }

  /** Hides the glow (no Trundle shown). */
  reset(): void {
    this.mesh.visible = false;
    this.brake = 0;
    this.lastSpeed = 0;
  }

  /** `lights`: headlamps lit; `speed`: signed m/s; `hopper01`: hopper fill 0..1 (full pulses amber). */
  update(dt: number, lights: boolean, speed: number, hopper01: number): void {
    const d = dt > 0.05 ? 0.05 : dt > 0 ? dt : 0;
    this.time += d;
    // Braking: the speed magnitude falls faster than ~1.2 m/s^2.
    const decel = d > 0 ? (Math.abs(this.lastSpeed) - Math.abs(speed)) / d : 0;
    this.lastSpeed = speed;
    const target = decel > 1.2 ? 1 : 0;
    this.brake += (target - this.brake) * (1 - Math.exp(-(target > this.brake ? 20 : 5) * d));
    const full = hopper01 >= 0.98;
    // Dim marker glow with the headlamps, a full-bright stop glow while braking, a slow amber pulse while full.
    const base = lights ? 0.45 : 0.12;
    let level = base + this.brake * 1.1;
    tmp.copy(RED);
    if (full) {
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 5);
      tmp.lerp(AMBER, 0.8);
      level = Math.max(level, 0.35 + 0.6 * pulse);
    }
    this.material.color.copy(tmp).multiplyScalar(level);
    this.mesh.visible = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
