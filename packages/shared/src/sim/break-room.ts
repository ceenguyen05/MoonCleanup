// @contract sim/break-room v1 (M3-W3-T04, additive; no PROTOCOL_VERSION / SAVE_FORMAT_VERSION bump)
// @consumers packages/sim (break-room/: rules, scoring, board, META keys), apps/client/src/{sim-host,net,ui} (send the
//   intents through RoomHost.sendIntent, render the board / notices from the events and read-outs),
//   apps/server/src/net/shift (routes the intents as family `meta`: MoonRoomSim.applyMetaEndingIntent forwards them)
//
// Break Room activities at an outpost:
//  - Puck Toss: a low-G toss game with the house puck. A round is `tossesPerRound` tosses at lanes of set lengths; the
//    sim flies each toss analytically (same launch model as a carried puck throw: tool-feel.json speeds / pitch / height,
//    lunar gravity) and scores the landing by ring. Cosmetic only (medal + per-Contract board), never Lumens.
//  - Notice Board: pinned messages, a preset phrase (anyone) or a short sanitised free text (Staff and up). Removing a
//    notice: its author or Staff and up. Rate-limited and capped by `break-room` rules (game-data BREAK_ROOM_RULES).

import { z } from "zod";
import { RequestIdSchema } from "../ids";
import type { RequestId } from "../ids";

// ---- Notice Board ---------------------------------------------------------------------------------------------------

/** Hard cap of a free-text notice, in code points, after sanitising. */
export const NOTICE_TEXT_MAX_CHARS = 80;
/** Wire cap of the raw text (before sanitising; generous for combining marks the sanitiser drops). */
export const NOTICE_TEXT_WIRE_MAX = 160;
/** Most notices the board can ever hold (the data value may be lower). */
export const NOTICE_BOARD_MAX = 16;

/** Preset Notice Board phrases (display text lives in the client string tables). */
export const NOTICE_PHRASE_IDS = [
  "notice.welcome_crew",
  "notice.great_shift",
  "notice.break_time",
  "notice.rail_jam",
  "notice.mug_missing",
  "notice.polish_target",
  "notice.night_shift",
  "notice.thanks_robots",
  "notice.puck_toss_challenge",
  "notice.beacon_run_challenge",
  "notice.mind_the_dust",
  "notice.back_soon",
] as const;
export type NoticePhraseId = (typeof NOTICE_PHRASE_IDS)[number];
export const NoticePhraseIdSchema = z.enum(NOTICE_PHRASE_IDS);

const CONTROL_OR_FORMAT_RE = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/gu;
const ALLOWED_CHAR_RE = /[\p{L}\p{M}\p{N}\p{P}\p{Sc}\p{Sm} ]/u;

/**
 * Sanitises a free-text notice: NFC, drops control / format / bidi / private-use characters and anything outside
 * letters, marks, digits, punctuation, currency / math symbols and space; at most 2 combining marks per base letter;
 * collapses whitespace runs; trims; caps at NOTICE_TEXT_MAX_CHARS code points. Deterministic (no locale data beyond the
 * Unicode tables of the engine). Returns "" when nothing is left. The server applies its profanity list on top.
 */
export function sanitizeNoticeText(raw: string): string {
  if (typeof raw !== "string") return "";
  const src = raw.length > NOTICE_TEXT_WIRE_MAX * 2 ? raw.slice(0, NOTICE_TEXT_WIRE_MAX * 2) : raw;
  const s = src.normalize("NFC").replace(/\s/gu, " ").replace(CONTROL_OR_FORMAT_RE, "");
  let out = "";
  let count = 0;
  let marks = 0;
  let lastSpace = true;
  for (const ch of s) {
    if (!ALLOWED_CHAR_RE.test(ch)) continue;
    if (ch === " ") {
      if (lastSpace) continue;
      lastSpace = true;
      marks = 0;
    } else if (/\p{M}/u.test(ch)) {
      if (lastSpace || marks >= 2) continue;
      marks++;
    } else {
      lastSpace = false;
      marks = 0;
    }
    if (count >= NOTICE_TEXT_MAX_CHARS) break;
    out += ch;
    count++;
  }
  return out.trimEnd();
}

