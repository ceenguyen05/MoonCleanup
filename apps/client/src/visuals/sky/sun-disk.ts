// Sun disk: a camera-facing quad with a 0.53 degree HDR disk (limb darkened) and a small glare skirt. Radiance is far above
// the bloom threshold (4.0), so only the disk and its skirt bloom; the bloom pass makes the halo (rendering-pipeline 6, 8.1).
// Depth-tested against the terrain, so the sun sets behind real ground with no glow or twilight.

import { Fn, float, max, mix, pow, saturate, smoothstep, uv, vec3, vec4, uniform } from "three/tsl";
import { AdditiveBlending, Mesh, MeshBasicNodeMaterial, PlaneGeometry, type Camera, type Vector3 } from "three/webgpu";
import { SUN_DIAMETER_DEG, quadEdgeForAngle } from "./sky-math";

/** Half-extent of the quad in degrees (disk radius 0.265, skirt out to this). */
export const SUN_GLARE_RADIUS_DEG = 2.2;
/** Scene-linear radiance of the disk after pre-exposure (FP16 safe, far above the bloom threshold). */
export const SUN_DISK_RADIANCE = 260;

/** Strength of the sunrise tint of the disk at full glint envelope (0 = off). Hue shifts only, radiance is unchanged. */
export const SUN_SUNRISE_WARMTH = 0.85;

export class SunDisk {
  readonly mesh: Mesh;

  private readonly geometry = new PlaneGeometry(1, 1);
  private readonly material: MeshBasicNodeMaterial;
  private readonly radiance = uniform(SUN_DISK_RADIANCE);
  /** 0..1 warm tint of the first low light (thermal-glint sunrise, VT-M3-09). */
  private readonly warmth = uniform(0);

  constructor() {
    const material = new MeshBasicNodeMaterial();
    material.name = "mc:sun-disk";
    material.transparent = true;
    material.depthWrite = false;
    material.blending = AdditiveBlending;
    const diskRadius = SUN_DIAMETER_DEG / 2 / SUN_GLARE_RADIUS_DEG;
    material.colorNode = Fn(() => {
      const r = uv().sub(0.5).length().mul(2);
      const x = r.div(diskRadius);
      // Limb darkening (linear, u = 0.6) inside the disk; a soft analytic edge one half-pixel wide at 1080p.
      const mu = pow(max(float(1).sub(x.mul(x)), 0), 0.5);
      const limb = mix(float(0.4), float(1), mu);
      const edge = float(1).sub(smoothstep(0.96, 1.0, x));
      const disk = limb.mul(edge);
      // Glare skirt: kept tight and faint (airless-sky look pass 2026-11-19, was 0.012 / 0.02) so the bloom halo stays
      // small and the disk itself reads as a crisp white coin on black.
      const skirt = pow(saturate(float(1).sub(r)), 6)
        .mul(0.004)
        .add(pow(saturate(float(1).sub(r.mul(r).mul(9))), 2).mul(0.007));
      const colour = mix(vec3(1.0, 0.97, 0.92), vec3(1.0, 0.8, 0.58), this.warmth.mul(SUN_SUNRISE_WARMTH));
      return vec4(colour.mul(disk.mul(this.radiance).add(skirt.mul(this.radiance))), 1);
    })();
    this.material = material;
    this.mesh = new Mesh(this.geometry, material);
    this.mesh.name = "mc:sun-disk";
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -9;
  }

  /** Sunrise warmth envelope (0..1). */
  setWarmth(value: number): void {
    this.warmth.value = value;
  }

  /** Places the quad at `direction * distanceM` (relative to the sky root) facing the camera. */
  place(direction: Vector3, distanceM: number, camera: Camera): void {
    this.mesh.position.copy(direction).multiplyScalar(distanceM);
    this.mesh.quaternion.copy(camera.quaternion);
    this.mesh.scale.setScalar(quadEdgeForAngle(SUN_GLARE_RADIUS_DEG * 2, distanceM));
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
