// Player-facing strings of the Break Room UI (Puck Toss HUD, Notice Board). Kept in this module so the localization pass can
// lift them in one go; `formatBreak` fills `{name}` placeholders. Reject text comes from `STRINGS.breakRoomRejects`.
// Corporate-cheerful, no reference-game terms.

import type { NoticePhraseId, PuckTossCancelReason, PuckTossMedal } from "@moon-cleanup/shared";
import { STRINGS } from "../strings";

export const BREAK_ROOM_STRINGS = {
  region: "Break Room",
  puckTitle: "Puck Toss",
  puckLaunchButton: "Puck Toss",
  puckLaunchLabel: "Open Puck Toss (Home)",
  puckIntro:
    "A friendly toss game with the house puck. Stand at the Break Room, start a round, then hold to charge and release to toss.",
  puckStart: "Start round",
  puckStartLabel: "Start a Puck Toss round",
  puckBoardHeading: "Round board",
  puckBoardNone: "No rounds on the board yet.",
  puckBoardRow: "{rank}. {name}: {score} ({bulls} bulls)",
  puckYourBest: "Your best round: {score}",
  puckKeyHint: "Home: open Puck Toss. Hold Home to charge, release to toss. Left and Right arrows: aim during a round.",
  hudRegion: "Puck Toss round",
  hudToss: "Toss {n} of {total}",
  hudLane: "Lane {m} m",
  hudScore: "Score {n}",
  hudBulls: "Bulls {n}",
  chargeLabel: "Toss power",
  chargeMeterLabel: "Toss power {pct} percent",
  chargeHint: "Hold to charge, release to toss",
  chargeButton: "Hold to charge",
  chargeButtonOn: "Toss now",
  chargeButtonLabel: "Charge the toss (hold), or press once to start the meter and again to toss",
  aimLabel: "Aim",
  aimLeft: "Aim left",
  aimRight: "Aim right",
  aimCenter: "Centered",
  aimReadout: "{n} {side}",
  aimSideLeft: "left",
  aimSideRight: "right",
  flightLabel: "Puck in flight",
  flightTime: "Lands in {s} s",
  cancel: "End round",
  cancelLabel: "End your Puck Toss round",
  landingBull: "Bullseye! {points} points ({cm} cm from centre).",
  landingRing: "Ring {ring}: {points} points ({cm} cm from centre).",
  landingMiss: "Off the target. No points.",
  resultRegion: "Puck Toss result",
  resultTitle: "Round complete",
  resultScore: "Score {n}",
  resultBulls: "{n} bulls",
  resultRank: "Board rank {n}",
  resultPersonalBest: "New personal best!",
  resultRoomRecord: "New Contract record!",
  resultAgain: "Another round",
  resultDismiss: "Dismiss",
  medals: { gold: "Gold", silver: "Silver", bronze: "Bronze", none: "Finished" } as Readonly<
    Record<PuckTossMedal, string>
  >,
  cancelled: {
    requested: "Puck Toss round ended.",
    timeout: "Puck Toss round ended: it timed out.",
    left_break_room: "Puck Toss round ended: you left the Break Room.",
    disconnected: "Puck Toss round ended: connection lost.",
    ending: "Puck Toss round ended: the Contract wrapped up.",
  } as Readonly<Record<PuckTossCancelReason, string>>,
  started: "Puck Toss round started. {n} tosses.",
  close: "Close",
  closeHint: "Esc to close",

  noticeTitle: "Notice Board",
  noticeLaunchButton: "Notice Board",
  noticeLaunchLabel: "Open the Notice Board (End)",
  noticeIntro: "Pin a note for the crew. Pick a ready-made line, or write your own if your role allows.",
  noticePhraseHeading: "Quick notes",
  noticePhraseLabel: "Pin note: {text}",
  noticeFreeHeading: "Write a note",
  noticeFreeLabel: "Your note",
  noticeFreePlaceholder: "Up to {max} characters",
  noticeFreePost: "Pin note",
  noticeFreeLocked: "Writing your own notes needs the Staff role or higher.",
  noticeListHeading: "Pinned notes",
  noticeNone: "Nothing pinned yet.",
  noticeBy: "from {name}",
  noticeByUnknown: "from the crew",
  noticeRemove: "Remove",
  noticeRemoveLabel: "Remove the note: {text}",
  noticePosted: "Note pinned.",
  noticeRemoved: "Note removed.",
  noticeModerated: "A note was taken down.",
  noticeEvicted: "An old note made room for a new one.",
  noticeCount: "{n} of {max}",
  phrases: {
    "notice.welcome_crew": "Welcome to the crew!",
    "notice.great_shift": "Great shift, everyone.",
    "notice.break_time": "Break time. Mugs up.",
    "notice.rail_jam": "Rail jam near the Assay Counter. Please clear.",
    "notice.mug_missing": "Has anyone seen the blue mug?",
    "notice.polish_target": "Polish target for this shift is on the board.",
    "notice.night_shift": "Night shift starting. Lamps on.",
    "notice.thanks_robots": "Thank you, robots.",
    "notice.puck_toss_challenge": "Puck Toss challenge: beat the board.",
    "notice.beacon_run_challenge": "Beacon Run challenge: beat the board.",
    "notice.mind_the_dust": "Mind the dust.",
    "notice.back_soon": "Back soon.",
  } as Readonly<Record<NoticePhraseId, string>>,
  rejectLine: "Not possible: {why}.",
  rejectUnknown: "that is not possible right now",
} as const;

export const NOTICE_TEXT_MAX = 80;

export function formatBreak(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match));
}

export function breakRejectLine(code: string): string {
  const why = (STRINGS.breakRoomRejects as Readonly<Record<string, string>>)[code] ?? BREAK_ROOM_STRINGS.rejectUnknown;
  return formatBreak(BREAK_ROOM_STRINGS.rejectLine, { why });
}

/** `meta.refused` codes a Break Room intent can come back with. */
export const BREAK_ROOM_REFUSED_CODES: ReadonlySet<string> = new Set(Object.keys(STRINGS.breakRoomRejects));