/** One pinned notice (board read-out / `notice.posted`). Exactly one of `phraseId` / `text` is set. */
export interface NoticeRow {
  readonly messageId: number;
  readonly phraseId: NoticePhraseId | null;
  readonly text: string | null;
  /** Author display name at post time ("" when unknown, e.g. restored from a save). */
  readonly authorName: string;
  /** Present slot of the author, or -1. */
  readonly authorSlot: number;
  readonly postedTick: number;
}

export const NOTICE_REMOVE_REASONS = ["removed", "moderated", "evicted"] as const;
export type NoticeRemoveReason = (typeof NOTICE_REMOVE_REASONS)[number];

// ---- Puck Toss ------------------------------------------------------------------------------------------------------

export const PUCK_TOSS_MEDALS = ["gold", "silver", "bronze", "none"] as const;
export type PuckTossMedal = (typeof PUCK_TOSS_MEDALS)[number];

export const PUCK_TOSS_CANCEL_REASONS = ["requested", "timeout", "left_break_room", "disconnected", "ending"] as const;
export type PuckTossCancelReason = (typeof PUCK_TOSS_CANCEL_REASONS)[number];

/** Charge and lateral aim travel as integers (milli-units) so every host scores identical inputs identically. */
export const PUCK_TOSS_CHARGE_MAX = 1000;
export const PUCK_TOSS_AIM_MAX = 1000;
/** Most board entries the Contract keeps (the data value may be lower). */
export const PUCK_TOSS_BOARD_MAX = 10;

/** One per-Contract board entry (best round per member). */
export interface PuckTossBoardRow {
  readonly rank: number;
  readonly score: number;
  readonly bulls: number;
  readonly medal: PuckTossMedal;
  readonly displayName: string;
}

/** Active round of a member (HUD read-out). */
export interface PuckTossRoundView {
  readonly tossIndex: number;
  readonly tossesPerRound: number;
  readonly score: number;
  readonly bulls: number;
  /** Lane length of the next toss, metres. */
  readonly laneM: number;
  /** A toss is in the air (its landing has not resolved yet). */
  readonly inFlight: boolean;
}

// ---- Intents --------------------------------------------------------------------------------------------------------

export interface PuckTossStartIntent {
  readonly kind: "puck_toss_start";
  readonly requestId: RequestId;
}
export interface PuckTossThrowIntent {
  readonly kind: "puck_toss_throw";
  readonly requestId: RequestId;
  /** 0..PUCK_TOSS_CHARGE_MAX: launch speed between tool-feel throwMinMps and throwMaxMps. */
  readonly charge: number;
  /** -PUCK_TOSS_AIM_MAX..PUCK_TOSS_AIM_MAX: lateral aim, fraction of the data `maxAimDeg` (right positive). */
  readonly aim: number;
}
export interface PuckTossCancelIntent {
  readonly kind: "puck_toss_cancel";
  readonly requestId: RequestId;
}
export interface NoticePostIntent {
  readonly kind: "notice_post";
  readonly requestId: RequestId;
  readonly phraseId?: NoticePhraseId;
  readonly text?: string;
}
export interface NoticeRemoveIntent {
  readonly kind: "notice_remove";
  readonly requestId: RequestId;
  readonly messageId: number;
}

export type BreakRoomIntent =
  PuckTossStartIntent | PuckTossThrowIntent | PuckTossCancelIntent | NoticePostIntent | NoticeRemoveIntent;
export type BreakRoomIntentKind = BreakRoomIntent["kind"];

export const BREAK_ROOM_INTENT_KINDS = [
  "puck_toss_start",
  "puck_toss_throw",
  "puck_toss_cancel",
  "notice_post",
  "notice_remove",
] as const satisfies readonly BreakRoomIntentKind[];

export function isBreakRoomIntentKind(kind: string): kind is BreakRoomIntentKind {
  return (BREAK_ROOM_INTENT_KINDS as readonly string[]).includes(kind);
}

/** Reject codes of a Break Room intent (<= 32 chars, `intent_refused.code`). */
export const BREAK_ROOM_REJECT_REASONS = [
  "not_present",
  "not_in_break_room",
  "in_vehicle",
  "blocked",
  "round_active",
  "no_round",
  "in_flight",
  "cooldown",
  "bad_input",
  "empty",
  "role_blocked",
  "rate_limited",
  "author_cap",
  "not_found",
  "not_allowed",
  /** Server only: a free-text notice failed the server's text filter (additive M3-W3). */
  "filtered",
] as const;
export type BreakRoomRejectReason = (typeof BREAK_ROOM_REJECT_REASONS)[number];

