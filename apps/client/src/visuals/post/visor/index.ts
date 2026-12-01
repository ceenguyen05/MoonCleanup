// Lowlight Visor post grade (M2-W2-T03). Public barrel.
//
//   const visor = createLowlightVisor();
//   // in PipelineStages.hdr, after the look grade, before bloom:
//   base = visor.apply(base);  glow.strength = BLOOM.strength * visor.bloomScale.value (or a uniform product)
//   visor.setEnabled(gearMode === "visor"); visor.update(dt);   // per frame
export { createLowlightVisor, LOWLIGHT_VISOR, type LowlightVisor } from "./lowlight-visor";
