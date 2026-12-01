// Suit VFX (M2-W2-T03): Hop Pack plumes. Public barrel.
//
//   const plumes = new HopPlumes({ grains: grainLayer.pool });   // or { sparks: sharedSparkLayer, grains }
//   plumes.attachTo(roots.vfx);
//   plumes.burst(x, y, z, yaw, hopLevel, groundY);  // on a Hop Pack thrust (takeoff / air boost)
//   plumes.land(x, y, z, groundY);                   // on landing after a hop
//   plumes.update(dt, renderer);                     // per frame
export {
  HOP_KICK,
  HOP_KICK_HEIGHT_M,
  HOP_LAND_GAS,
  HOP_NOZZLES,
  HOP_PLUME_GAS,
  HOP_PLUME_MAX_LIFE_S,
  HopPlumes,
  plumeLifeWithinCap,
  type HopKick,
  type HopPlumesOptions,
} from "./hop-plumes";
