// Photo mode post stages on the render module's `PipelineStages` hooks (TSL, r187):
//
//   scene pass -> [hdr]  exposure offset (+-2 EV) -> depth of field (three's `dof` node, strength from a uniform)
//              -> renderOutput (AgX, once, the render pipeline's)
//              -> [display]  photo grade: saturation, contrast, tint, vignette (filters + the Cinematic tweak)
//
// Every control is a uniform owned by this object, so moving a slider never rebuilds the graph; only installing or
// removing the stages does (photo mode entry / exit). Stage functions build fresh nodes per call, as the render module
// requires (it re-applies them after a device loss).

import { float, length, screenUV, smoothstep, uniform, vec3, vec4 } from "three/tsl";
import { Vector3, type Node } from "three/webgpu";
import { dof } from "three/addons/tsl/display/DepthOfFieldNode.js";
import type { PipelineStageContext, PipelineStages } from "../render";

/** Display-referred grade of one filter. */
export interface PhotoGrade {
  readonly saturation: number;
  readonly contrast: number;
  readonly tint: readonly [number, number, number];
  readonly vignette: number;
}

export const PHOTO_GRADES: Readonly<Record<string, PhotoGrade>> = {
  none: { saturation: 1, contrast: 1, tint: [1, 1, 1], vignette: 0 },
  vivid: { saturation: 1.35, contrast: 1.08, tint: [1, 1, 1], vignette: 0 },
  warm: { saturation: 1.05, contrast: 1, tint: [1.06, 1, 0.9], vignette: 0 },
  cool: { saturation: 1, contrast: 1, tint: [0.92, 0.99, 1.08], vignette: 0 },
  mono: { saturation: 0, contrast: 1.05, tint: [1, 1, 1], vignette: 0 },
  noir: { saturation: 0, contrast: 1.35, tint: [1, 1, 1], vignette: 0.55 },
};

/** Cinematic additions on top of a filter's grade. */
export function cinematicGrade(base: PhotoGrade, on: boolean): PhotoGrade {
  if (!on) return base;
  return {
    saturation: base.saturation * 0.96,
    contrast: base.contrast * 1.06,
    tint: base.tint,
    vignette: Math.min(0.9, base.vignette + 0.25),
  };
}

/** DoF numbers from the controls: bokeh size and the depth of the in-focus zone. Pure. */
export function dofParams(
  strength: number,
  focusDistanceM: number,
  cinematic: boolean,
): { bokeh: number; focalLengthM: number } {
  const s = Math.min(1, Math.max(0, strength));
  return {
    bokeh: s * (cinematic ? 4 : 2),
    focalLengthM: Math.max(0.4, focusDistanceM * (0.7 - 0.5 * s)),
  };
}

export class PhotoStages {
  private readonly exposure = uniform(1);
  private readonly focus = uniform(8);
  private readonly focalLength = uniform(4);
  private readonly bokeh = uniform(0);
  private readonly saturationU = uniform(1);
  private readonly contrastU = uniform(1);
  private readonly tintU = uniform(new Vector3(1, 1, 1));
  private readonly vignetteU = uniform(0);
  private readonly owned: { dispose(): void }[] = [];

  /** Stages to hand to `renderer.setPipelineStages`. Built fresh nodes per (re)build. */
  readonly stages: PipelineStages = {
    hdr: (color: Node, ctx: PipelineStageContext): Node => {
      const c = color as unknown as Node<"vec4">;
      const exposed = vec4(c.rgb.mul(this.exposure), c.a);
      const viewZ = ctx.scenePass.getViewZNode();
      const blurred = dof(exposed, viewZ, this.focus, this.focalLength, this.bokeh);
      this.owned.push(blurred);
      return blurred;
    },
    display: (color: Node): Node => {
      const c = color as unknown as Node<"vec4">;
      const rgb = c.rgb;
      const luma = rgb.dot(vec3(0.2126, 0.7152, 0.0722));
      const sat = luma.mix(rgb, this.saturationU);
      const contrasted = sat.sub(0.5).mul(this.contrastU).add(0.5);
      const tinted = contrasted.mul(this.tintU);
      const d = length(screenUV.sub(0.5)).mul(1.4142);
      const vig = float(1).sub(smoothstep(0.55, 1.2, d).mul(this.vignetteU));
      return vec4(tinted.mul(vig).clamp(0, 1), c.a);
    },
    dispose: (): void => {
      for (const n of this.owned) n.dispose();
      this.owned.length = 0;
    },
  };

  setExposureGain(gain: number): void {
    this.exposure.value = gain;
  }

  setDof(strength: number, focusDistanceM: number, cinematic: boolean): void {
    const p = dofParams(strength, focusDistanceM, cinematic);
    this.focus.value = focusDistanceM;
    this.focalLength.value = p.focalLengthM;
    this.bokeh.value = p.bokeh;
  }

  setGrade(g: PhotoGrade): void {
    this.saturationU.value = g.saturation;
    this.contrastU.value = g.contrast;
    this.tintU.value.set(g.tint[0], g.tint[1], g.tint[2]);
    this.vignetteU.value = g.vignette;
  }

  dispose(): void {
    this.stages.dispose?.();
  }
}
