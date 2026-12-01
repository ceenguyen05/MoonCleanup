// Locker (M2-W11): profile-side cosmetics, plus (M2-CP-T05) Certifications and the Benefits Package. The sim never
// owns the profile; the host seeds each member's view (`setMemberProfile`) from ProfileMeta and reads it back
// (`memberProfile`) to persist. Rules come from meta.json `locker` (costComm, earnedOnly, defaultOwned),
// `certifications`, `benefits` and `slotsAtTenure`. Hash-neutral; nothing here touches the tick state.
import type {
  BenefitBuyIntent,
  BenefitDef,
  CertBuyIntent,
  CertEquipIntent,
  CertificationDef,
  CustomProgressionRejectReason,
  CustomProgressionResult,
  LockerBuyIntent,
  LockerEquipIntent,
  LockerItemDef,
  SimEventMap,
  SimEventName,
  Tick,
} from "@moon-cleanup/shared";
import { MAX_PLAYERS_PER_ROOM } from "@moon-cleanup/shared";

export type LockerIntent = LockerBuyIntent | LockerEquipIntent | CertBuyIntent | CertEquipIntent | BenefitBuyIntent;
/** Profile-side intents the member book answers (Locker, plus M2-CP-T05 Certifications and Benefits). */
export const LOCKER_INTENT_KINDS: readonly string[] = [
  "locker_buy",
  "locker_equip",
  "cert_buy",
  "cert_equip",
  "benefit_buy",
];

/** Certification / Benefit rules (meta.json; null = none sold). */
export interface MemberCertRules {
  readonly certifications: readonly CertificationDef[];
  readonly benefits: readonly BenefitDef[];
  /** Tenure level at which slot 1, 2, 3 opens. */
  readonly slotsAtTenure: readonly number[];
  /** Tenure level of an XP total. */
  levelOf(totalXp: number): number;
}

/** Profile fields the member book reads and writes (subset of ProfileMeta). */
export interface MemberLockerProfile {
  readonly lockerOwned: readonly string[];
  readonly lockerEquipped: string | null;
  readonly commendationsBalance: number;
  /** ProfileMeta.endingSeen: unlocks the ending skip for this member. */
  readonly endingSeen?: boolean;
  /** ProfileMeta Tenure XP total (optional; seeds `tenure.xp_awarded.totalXp`). */
  readonly tenureXp?: number;
  /** ProfileMeta.certsOwned (M2-CP-T05): owned Certifications (`cert.<role>`); cost-0 ones are always owned. */
  readonly certsOwned?: readonly string[];
  /** ProfileMeta.certs: equipped Certifications (limited by Tenure slots). */
  readonly certs?: readonly string[];
  /** ProfileMeta.benefits: owned Benefits Package ids. */
  readonly benefits?: readonly string[];
  /** ProfileMeta.commendationsEarnedTotal (lifetime; grows with every credit). */
  readonly commendationsEarnedTotal?: number;
  /** ProfileMeta.coreSamplesRewarded: Core Sample ids already paid for this account. */
  readonly coreSamplesRewarded?: readonly number[];
}

export interface LockerHost {
  emit<K extends SimEventName>(name: K, payload: SimEventMap[K]): void;
  isPresent(slot: number): boolean;
  /** A member's Certification / Benefit effects changed (room re-applies them). */
  onEffectsChanged?(slot: number): void;
}

export class LockerBook {
  private readonly byId = new Map<string, LockerItemDef>();
  private readonly defaults: string[] = [];
  private readonly owned: Set<string>[] = [];
  private readonly equipped: (string | null)[] = [];
  private readonly balance = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly tenureXp = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly earned = new Float64Array(MAX_PLAYERS_PER_ROOM);
  private readonly certsOwned: Set<string>[] = [];
  private readonly certsOn: string[][] = [];
  private readonly benefits: Set<string>[] = [];
  private readonly coreRewarded: Set<number>[] = [];
  private readonly certById = new Map<string, CertificationDef>();
  private readonly benefitById = new Map<string, BenefitDef>();
  /** Certifications every profile owns (cost 0, e.g. Brushwork). */
  private readonly freeCerts: string[] = [];

