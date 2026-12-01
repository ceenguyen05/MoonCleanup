// Robot read-outs for visuals, animation, UI and the Equipment Cards (mutable, reused by the caller; never hashed).

/** One robot (Sandpiper / Plover / Albatross). */
export class RobotReadout {
  /** Robot index (0 .. roostCap - 1 Roost units, then Albatross) and entity id. */
  index = 0;
  entityId = 0;
  /** Kind code (0 Sandpiper, 1 Plover, 2 Albatross) and `robot.<id>`. */
  kindCode = 0;
  kindId = "";
  /** UI state code (RS_*; index into robots.json `states[]`) and its coarse light class (LIGHT_*). */
  state = 0;
  stateId = "";
  lightClass = 0;
  /** Seconds since the state began (state-light patterns: flash x3, blinks). */
  stateAgeS = 0;
  alert = false;
  /** Render position on the ground (moon-centred metres; Albatross hops add the arc height). */
  x = 0;
  y = 0;
  z = 0;
  /** Unit forward (tangent) for the heading. */
  fx = 1;
  fy = 0;
  fz = 0;
  /** Bin (crop) fill 0 .. 1 and grams. */
  bin01 = 0;
  binGrams = 0;
  /** Roost structure id (local units) or -1. */
  homeId = -1;
  /** Plot being worked or flown to, or -1. */
  targetPlotId = -1;
  /** Albatross hop progress 0 .. 1 while hopping (0 otherwise): ballistic arc + wing fold. */
  hop01 = 0;
  /** Sweeping now (brush / beak contact: peck-sweep cycle). */
  sweeping = false;
  /** Moving (gait). */
  moving = false;
}

/** One Roost (Equipment Card). */
export class RoostReadout {
  index = 0;
  structureId = 0;
  plotId = 0;
  /** Unit housed: kind code and id. */
  kindCode = 0;
  kindId = "";
  robotEntityId = 0;
  /** State of its robot (RS_*). */
  state = 0;
  storeGrams = 0;
  storeCapGrams = 0;
  binGrams = 0;
  binCapGrams = 0;
  rateM2ps = 0;
  rings = 0;
  patchPlots = 0;
  /** Patch plots Polished (or Empty / given up); counted on read. */
  patchDone = 0;
  uplink = true;
  grounded = false;
  /** Seconds left of a Re-site downtime (0 = working). */
  resiteRemainingS = 0;
  /** Can upgrade to Plover (Sandpiper Roost, Plover sold) and the price. */
  upgradeLm = 0;
  /** Unit direction of the Roost. */
  ux = 0;
  uy = 1;
  uz = 0;
}

/** One Nest (Equipment Card). */
export class NestReadout {
  index = 0;
  structureId = 0;
  plotId = 0;
  bales = 0;
  capacityBales = 0;
  /** Group fill (Nests within groupRadiusM), 0 .. 1; Albatross skip groups at or above fullFrac. */
  groupFill01 = 0;
  chute = false;
  uplink = true;
  ux = 0;
  uy = 1;
  uz = 0;
}

/** Visible technical caps ("Roosts 3 / 24"). */
export class RobotCapsReadout {
  roostsUsed = 0;
  roostsCap = 0;
  ploversUsed = 0;
  albatrossUsed = 0;
  albatrossCap = 0;
  nests = 0;
  /** Nests the Albatross count needs (ceil(albatross / nestPerUnits)). */
  nestsNeeded = 0;
  hardCap = 0;
  /** Next prices (-1 = cannot buy: cap reached). */
  nextRoostLm = -1;
  nextAlbatrossLm = -1;
  nestLm = 0;
  ploverUpgradeLm = 0;
}

/**
 * A robot started a plot (WDS section 4.8 `robot.plot` intent; netcode M2-W5-T02 replicates it). Pooled per tick.
 * Lanes run parallel to the plot's u axis at v = v0Mm + k * spacingMm (k = 0 .. lanes - 1, alternating direction,
 * lane k spans its probed extent); chunks every `chunkTicks` from `startTick`.
 */
export class RobotPlotIntent {
  robotId = 0;
  plotId = 0;
  startTick = 0;
  widthCm = 0;
  depth16 = 0;
  speedCmPerS = 0;
  lanes = 0;
  v0Mm = 0;
  spacingMm = 0;
}
