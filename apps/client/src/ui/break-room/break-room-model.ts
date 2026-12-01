// Pure helpers of the Break Room UI: the held-charge curve, aim steps and ring-result wording. No DOM, no store.

import { CONTRACT_ROLE_RANK, PUCK_TOSS_AIM_MAX, PUCK_TOSS_CHARGE_MAX, type ContractRole } from "@moon-cleanup/shared";
import { BREAK_ROOM_STRINGS as S, formatBreak } from "./break-room-strings";

/** Time for the meter to travel 0 to full; it then falls back (triangle wave) while held. */
export const CHARGE_RAMP_MS = 1300;
/** Aim step per press, out of PUCK_TOSS_AIM_MAX. */
export const AIM_STEP = 100;
/** A pointer press shorter than this counts as a click (toggle mode), not a hold. */
export const HOLD_MIN_MS = 280;
export const DEFAULT_SIM_HZ = 30;

/** Charge (0..PUCK_TOSS_CHARGE_MAX, integer) after the key / button was held `heldMs`. */
export function chargeAt(heldMs: number): number {
  if (!(heldMs > 0)) return 0;
  const phase = (heldMs / CHARGE_RAMP_MS) % 2;
  const tri = phase <= 1 ? phase : 2 - phase;
  return Math.round(tri * PUCK_TOSS_CHARGE_MAX);
}

export function clampAim(aim: number): number {
  return Math.max(-PUCK_TOSS_AIM_MAX, Math.min(PUCK_TOSS_AIM_MAX, Math.round(aim)));
}

export function aimText(aim: number): string {
  if (aim === 0) return S.aimCenter;
  const steps = Math.round(Math.abs(aim) / AIM_STEP);
  return formatBreak(S.aimReadout, { n: steps, side: aim < 0 ? S.aimSideLeft : S.aimSideRight });
}

export function landingText(ring: number, points: number, missM: number): string {
  const cm = Math.round(missM * 100);
  if (ring < 0) return S.landingMiss;
  return formatBreak(ring === 0 ? S.landingBull : S.landingRing, { ring, points, cm });
}

/** Staff and up may write free text and take notes down (game-data `noticeBoard` defaults). */
export function roleAtLeastStaff(role: ContractRole): boolean {
  return CONTRACT_ROLE_RANK[role] >= CONTRACT_ROLE_RANK.staff;
}
