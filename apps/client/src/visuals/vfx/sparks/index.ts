// Sparks and cold gas (M1-W6-T03): one pool + one additive instanced draw for hot specks and vacuum gas puffs.
//
//   const sparks = new SparkLayer({ capacity: 256 });
//   sparks.attachTo(roots.vfx);                                   // pool-local frame = the mesh's frame (+Y up)
//   sparks.pool.emitBurst(x, y, z, ax, ay, az, groundY, DRUM_SPARKS); // on an event / emitter tick
//   sparks.update(dt, renderer);                                  // per frame (hidden while nothing lives)
export {
  DRUM_SPARKS,
  RAILSHOT_COIL_SPARKS,
  RAILSHOT_SLED,
  RAILSHOT_VENT_GAS,
  SPARK_STRIDE,
  SparkPool,
  STATIC_RAKE_CRACKLE,
  TRUNDLE_VENT_GAS,
  type SparkEmission,
} from "./spark-pool";
export { MIN_SPARK_PX, SparkLayer, setSparkWarmup, type SparkLayerOptions } from "./spark-layer";
