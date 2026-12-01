// Suit gear that has per-wearer state: Ballast Soles (Earth-feel toggle) and the Lowlight Visor (night vision mode of
// the lamp cycle). The gear levels themselves are shift-shared and live in the room (`suitGear`); this holds the
// per-slot switches and the pure rules around them (M2-W2-T02).
//
// Determinism: every switch changes only from an input button edge (`ballast`, `lampCycle`), so a predicting client and
// the server agree from the same inputs. Nothing here is saved or hashed: a restored room starts every wearer with the
// switches off (the Ballast blend and the visor are comfort/feel state, not economy). The blend timer itself lives in
// AvatarState.ballastBlend (integer ticks) and is stepped by movement/avatar.ts.
//
// Lamp cycle (game-feel section 6, key N): off -> Crown Lamp (when owned) -> Lowlight Visor (when owned) -> off. With
// neither owned the key still toggles the lamp flag, exactly as in the MVP build.

import type { SimConfig } from "../config/sim-config";
import { SuitPowerReadout } from "./suit-power";

/** Lamp cycle modes. */
export const LAMP_MODE_OFF = 0;
export const LAMP_MODE_LAMP = 1;
export const LAMP_MODE_VISOR = 2;

export const GEAR_BALLAST_SOLES_ID = "gear.ballast_soles";
export const GEAR_LOWLIGHT_VISOR_ID = "gear.lowlight_visor";
export const GEAR_CROWN_LAMP_ID = "gear.crown_lamp";
export const GEAR_HOP_PACK_ID = "gear.hop_pack";
export const GEAR_HOLSTER_RIG_ID = "gear.holster_rig";

/** Suit read-out of one avatar (HUD suit row). Mutable, reused by the caller. */
export class SuitReadout {
  ballastOwned = false;
  ballastOn = false;
  /** Ballast blend 0 .. 1 (0 = lunar, 1 = Earth-feel). */
  ballastBlend01 = 0;
  visorOwned = false;
  visorOn = false;
  /** Lamp cycle mode now (LAMP_MODE_*). */
  lampMode = LAMP_MODE_OFF;
  /** Suit power (M4-07): enabled, power01, pct, warnLevel, brownout, charging. */
  readonly power = new SuitPowerReadout();
}

export class SuitController {
  /** Per slot: Ballast Soles switched on (1) or off (0). */
  readonly ballastOn: Uint8Array;
  /** Per slot: Lowlight Visor switched on (1) or off (0). Exclusive with the lamp being on. */
  readonly visorOn: Uint8Array;

  /**
   * Per slot: Earth-feel Comfort (accessibility, game-feel section 2.6): the Ballast toggle works without the gear and
   * the wearer starts in Earth-feel. Set by the host from the player's settings (`setComfort`); feel only, no income.
   */
  readonly comfort: Uint8Array;

  constructor(
    private readonly cfg: SimConfig,
    slots: number,
  ) {
    this.comfort = new Uint8Array(slots);
    this.ballastOn = new Uint8Array(slots);
    this.visorOn = new Uint8Array(slots);
  }

  /** Sets Earth-feel Comfort for a slot; turning it on also starts the wearer in Earth-feel. */
  setComfort(slot: number, on: boolean): void {
    this.comfort[slot] = on ? 1 : 0;
    if (on && this.cfg.ballast !== null) this.ballastOn[slot] = 1;
  }

  /** Switches every wearer off (spawn of a fresh room, restore). */
  reset(): void {
    if (this.cfg.ballast !== null) this.ballastOn.set(this.comfort);
    else this.ballastOn.fill(0);
    this.visorOn.fill(0);
  }

  /** A slot's switches off (the slot was released or re-bound to a new player). */
  resetSlot(slot: number): void {
    this.ballastOn[slot] = this.cfg.ballast !== null ? this.comfort[slot]! : 0;
    this.visorOn[slot] = 0;
  }

  /**
   * Ballast button edge. `owned` = the shift bought the soles, `comfort` = the Earth-feel Comfort accessibility setting
   * (the toggle works without the gear). Returns true when the switch changed.
   */
  toggleBallast(slot: number, owned: boolean, comfort: boolean): boolean {
    if (this.cfg.ballast === null || !(owned || comfort)) return false;
    this.ballastOn[slot] = this.ballastOn[slot] === 1 ? 0 : 1;
    return true;
  }

  /** The soles were lost (never in play) or are not owned any more: keeps the switch honest after a restore. */
  clampBallast(slot: number, owned: boolean, comfort: boolean): void {
    if (!(owned || comfort) || this.cfg.ballast === null) this.ballastOn[slot] = 0;
  }

  /**
   * Lamp button edge: returns the mode after the press (LAMP_MODE_*) and records the visor switch. The caller stores
   * `mode === LAMP_MODE_LAMP` in its lamp flag.
   */
  cycleLamp(slot: number, lampOn: boolean, lampOwned: boolean, visorOwned: boolean): number {
    let mode: number;
    if (this.visorOn[slot] === 1) mode = LAMP_MODE_VISOR;
    else mode = lampOn ? LAMP_MODE_LAMP : LAMP_MODE_OFF;
    if (mode === LAMP_MODE_OFF) {
      // Legacy: with no lamp owned the key still toggles the lamp flag (the lamp then does nothing).
      mode = lampOwned || !visorOwned ? LAMP_MODE_LAMP : LAMP_MODE_VISOR;
    } else if (mode === LAMP_MODE_LAMP) {
      mode = visorOwned ? LAMP_MODE_VISOR : LAMP_MODE_OFF;
    } else {
      mode = LAMP_MODE_OFF;
    }
    this.visorOn[slot] = mode === LAMP_MODE_VISOR ? 1 : 0;
    return mode;
  }

  /** A visor that is no longer owned switches off (restore). */
  clampVisor(slot: number, owned: boolean): void {
    if (!owned) this.visorOn[slot] = 0;
  }

  /**
   * Crown Lamp level the stroke night penalty is computed with: the Lowlight Visor removes the whole penalty
   * (`fullReliefLampLevel` lamp levels' worth), else the lamp level while the lamp is on, else 0.
   */
  nightReliefLevel(slot: number, lampOn: boolean, lampLevel: number): number {
    if (this.visorOn[slot] === 1) return this.cfg.fullReliefLampLevel;
    return lampOn ? lampLevel : 0;
  }

  /** Night penalty fraction a driver's own gear removes from the vehicle's strokes (visor: all of it). */
  driverRelief(slot: number, lampOn: boolean, lampLevel: number): number {
    if (this.visorOn[slot] === 1) return this.cfg.nightPenaltyFrac;
    return lampOn ? lampLevel * this.cfg.lampPenaltyReliefFrac : 0;
  }
}
