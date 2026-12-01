// Flat read-out offsets of the Shine meter, Next Requisition tracker and Spot Check (no imports: safe for the main bundle).

/** `shine`: sim `ShineReadout` (pct is 0 .. 100). Credited plots: index 0..5 = slot, 6 = flock. */
export const SHINE_PLOTS = 0;
export const SHINE_TOTAL = 1;
export const SHINE_PCT = 2;
export const SHINE_MILESTONE_PCT = 3;
export const SHINE_NEXT_PCT = 4;
export const SHINE_NEXT_PLOTS = 5;
export const SHINE_TO_NEXT = 6;
export const SHINE_PROGRESS01 = 7;
export const SHINE_UNATTRIBUTED = 8;
export const SHINE_PCT_PER_PLOT = 9;
export const SHINE_CREDITED0 = 10;
export const SHINE_CONTRIBUTORS = 7;
export const SHINE_LEN = SHINE_CREDITED0 + SHINE_CONTRIBUTORS;

/** `req`: sim `RequisitionReadout` of the own slot (price -1 = not buyable now). Empty array = nothing tracked. */
export const REQ_PRICE = 0;
export const REQ_FUNDED01 = 1;
export const REQ_FUNDED_PCT = 2;
export const REQ_LAST_PING_PCT = 3;
export const REQ_AFFORDABLE = 4;
export const REQ_LEN = 5;

/** `spot`: answer of the last Spot Check request. Empty array = never requested (or stopped). */
export const SPOT_SEQ = 0;
/** One of `SPOT_STATUS_*`. */
export const SPOT_STATUS = 1;
export const SPOT_PLOT = 2;
/** PlotState of the tracked plot. */
export const SPOT_STATE = 3;
/** Whole metres from the avatar to the tracked plot centre. */
export const SPOT_DIST = 4;
/** Unit direction of the plot centre. */
export const SPOT_X = 5;
export const SPOT_Y = 6;
export const SPOT_Z = 7;
export const SPOT_RANGE = 8;
export const SPOT_LEN = 9;
/** A plot is found and tracked. */
export const SPOT_STATUS_TRACKING = 1;
/** Nothing unpolished within range. */
export const SPOT_STATUS_NONE = 2;
/** The tracked plot was polished. */
export const SPOT_STATUS_DONE = 3;
