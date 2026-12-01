// Server extras section of the room header (db header flag bit4): the social state (incident reports, cleanup orders,
// nextReportId, service-call day) and the meta-ending state (ending played / rewards paid, Showcase flag, Beacon Run
// bests and points). The sim META section has no slot for them (`captureSocialState` / `captureMetaEndingState` are
// separate sim keys). Layout version 1 is UTF-8 JSON `{"s": SocialState, "e": MetaEndingState}`: both are small plain-data
// shapes the sim re-validates with its zod schemas on restore, and JSON keeps old rooms trivially forward-readable (a
// missing key is the zero state). Event-time only (a checkpoint write / probe); it allocates, never on the tick path.

import { ROOM_SIM_EXTRAS_MAX_BYTES } from "@moon-cleanup/db";
import type { MetaEndingState, SocialState } from "@moon-cleanup/shared";

/** Extras layout version written by this build. A bump needs a reader for version 1 first (stored rooms keep theirs). */
export const SHIFT_EXTRAS_VERSION = 1;

/** The two states the extras section carries (the sim's own capture shapes). */
export interface ShiftExtrasState {
  readonly social: SocialState;
  readonly ending: MetaEndingState;
}

/** Restore sink: the sim's `restoreSocialState` / `restoreMetaEndingState` (each re-validates untrusted input). */
export interface ShiftExtrasSink {
  restoreSocialState(input: unknown): boolean;
  restoreMetaEndingState(input: unknown): boolean;
}

export type ShiftExtrasRestoreResult =
  | { readonly ok: true; readonly social: boolean; readonly ending: boolean }
  | { readonly ok: false; readonly code: "unsupported_version" | "malformed" };

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * Encodes the extras bytes. When the JSON exceeds the db bound (64 reports of 20-character names stay far below it, but
 * the bound is enforced anyway) the oldest Incident Reports are dropped until it fits: a save is never refused over them.
 */
export function encodeShiftExtras(state: ShiftExtrasState): { version: number; bytes: Uint8Array } {
  let reports = state.social.incidentReports;
  for (;;) {
    const social =
      reports === state.social.incidentReports ? state.social : { ...state.social, incidentReports: reports };
    const bytes = encoder.encode(JSON.stringify({ s: social, e: state.ending }));
    if (bytes.byteLength <= ROOM_SIM_EXTRAS_MAX_BYTES || reports.length === 0) {
      return { version: SHIFT_EXTRAS_VERSION, bytes };
    }
    reports = reports.slice(Math.max(1, reports.length >> 2));
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Restores a stored extras section into the sim through `sink`. Untrusted bytes: any parse failure changes nothing.
 * A key the sim refuses (schema mismatch) leaves that half at its default and is reported in the result.
 */
export function restoreShiftExtras(
  extras: { readonly version: number; readonly bytes: Uint8Array },
  sink: ShiftExtrasSink,
): ShiftExtrasRestoreResult {
  if (extras.version !== SHIFT_EXTRAS_VERSION) return { ok: false, code: "unsupported_version" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(extras.bytes));
  } catch {
    return { ok: false, code: "malformed" };
  }
  if (!isRecord(parsed)) return { ok: false, code: "malformed" };
  const social = parsed.s === undefined ? true : sink.restoreSocialState(parsed.s);
  const ending = parsed.e === undefined ? true : sink.restoreMetaEndingState(parsed.e);
  return { ok: true, social, ending };
}
