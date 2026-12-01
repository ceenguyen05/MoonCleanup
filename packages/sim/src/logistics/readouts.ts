// Logistics read-outs for the production view layer (production-views RailViewState / CargoViewState rows), UI and
// audio (mutable, reused by the caller; never hashed). Positions are moon-centred metres; `x, y, z` of a rail piece is
// its pivot on the rail's base plane (ground + its elevation); `fx..` the unit heading, `ux..` the unit up. The
// integrator builds the view quaternion from (forward, up) and passes `lengthM` / `open01` straight through.

/** One Glide Rail piece (RailViewState). */
export class RailSegmentReadout {
  index = 0;
  /** RailSegmentId (= index) and structure id. */
  segmentId = 0;
  structureId = 0;
  pieceId = "";
  /** Shared RailSegmentKind (`straight` ... `stop`; `curve` until the contract names it). */
  kindId = "";
  /** production-rails RailPieceKind template: straight | fork | join | stop. */
  viewPiece: "straight" | "fork" | "join" | "stop" = "straight";
  x = 0;
  y = 0;
  z = 0;
  fx = 0;
  fy = 0;
  fz = 1;
  ux = 0;
  uy = 1;
  uz = 0;
  /** Path length (straight template scale), signed curve turn (radians, + = right), rise, metres. */
  lengthM = 0;
  turnRad = 0;
  riseM = 0;
  /** Elevation of the input above the ground, metres. */
  heightM = 0;
  /** Mirrored (curve / fork branch / join input on the left). */
  mirrored = false;
  /** Rail Stop: 0 = bar up (holding), 1 = lowered (open). 1 for every other kind. */
  open01 = 1;
  /** Fork: 0 alternate, 1 overflow. */
  forkMode = 0;
  /** Downstream segment ids per output (-1 none) and the Gate / structure each output feeds (-1 none). */
  next0 = -1;
  next1 = -1;
  feeds0 = -1;
  feeds1 = -1;
  /** Input taken by a structure (Roost / Nest / Puck Former structure id) or -1. */
  sourceId = -1;
  /** Auto-laid Roost feeder. */
  feeder = false;
  /** Items riding the piece now. */
  items = 0;
}

/** One item riding a rail (CargoViewState). */
export class RailItemReadout {
  index = 0;
  /** RailItemKind code (0 puck, 1 stack, 2 bale), id and the production-rails cargo template. */
  kind = 0;
  kindId: "puck" | "stack" | "bale" = "puck";
  viewKind: "dust_puck" | "bale" = "dust_puck";
  grams = 0;
  /** `material.<id>` carried (regolith dust unless a machine put it on the rail). */
  materialId = "material.regolith_dust";
  segmentId = 0;
  /** 0 .. 1 along its path on the segment. */
  pos01 = 0;
  spawnTick = 0;
  /** Rail centre-line point on the rail base plane (the view lifts it onto the rail top). */
  x = 0;
  y = 0;
  z = 0;
  fx = 0;
  fy = 0;
  fz = 1;
  ux = 0;
  uy = 1;
  uz = 0;
  /** Held (blocked) this tick. */
  waiting = false;
}

/** A Receiving Gate (outpost) or Field Gate. */
export class GateReadout {
  index = 0;
  fieldGate = false;
  /** Outpost Gate entity id or Field Gate structure id. */
  gateId = 0;
  railInputs = 0;
  inputsUsed = 0;
  chuteFaces = 0;
  /** Rail load over the last throughput window, 0 .. 1+ (units / capacity of the connected inputs). */
  load01 = 0;
  overloaded = false;
  /** Field Gate mini-Railshot progress (grams sold there since the last shot, and the interval); 0 for outposts. */
  railshotGrams = 0;
  railshotEveryGrams = 0;
  deliveredGrams = 0;
  x = 0;
  y = 0;
  z = 0;
}

/** A Puck Former (ProductionViewState kind `puck_former`). */
export class FormerReadout {
  index = 0;
  structureId = 0;
  /** MachineState-like: running | idle | output_full | off. */
  state = "idle";
  bufferGrams = 0;
  bufferCapGrams = 0;
  /** Stack release progress 0 .. 1 (stack mass / max, or the release timer, whichever is further). */
  progress01 = 0;
  linked = false;
  enabled = true;
  pouring = 0;
  x = 0;
  y = 0;
  z = 0;
  fx = 0;
  fy = 0;
  fz = 1;
}

/** One Railshot sled (the away sequence: charge, launch, flight, away). */
export class RailshotReadout {
  slot = 0;
  active = false;
  launcherId = 0;
  fieldGate = false;
  /** 0 charging, 1 flight, 2 away (done; slot reusable). */
  phase = 0;
  /** Progress within the phase, 0 .. 1. */
  t01 = 0;
  kg = 0;
  valueLm = 0;
  /** Launcher ground point and the sled position (ballistic arc toward the sky), moon-centred metres. */
  ox = 0;
  oy = 0;
  oz = 0;
  x = 0;
  y = 0;
  z = 0;
}

/** Shift logistics totals (UI logistics slice). */
export class LogisticsSummaryReadout {
  segments = 0;
  railItemsInFlight = 0;
  /** Per RailItemKind code (0 puck, 1 stack, 2 bale): items riding now and kg delivered this session. */
  inFlightByKind: [number, number, number] = [0, 0, 0];
  deliveredKgByKind: [number, number, number] = [0, 0, 0];
  deliveredKgSession = 0;
  railshotKg = 0;
  railshotNextAtKg = 0;
  shots = 0;
  shippedKg = 0;
  shippedLm = 0;
  allowanceLm = 0;
  formers = 0;
  fieldGates = 0;
}