export type BreakRoomResult =
  | { readonly requestId: RequestId; readonly ok: true }
  | { readonly requestId: RequestId; readonly ok: false; readonly code: BreakRoomRejectReason };

// ---- Wire schemas (ONLINE_INTENT_ROUTES, family `meta`) --------------------------------------------------------------

export const PuckTossStartPayloadSchema = z.object({ requestId: RequestIdSchema });
export const PuckTossThrowPayloadSchema = z.object({
  requestId: RequestIdSchema,
  charge: z.int().min(0).max(PUCK_TOSS_CHARGE_MAX),
  aim: z.int().min(-PUCK_TOSS_AIM_MAX).max(PUCK_TOSS_AIM_MAX),
});
export const PuckTossCancelPayloadSchema = z.object({ requestId: RequestIdSchema });
export const NoticePostPayloadSchema = z
  .object({
    requestId: RequestIdSchema,
    phraseId: NoticePhraseIdSchema.optional(),
    text: z.string().min(1).max(NOTICE_TEXT_WIRE_MAX).optional(),
  })
  .refine((p) => (p.phraseId === undefined) !== (p.text === undefined), { message: "exactly one of phraseId / text" });
export const NoticeRemovePayloadSchema = z.object({
  requestId: RequestIdSchema,
  messageId: z.int().min(1).max(0xffff_ffff),
});

export const BreakRoomIntentSchema = z.union([
  PuckTossStartPayloadSchema.extend({ kind: z.literal("puck_toss_start") }),
  PuckTossThrowPayloadSchema.extend({ kind: z.literal("puck_toss_throw") }),
  PuckTossCancelPayloadSchema.extend({ kind: z.literal("puck_toss_cancel") }),
  NoticePostPayloadSchema.and(z.object({ kind: z.literal("notice_post") })),
  NoticeRemovePayloadSchema.extend({ kind: z.literal("notice_remove") }),
]);

// ---- Server -> client boards (additive, no PROTOCOL_VERSION bump) --------------------------------------------------------

/** Personal Puck Toss best of a member (ProfileMeta `puckToss`; the server seeds and writes it, like `beaconRun`). */
export const PuckTossPlayerBestSchema = z.object({
  score: z.int().min(0).max(100_000),
  bulls: z.int().min(0).max(100),
  medal: z.enum(PUCK_TOSS_MEDALS),
  /** Finished rounds, all time. */
  rounds: z.int().min(0).max(0xffff_ffff).default(0),
});
export type PuckTossPlayerBest = z.output<typeof PuckTossPlayerBestSchema>;

export const PuckTossBoardRowSchema = z.object({
  rank: z.int().min(1).max(PUCK_TOSS_BOARD_MAX),
  score: z.int().min(0).max(100_000),
  bulls: z.int().min(0).max(100),
  medal: z.enum(PUCK_TOSS_MEDALS),
  displayName: z.string().max(32),
});

/**
 * `puck_toss_board` (server -> client): the Contract's Puck Toss board (best round per member, ranked) and the
 * recipient's own stored personal best (`own`, null = no finished round yet). Sent on join and (coalesced, <= 1 per 2 s)
 * after a finished round.
 */
export const PuckTossBoardPayloadSchema = z.object({
  rows: z.array(PuckTossBoardRowSchema).max(PUCK_TOSS_BOARD_MAX),
  own: PuckTossPlayerBestSchema.nullable(),
});
export type PuckTossBoardPayload = z.output<typeof PuckTossBoardPayloadSchema>;

export const NoticeRowSchema = z.object({
  messageId: z.int().min(1).max(0xffff_ffff),
  phraseId: NoticePhraseIdSchema.nullable(),
  text: z.string().max(NOTICE_TEXT_WIRE_MAX).nullable(),
  authorName: z.string().max(32),
  authorSlot: z.int().min(-1).max(31),
  postedTick: z.int().min(-0x7fff_ffff).max(0xffff_ffff),
});

/**
 * `notice_board` (server -> client): the pinned notices, oldest first. Sent on join and (coalesced, <= 1 per 2 s) after
 * a post, removal or eviction.
 */
export const NoticeBoardPayloadSchema = z.object({
  notices: z.array(NoticeRowSchema).max(NOTICE_BOARD_MAX),
});
export type NoticeBoardPayload = z.output<typeof NoticeBoardPayloadSchema>;
