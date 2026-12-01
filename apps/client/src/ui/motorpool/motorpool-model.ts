// Pure view-model of the Motor Pool panel: the five vehicles with their state (not stocked / available / owned / out),
// next-copy price, upgrade lines with levels, and the refusal reasons the UI knows from the read-out. No React, no DOM.
// The input rows are structurally the sim's `MotorPoolKindRow` (sim-host `MotorPoolRowMessage`).

import { lm } from "../menus/menu-model";
import { formatString, STRINGS } from "../strings";

const S = STRINGS.motorPool;

export interface MotorPoolLineInput {
  readonly lineId: string;
  /** Purchase id: `vehicle_upgrade.<line>.<vehicle>`. */
  readonly itemId: string;
  readonly level: number;
  readonly maxLevel: number;
  /** Next level price in Lumens, or a negative reject code (-1 unknown, -2 own the vehicle first, -3 max level, -4 cap). */
  readonly priceLm: number;
}

export interface MotorPoolRowInput {
  /** `vehicle.<id>`; also the purchase id of the vehicle. */
  readonly kindId: string;
  readonly tier: number;
  readonly offered: boolean;
  readonly copies: number;
  /** Next copy price in Lumens, or a negative reject code (-1 unknown, -2 no Motor Pool, -4 cap). */
  readonly priceLm: number;
  /** >= 0 while the player's vehicle of this kind is out. */
  readonly outIndex: number;
  readonly lines: readonly MotorPoolLineInput[];
}

export interface MotorPoolReadout {
  readonly rows: readonly MotorPoolRowInput[];
}

export const EMPTY_MOTOR_POOL_READOUT: MotorPoolReadout = { rows: [] };

export type MotorPoolRefusal = keyof typeof S.reasons;
export type VehicleState = keyof typeof S.states;

/** Reason text of a refusal code. */
export function reasonText(code: MotorPoolRefusal): string {
  return S.reasons[code];
}

export function refusalNotice(code: MotorPoolRefusal): string {
  return formatString(S.refused, { reason: reasonText(code) });
}

/** Maps a negative sim quote to a refusal. */
function quoteRefusal(price: number): MotorPoolRefusal {
  if (price === -2) return "no_pool";
  if (price === -3) return "max_level";
  if (price === -4) return "cap_reached";
  return "not_stocked";
}

export function vehicleName(kindId: string): string {
  const names: Readonly<Record<string, string>> = S.vehicles;
  return names[kindId] ?? kindId;
}

function lineName(lineId: string): string {
  const names: Readonly<Record<string, string>> = S.lines;
  return names[lineId] ?? lineId;
}

export interface LineView {
  readonly input: MotorPoolLineInput;
  readonly name: string;
  readonly levelText: string;
  readonly maxed: boolean;
  /** Next level price text, `null` at top level. */
  readonly priceText: string | null;
  readonly refusal: MotorPoolRefusal | null;
  readonly label: string;
}

export interface VehicleView {
  readonly input: MotorPoolRowInput;
  readonly name: string;
  readonly blurb: string;
  readonly tierText: string;
  readonly state: VehicleState;
  readonly stateText: string;
  readonly copiesText: string | null;
  readonly priceText: string | null;
  /** Why "Requisition" is refused; `null` = allowed. */
  readonly buyRefusal: MotorPoolRefusal | null;
  readonly buyText: string;
  readonly buyLabel: string;
  readonly out: boolean;
  /** Call out / send home are offered (the vehicle is owned). */
  readonly canCall: boolean;
  readonly lines: readonly LineView[];
}

export function deriveLine(row: MotorPoolRowInput, line: MotorPoolLineInput, availableLm: number): LineView {
  const name = lineName(line.lineId);
  const vName = vehicleName(row.kindId);
  const maxed = line.level >= line.maxLevel || line.priceLm === -3;
  let refusal: MotorPoolRefusal | null = null;
  if (maxed) refusal = "max_level";
  else if (line.priceLm < 0) refusal = quoteRefusal(line.priceLm);
  else if (availableLm < line.priceLm) refusal = "insufficient_funds";
  const price = !maxed && line.priceLm >= 0 ? lm(line.priceLm) : null;
  return {
    input: line,
    name,
    levelText: maxed ? S.levelMax : formatString(S.level, { level: line.level, max: line.maxLevel }),
    maxed,
    priceText: price === null ? null : formatString(S.price, { price }),
    refusal,
    label:
      refusal === null
        ? formatString(S.upgradeLabel, { line: name, name: vName, next: line.level + 1, price: price ?? "" })
        : formatString(S.upgradeBlocked, { line: name, name: vName, reason: reasonText(refusal) }),
  };
}

export function deriveVehicle(row: MotorPoolRowInput, availableLm: number): VehicleView {
  const name = vehicleName(row.kindId);
  const out = row.outIndex >= 0;
  const owned = row.copies > 0;
  const state: VehicleState = !row.offered ? "locked" : out ? "out" : owned ? "owned" : "for_sale";
  const blurbs: Readonly<Record<string, string>> = S.blurbs;
  let buyRefusal: MotorPoolRefusal | null = null;
  if (!row.offered) buyRefusal = "not_stocked";
  else if (row.priceLm < 0) buyRefusal = quoteRefusal(row.priceLm);
  else if (availableLm < row.priceLm) buyRefusal = "insufficient_funds";
  const price = row.offered && row.priceLm >= 0 ? lm(row.priceLm) : null;
  return {
    input: row,
    name,
    blurb: blurbs[row.kindId] ?? "",
    tierText: formatString(S.tier, { tier: row.tier }),
    state,
    stateText: S.states[state],
    copiesText: owned ? formatString(S.copies, { count: row.copies }) : null,
    priceText: price === null ? null : formatString(S.price, { price }),
    buyRefusal,
    buyText: owned ? S.buyAnother : S.buy,
    buyLabel:
      buyRefusal === null
        ? formatString(S.buyLabel, { name, price: price ?? "" })
        : formatString(S.buyBlocked, { name, reason: reasonText(buyRefusal) }),
    out,
    canCall: row.offered && owned,
    lines: row.lines.map((line) => deriveLine(row, line, availableLm)),
  };
}

export function deriveVehicles(readout: MotorPoolReadout, availableLm: number): readonly VehicleView[] {
  return readout.rows.map((row) => deriveVehicle(row, availableLm));
}
