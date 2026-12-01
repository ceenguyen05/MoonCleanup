// @contract units/units v1.1
// @consumers every package and app that names a quantity (M0: this package's own contracts, apps/client/src/render,
//   apps/client/src/net, apps/server/src/net)
//
// Unit aliases. They are plain `number` aliases, not brands, on purpose: simulation and rendering math mixes these
// values in every expression and must not pay a cast per operation. The alias documents the unit at a declaration
// (`dt: Seconds`) and nothing more. The project uses SI units everywhere: metres, seconds, kilograms.

/** Length or distance in metres. */
export type Metres = number;

/** Duration or elapsed time in seconds. */
export type Seconds = number;

/** Duration or clock value in milliseconds (network clocks, timers). */
export type Milliseconds = number;

/** Mass in kilograms (dust, cargo). */
export type Kilograms = number;

/** Amount of Lumens (LM), the in-game currency. */
export type Lumens = number;

/** Rate in hertz (simulation tick rate, snapshot rate). */
export type Hertz = number;

/** Index of a simulation tick. u32 on the wire (netcode.md section 2). */
export type Tick = number;

// v1 (additive): units named by the sim, protocol and component contracts.

/** Mass in integer grams (dust, Dust Cell contents; world-and-dust-simulation.md section 4.1). UI shows kg. */
export type Grams = number;

/** Angle in radians. */
export type Radians = number;

/** Angle in degrees (UI and docs only; the sim works in radians). */
export type Degrees = number;

/** Speed in metres per second. */
export type MetresPerSecond = number;

// ---- v1.1 (M2-W0-T01, additive): power units for the v1.0 power grid (power.json `peakKw`, `storageKwh`) ----------

/** Power in kilowatts (solar output, machine draw). */
export type Kilowatts = number;

/** Energy in kilowatt-hours (Night Cell storage). */
export type KilowattHours = number;
