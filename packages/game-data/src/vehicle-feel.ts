// Vehicle handling feel table (game-feel-and-controls.md section 5.2), moved out of sim's `vehicles/handling.ts`.
// Validated at module load by `VehicleFeelTableSchema` (shared config/vehicle-feel.schema v1) and deep-frozen. Economy
// numbers stay in `data/vehicles.json`; keys here are the same `vehicle.<id>` ids. All five vehicles are defined (Trundle
// M1; Skiff, Carryall, Bulldust, Behemoth M2-W3). Pure: no DOM, no Node, no three.
import { VehicleFeelTableSchema, type VehicleFeelDef } from "@moon-cleanup/shared";

export type { VehicleFeelDef };

const RAW_VEHICLE_FEEL = {
  schemaVersion: 1,
  vehicles: {
    "vehicle.trundle": {
      probeForwardM: [0.55, -0.35, -0.35],
      probeRightM: [0, -0.55, 0.55],
      restLengthM: 0.18,
      travelM: 0.05,
      wheelRadiusM: 0.2,
      springHz: 3.0,
      springZeta: 0.5,
      accelS: 1.0,
      brakeMps2: 6.0,
      coastMps2: 2.0,
      reverseMps: 1.5,
      turnDegPerS: 120,
      turnInPlaceDegPerS: 90,
      inPlaceSpeedMps: 0.2,
      gripPerS: 20,
      handbrakeGripMult: 0.35,
      steerRatePerS: 8,
      groundSnapM: 0.4,
      boostMeterS: 4.0,
      boostRegenDelayS: 1.0,
      boostRegenPerS: 0.5,
      tractionFadeStartDeg: 20,
      slideStartDeg: 25,
      slideFriction: 0.2,
      drumForwardM: 0.55,
      handleBackM: 0.9,
      enterReachM: 2.5,
      // Hopper tip time before Fast Tip (-40 % / -70 %: 1.2 s / 0.6 s). Provisional feel value; design confirms.
      tipS: 2.0,
    },
    // M2-W3: game-feel-and-controls section 5.2 columns. The sim keeps a 3-probe layout for every vehicle (front axle /
    // intake, rear left, rear right); body sizes from art-direction section 5.2. handleBackM = driver seat distance
    // behind the chassis centre (seated vehicles use VEHICLE_ROLES seat markers for the exact seat point).
    "vehicle.skiff": {
      probeForwardM: [1.0, -0.8, -0.8],
      probeRightM: [0, -0.75, 0.75],
      restLengthM: 0.35,
      travelM: 0.18,
      wheelRadiusM: 0.42,
      springHz: 1.6,
      springZeta: 0.35,
      accelS: 2.2,
      brakeMps2: 6.0,
      coastMps2: 0.8,
      reverseMps: 2.6,
      turnDegPerS: 95,
      turnInPlaceDegPerS: 45,
      inPlaceSpeedMps: 0.2,
      gripPerS: 6,
      handbrakeGripMult: 0.35,
      steerRatePerS: 6,
      groundSnapM: 0.4,
      boostMeterS: 4.0,
      boostRegenDelayS: 1.0,
      boostRegenPerS: 0.5,
      tractionFadeStartDeg: 20,
      slideStartDeg: 25,
      slideFriction: 0.2,
      drumForwardM: 1.35,
      handleBackM: 0.2,
      enterReachM: 2.5,
      tipS: 2.0,
    },
    "vehicle.carryall": {
      probeForwardM: [1.9, -1.8, -1.8],
      probeRightM: [0, -1.1, 1.1],
      restLengthM: 0.4,
      travelM: 0.22,
      wheelRadiusM: 0.45,
      springHz: 1.4,
      springZeta: 0.4,
      accelS: 3.0,
      brakeMps2: 5.0,
      coastMps2: 0.8,
      reverseMps: 3.0,
      turnDegPerS: 60,
      turnInPlaceDegPerS: 30,
      inPlaceSpeedMps: 0.2,
      gripPerS: 8,
      handbrakeGripMult: 0.35,
      steerRatePerS: 5,
      groundSnapM: 0.45,
      boostMeterS: 4.0,
      boostRegenDelayS: 1.0,
      boostRegenPerS: 0.5,
      tractionFadeStartDeg: 20,
      slideStartDeg: 25,
      slideFriction: 0.2,
      drumForwardM: 0,
      handleBackM: 0,
      enterReachM: 2.5,
      tipS: 2.5,
    },
    "vehicle.bulldust": {
      probeForwardM: [2.1, -2.0, -2.0],
      probeRightM: [0, -1.15, 1.15],
      restLengthM: 0.45,
      travelM: 0.2,
      wheelRadiusM: 0.55,
      springHz: 1.5,
      springZeta: 0.4,
      accelS: 3.2,
      brakeMps2: 4.0,
      coastMps2: 1.0,
      reverseMps: 2.5,
      turnDegPerS: 55,
      turnInPlaceDegPerS: 30,
      inPlaceSpeedMps: 0.2,
      gripPerS: 9,
      handbrakeGripMult: 0.35,
      steerRatePerS: 4,
      groundSnapM: 0.5,
      boostMeterS: 4.0,
      boostRegenDelayS: 1.0,
      boostRegenPerS: 0.5,
      tractionFadeStartDeg: 20,
      slideStartDeg: 25,
      slideFriction: 0.2,
      drumForwardM: 2.6,
      handleBackM: 0,
      enterReachM: 2.5,
      tipS: 3.0,
    },
    "vehicle.behemoth": {
      probeForwardM: [3.4, -3.4, -3.4],
      probeRightM: [0, -1.9, 1.9],
      restLengthM: 0.5,
      travelM: 0.15,
      wheelRadiusM: 0.35,
      springHz: 0.9,
      springZeta: 0.5,
      accelS: 4.5,
      brakeMps2: 3.0,
      coastMps2: 1.5,
      reverseMps: 1.9,
      turnDegPerS: 30,
      turnInPlaceDegPerS: 20,
      inPlaceSpeedMps: 0.3,
      gripPerS: 14,
      handbrakeGripMult: 0.35,
      steerRatePerS: 3,
      groundSnapM: 0.5,
      boostMeterS: 4.0,
      boostRegenDelayS: 1.0,
      boostRegenPerS: 0.5,
      tractionFadeStartDeg: 20,
      slideStartDeg: 25,
      slideFriction: 0.2,
      drumForwardM: 4.2,
      handleBackM: 0,
      enterReachM: 3.0,
      tipS: 4.0,
    },
  },
};

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** Parses a vehicle-feel table; throws one error listing every issue path. */
export function parseVehicleFeel(raw: unknown): Readonly<Record<string, VehicleFeelDef>> {
  const result = VehicleFeelTableSchema.safeParse(raw);
  if (!result.success) {
    const lines = result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
    throw new Error(`vehicle-feel failed validation:\n${lines.join("\n")}`);
  }
  return deepFreeze(result.data.vehicles);
}

/** Handling feel by `vehicle.<id>`; same shape and values as sim's former `VEHICLE_HANDLING`. */
export const VEHICLE_FEEL: Readonly<Record<string, VehicleFeelDef>> = parseVehicleFeel(RAW_VEHICLE_FEEL);