  constructor(
    items: readonly LockerItemDef[],
    private readonly certRules: MemberCertRules | null = null,
  ) {
    for (const c of certRules?.certifications ?? []) {
      this.certById.set(c.id, c);
      if (c.costComm === 0) this.freeCerts.push(c.id);
    }
    for (const b of certRules?.benefits ?? []) this.benefitById.set(b.id, b);
    for (const it of items) {
      this.byId.set(it.id, it);
      if (it.defaultOwned === true) this.defaults.push(it.id);
    }
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      this.owned.push(new Set(this.defaults));
      this.equipped.push(null);
      this.certsOwned.push(new Set(this.freeCerts));
      this.certsOn.push([]);
      this.benefits.push(new Set());
      this.coreRewarded.push(new Set());
    }
  }

  resetSlot(slot: number): void {
    this.owned[slot] = new Set(this.defaults);
    this.equipped[slot] = null;
    this.balance[slot] = 0;
    this.tenureXp[slot] = 0;
    this.earned[slot] = 0;
    this.certsOwned[slot] = new Set(this.freeCerts);
    this.certsOn[slot] = [];
    this.benefits[slot] = new Set();
    this.coreRewarded[slot] = new Set();
  }

  /** Adds Commendations to a member's balance (Reviews, Core Samples, Docket, Fulfilment); the new balance. */
  creditCommendations(slot: number, amount: number): number {
    if (!(slot >= 0 && slot < MAX_PLAYERS_PER_ROOM)) return 0;
    const n = Math.max(0, Math.floor(amount));
    this.balance[slot] = this.balance[slot]! + n;
    this.earned[slot] = this.earned[slot]! + n;
    return this.balance[slot]!;
  }

  /** Adds Tenure XP to a member's total; the new total. */
  creditTenureXp(slot: number, amount: number): number {
    if (!(slot >= 0 && slot < MAX_PLAYERS_PER_ROOM)) return 0;
    this.tenureXp[slot] = this.tenureXp[slot]! + Math.max(0, Math.floor(amount));
    return this.tenureXp[slot]!;
  }

  /** Marks a Core Sample paid for this account; false when it was already paid (no second reward). */
  rewardCoreSample(slot: number, sampleId: number): boolean {
    const set = this.coreRewarded[slot];
    if (set === undefined || set.has(sampleId)) return false;
    set.add(sampleId);
    return true;
  }

  /** Tenure XP total of a member. */
  tenureOf(slot: number): number {
    return this.tenureXp[slot] ?? 0;
  }

  /** Certification slots open at the member's Tenure level. */
  certSlots(slot: number): number {
    const r = this.certRules;
    if (r === null) return 0;
    const level = r.levelOf(this.tenureXp[slot] ?? 0);
    let n = 0;
    for (const at of r.slotsAtTenure) if (level >= at) n++;
    return n;
  }

  /** Equipped Certifications of a member (effects source). */
  equippedCerts(slot: number): readonly string[] {
    return this.certsOn[slot] ?? [];
  }

  /** True when any present-or-not member slot has `certId` equipped (room-wide role effects). */
  anyEquipped(certId: string, isPresent: (slot: number) => boolean): boolean {
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) if (isPresent(s) && this.certsOn[s]!.includes(certId)) return true;
    return false;
  }

  /** Owned Benefits of a member (effects source). */
  ownedBenefits(slot: number): ReadonlySet<string> {
    return this.benefits[slot] ?? new Set();
  }

  /** Grants a Certification for free (earned path); no event. */
  grantCert(slot: number, certId: string): void {
    if (this.certById.has(certId)) this.certsOwned[slot]?.add(certId);
  }

  setProfile(slot: number, p: MemberLockerProfile): void {
    if (!(slot >= 0 && slot < MAX_PLAYERS_PER_ROOM)) return;
    const set = new Set(this.defaults);
    for (const id of p.lockerOwned) if (this.byId.has(id)) set.add(id);
    this.owned[slot] = set;
    this.equipped[slot] = p.lockerEquipped !== null && set.has(p.lockerEquipped) ? p.lockerEquipped : null;
    this.balance[slot] = Math.max(0, Math.floor(p.commendationsBalance));
    if (p.tenureXp !== undefined) this.tenureXp[slot] = Math.max(0, Math.floor(p.tenureXp));
    this.earned[slot] = Math.max(0, Math.floor(p.commendationsEarnedTotal ?? 0));
    const owned = new Set(this.freeCerts);
    for (const id of p.certsOwned ?? []) if (this.certById.has(id)) owned.add(id);
    this.certsOwned[slot] = owned;
    const on: string[] = [];
    for (const id of p.certs ?? []) if (owned.has(id) && !on.includes(id)) on.push(id);
    this.certsOn[slot] = on.slice(0, this.certSlots(slot));
    const ben = new Set<string>();
    for (const id of p.benefits ?? []) if (this.benefitById.has(id)) ben.add(id);
    this.benefits[slot] = ben;
    this.coreRewarded[slot] = new Set(p.coreSamplesRewarded ?? []);
  }

  profile(slot: number): MemberLockerProfile {
    return {
      lockerOwned: [...(this.owned[slot] ?? [])].sort(),
      lockerEquipped: this.equipped[slot] ?? null,
      commendationsBalance: this.balance[slot] ?? 0,
      tenureXp: this.tenureXp[slot] ?? 0,
      certsOwned: [...(this.certsOwned[slot] ?? [])].sort(),
      certs: [...(this.certsOn[slot] ?? [])],
      benefits: [...(this.benefits[slot] ?? [])].sort(),
      commendationsEarnedTotal: this.earned[slot] ?? 0,
      coreSamplesRewarded: [...(this.coreRewarded[slot] ?? [])].sort((a, b) => a - b),
    };
  }

  equippedOf(slot: number): string | null {
    return this.equipped[slot] ?? null;
  }

  /** Grants an earned item (Fulfilment, achievement); no event (the caller already announced it). */
  grant(slot: number, itemId: string): void {
    if (this.byId.has(itemId)) this.owned[slot]?.add(itemId);
  }

  apply(actor: number, intent: LockerIntent, tick: number, host: LockerHost): CustomProgressionResult {
    const requestId = intent.requestId;
    const no = (code: CustomProgressionRejectReason): CustomProgressionResult => ({ requestId, ok: false, code });
    if (!(actor >= 0 && actor < MAX_PLAYERS_PER_ROOM) || !host.isPresent(actor)) return no("not_allowed");
    if (intent.kind === "cert_buy" || intent.kind === "cert_equip" || intent.kind === "benefit_buy") {
      return this.applyCert(actor, intent, tick, host);
    }
    const owned = this.owned[actor]!;
    if (intent.kind === "locker_buy") {
      const it = this.byId.get(intent.itemId);
      if (it === undefined) return no("unknown_id");
      if (owned.has(it.id)) return no("already_owned");
      if (it.earnedOnly === true) return no("not_allowed");
      if (this.balance[actor]! < it.costComm) return no("not_enough_commendations");
      this.balance[actor] = this.balance[actor]! - it.costComm;
      owned.add(it.id);
      if (it.costComm > 0) this.spent(actor, "locker", it.id, it.costComm, tick, host);
      host.emit("locker.unlocked", { tick: tick as Tick, actorSlot: actor, itemId: it.id, via: "purchase" });
      return { requestId, ok: true };
    }
    const id = intent.itemId;
    if (id !== null) {
      if (!this.byId.has(id)) return no("unknown_id");
      if (!owned.has(id)) return no("not_owned");
    }
    this.equipped[actor] = id;
    host.emit("locker.equipped", { tick: tick as Tick, actorSlot: actor, itemId: id });
    return { requestId, ok: true };
  }

  private applyCert(
    actor: number,
    intent: CertBuyIntent | CertEquipIntent | BenefitBuyIntent,
    tick: number,
    host: LockerHost,
  ): CustomProgressionResult {
    const requestId = intent.requestId;
    const no = (code: CustomProgressionRejectReason): CustomProgressionResult => ({ requestId, ok: false, code });
    if (this.certRules === null) return no("module_off");
    if (intent.kind === "benefit_buy") {
      const b = this.benefitById.get(intent.benefitId);
      if (b === undefined) return no("unknown_id");
      const set = this.benefits[actor]!;
      if (set.has(b.id)) return no("already_owned");
      if (this.balance[actor]! < b.costComm) return no("not_enough_commendations");
      this.balance[actor] = this.balance[actor]! - b.costComm;
      set.add(b.id);
      this.spent(actor, "benefit", b.id, b.costComm, tick, host);
      host.onEffectsChanged?.(actor);
      return { requestId, ok: true };
    }
    const c = this.certById.get(intent.certId);
    if (c === undefined) return no("unknown_id");
    const owned = this.certsOwned[actor]!;
    if (intent.kind === "cert_buy") {
      if (owned.has(c.id)) return no("already_owned");
      if (this.balance[actor]! < c.costComm) return no("not_enough_commendations");
      this.balance[actor] = this.balance[actor]! - c.costComm;
      owned.add(c.id);
      this.spent(actor, "cert", c.id, c.costComm, tick, host);
      return { requestId, ok: true };
    }
    if (!owned.has(c.id)) return no("not_owned");
    const on = this.certsOn[actor]!;
    const at = on.indexOf(c.id);
    if (intent.equip) {
      if (at >= 0) return { requestId, ok: true };
      if (on.length >= this.certSlots(actor)) return no("slot_full");
      on.push(c.id);
    } else {
      if (at < 0) return { requestId, ok: true };
      on.splice(at, 1);
    }
    host.emit("cert.equipped", { tick: tick as Tick, actorSlot: actor, certId: c.id, equipped: intent.equip });
    host.onEffectsChanged?.(actor);
    return { requestId, ok: true };
  }

  private spent(
    actor: number,
    kind: "cert" | "benefit" | "locker",
    itemId: string,
    amount: number,
    tick: number,
    host: LockerHost,
  ): void {
    host.emit("commendations.spent", {
      tick: tick as Tick,
      actorSlot: actor,
      kind,
      itemId,
      amount,
      balance: this.balance[actor]!,
    });
  }

  /**
   * Stat of a member from equipped Certifications and owned Benefits (`{stat, op, value}` effects in data order;
   * certifications first). `base` when nothing applies.
   */
  memberStat(slot: number, stat: string, base: number): number {
    let v = base;
    const apply = (effects: readonly { op: string; stat?: string; value?: number }[]): void => {
      for (const e of effects) {
        if (e.op === "flag" || e.stat !== stat || e.value === undefined) continue;
        v = e.op === "mul" ? v * e.value : e.op === "add" ? v + e.value : e.value;
      }
    };
    for (const id of this.certsOn[slot] ?? []) apply(this.certById.get(id)?.effects ?? []);
    for (const id of this.benefits[slot] ?? []) apply(this.benefitById.get(id)?.effects ?? []);
    return v;
  }

  /** Member has a flag effect from an equipped Certification or owned Benefit. */
  memberFlag(slot: number, featureId: string): boolean {
    const has = (effects: readonly { op: string; featureId?: string }[]): boolean =>
      effects.some((e) => e.op === "flag" && e.featureId === featureId);
    for (const id of this.certsOn[slot] ?? []) if (has(this.certById.get(id)?.effects ?? [])) return true;
    for (const id of this.benefits[slot] ?? []) if (has(this.benefitById.get(id)?.effects ?? [])) return true;
    return false;
  }
}
