// Cheaper lighting model for the regolith ground (ground-shader perf pass 2026-11-20, UHD 620 Low: lighting was ~3.5 ms of
// the 6.3 ms dust ground). Same look as three r187's `PhysicalLightingModel` for a rough dielectric lit by punctual lights
// and a hemisphere / ambient fill with NO environment map (the game's dust ground):
//   * direct: Lambert diffuse x (1 - F) plus a GGX specular lobe with F_Schlick and multi-scatter compensation, as three;
//     the Smith-correlated visibility (two square roots) is Hammon's approximation 0.5 / mix(2 NL NV, NL + NV, alpha),
//     within a few percent for the regolith's roughness (0.62 .. 0.97) and F0 = 0.04;
//   * indirect: Lambert x irradiance x (1 - single - multi scattering), the same energy split as three, with the DFG term
//     from Karis' analytic fit instead of the DFG LUT texture fetch;
//   * dropped: the metallic multi-scatter branch (metalness is 0), the indirect specular (zero radiance without an
//     environment) and its specular-occlusion term (pow / exp2).
// Use only on materials with metalness 0, no envNode / scene environment, no clearcoat / sheen / iridescence /
// transmission / anisotropy (createRegolithMaterial checks `envNode`).

/* eslint-disable @typescript-eslint/no-explicit-any -- three's lighting-model internals are untyped in @types/three */
type TslNode = any;

import {
  BRDF_Lambert,
  F_Schlick,
  diffuseContribution,
  dot,
  exp2,
  float,
  max,
  min,
  mix,
  normalView,
  positionViewDirection,
  roughness,
  specularColor,
  specularF90,
  vec2,
  vec4,
} from "three/tsl";
import { LightingModel, PhysicalLightingModel } from "three/webgpu";

const INV_PI = 1 / Math.PI;

export class RegolithLightingModel extends PhysicalLightingModel {
  /** 1 - (single + multi scattering): the share of the fill the diffuse layer keeps. */
  private diffuseKeep: TslNode = null;
  private specComp: TslNode = null;
  private dotNV: TslNode = null;
  private alpha: TslNode = null;

  override start(builder: any): void {
    const nv: TslNode = (normalView as TslNode).dot(positionViewDirection).clamp().toConst("regoNV");
    this.dotNV = nv;
    // Karis, "Physically based shading on mobile" (2014): analytic environment BRDF, (A, B) = scale and bias of F0.
    const r: TslNode = (roughness as TslNode).mul(vec4(-1, -0.0275, -0.572, 0.022)).add(vec4(1, 0.0425, 1.04, -0.04));
    const a004: TslNode = min(r.x.mul(r.x), exp2(nv.mul(-9.28)))
      .mul(r.x)
      .add(r.y);
    const ab: TslNode = vec2(-1.04, 1.04).mul(a004).add(r.zw);
    const ess: TslNode = ab.x.add(ab.y);
    const fssEss: TslNode = (specularColor as TslNode).mul(ab.x).add((specularF90 as TslNode).mul(ab.y));
    const ems: TslNode = float(1).sub(ess);
    const sc: TslNode = specularColor;
    const favg: TslNode = sc.add(
      float(1)
        .sub(sc)
        .mul(1 / 21),
    );
    const fms: TslNode = fssEss.mul(favg).div(float(1).sub(ems.mul(favg)));
    this.diffuseKeep = float(1)
      .sub(fssEss.add(fms.mul(ems)))
      .toConst("regoDiffuseKeep");
    this.specComp = (specularColor as TslNode)
      .mul(float(1).div(max(ess, 1e-4)).sub(1))
      .add(1)
      .toConst("regoSpecComp");
    this.alpha = max(roughness, 0.045).pow2().toConst("regoAlpha");
    // Lights (direct) and the indirect term, exactly as `LightingModel.start` (skips the physical model's DFG set-up).
    LightingModel.prototype.start.call(this, builder);
  }

  override direct({ lightDirection, lightColor, reflectedLight }: any): void {
    const n: TslNode = normalView;
    const v: TslNode = positionViewDirection;
    const nl: TslNode = dot(n, lightDirection).clamp();
    const irradiance: TslNode = nl.mul(lightColor).toVar();
    const h: TslNode = (lightDirection as TslNode).add(v).normalize();
    const vh: TslNode = dot(v, h).clamp();
    const nh: TslNode = dot(n, h).clamp();
    const f: TslNode = F_Schlick({ f0: specularColor, f90: specularF90, dotVH: vh });
    const a: TslNode = this.alpha;
    const a2: TslNode = a.mul(a);
    const d0: TslNode = nh.mul(nh).mul(a2.sub(1)).add(1);
    const dTerm: TslNode = a2.div(d0.mul(d0)).mul(INV_PI);
    const nv: TslNode = this.dotNV;
    const vis: TslNode = float(0.5).div(max(mix(nl.mul(nv).mul(2), nl.add(nv), a), 1e-5));
    const diffuse: TslNode = BRDF_Lambert({ diffuseColor: diffuseContribution });
    reflectedLight.directDiffuse.addAssign(irradiance.mul(diffuse).mul(float(1).sub(f)));
    reflectedLight.directSpecular.addAssign(irradiance.mul(f.mul(vis).mul(dTerm)).mul(this.specComp));
  }

  override indirect(builder: any): void {
    const { irradiance, reflectedLight } = builder.context;
    const diffuse: TslNode = BRDF_Lambert({ diffuseColor: diffuseContribution });
    reflectedLight.indirectDiffuse.addAssign(irradiance.mul(diffuse).mul(this.diffuseKeep));
  }
}
