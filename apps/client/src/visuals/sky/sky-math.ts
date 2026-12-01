// Small pure helpers of the sky: angular sizes and the world direction convention. No three.
//
// Convention (shared with the render bench): azimuth is measured from +X toward +Z, elevation from the horizon up, so the
// direction is (cos(el) cos(az), sin(el), cos(el) sin(az)). Camera right is world -x when looking down +z (M0-W2-T07).

const DEG = Math.PI / 180;

/**
 * Apparent diameters (degrees). Sun 0.53 is physical; the Earth is 1.9 physical, 2.4 in the art direction (D-09), raised
 * to 3.4 in the map/visual pass 2026-11-20 (about 55 px at 1080p / vFOV 60): a backdrop presence like the reference's.
 */
export const SUN_DIAMETER_DEG = 0.53;
export const EARTH_DIAMETER_DEG = 3.4;

export interface Direction {
  x: number;
  y: number;
  z: number;
}

export function directionFromAzEl(azimuthDeg: number, elevationDeg: number, out: Direction): Direction {
  const el = elevationDeg * DEG;
  const az = azimuthDeg * DEG;
  out.x = Math.cos(el) * Math.cos(az);
  out.y = Math.sin(el);
  out.z = Math.cos(el) * Math.sin(az);
  return out;
}

/** Radius of a sphere that subtends `diameterDeg` from `distanceM` away. */
export function sphereRadiusForAngle(diameterDeg: number, distanceM: number): number {
  return distanceM * Math.sin((diameterDeg * DEG) / 2);
}

/** Edge of a camera-facing square that subtends `diameterDeg` from `distanceM` away. */
export function quadEdgeForAngle(diameterDeg: number, distanceM: number): number {
  return 2 * distanceM * Math.tan((diameterDeg * DEG) / 2);
}

/** Pixels subtended by `diameterDeg` for a vertical field of view and a render height in pixels. */
export function pixelsForAngle(diameterDeg: number, verticalFovDeg: number, heightPx: number): number {
  return (Math.tan((diameterDeg * DEG) / 2) / Math.tan((verticalFovDeg * DEG) / 2)) * heightPx;
}

// ---- M3 sky polish (VT-M3-03, VT-M3-09): pure, cosmetic clocks and the sunrise-glint envelope ------------------------

/** Earth libration amplitudes (degrees, longitude / latitude) and periods (seconds, cosmetic): total wobble stays <= 6 deg. */
export const EARTH_LIBRATION = { lonDeg: 4.2, latDeg: 3.4, lonPeriodS: 340, latPeriodS: 470 } as const;
/** Spin of the continents and extra drift of the clouds (radians per second, cosmetic: a slow, visible turn). */
export const EARTH_SPIN_RAD_PER_S = 0.0011;
export const EARTH_CLOUD_DRIFT_RAD_PER_S = 0.0042;

/** Libration angles (radians) at `timeS`: `lon` about the spin axis, `lat` about the view's horizontal axis. */
export function earthLibration(timeS: number, out: { lon: number; lat: number }): { lon: number; lat: number } {
  const L = EARTH_LIBRATION;
  out.lon = L.lonDeg * DEG * Math.sin((timeS / L.lonPeriodS) * Math.PI * 2);
  out.lat = L.latDeg * DEG * Math.sin((timeS / L.latPeriodS) * Math.PI * 2 + 1.1);
  return out;
}

/**
 * Thermal-glint sunrise envelope (0..1) from the sun's elevation (degrees): 0 below -0.5 (no pop at the rim), ramps in over
 * the first degrees, peaks near 3 degrees and eases out by 14, so the warm tint and the glints settle as the day warms up.
 */
export function sunriseGlint(elevationDeg: number): number {
  const rise = Math.min(1, Math.max(0, (elevationDeg + 0.5) / 3.5));
  const fall = Math.min(1, Math.max(0, (elevationDeg - 3) / 11));
  const up = rise * rise * (3 - 2 * rise);
  const down = fall * fall * (3 - 2 * fall);
  return up * (1 - down);
}
