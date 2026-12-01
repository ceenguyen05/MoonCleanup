// Co-op and social, sim side (M2-W10; contracts sim/social, sim/intents-v2 ROLE_CAPABILITY_TABLE, events/gameplay-v2).
// Role gate, Loaner Kit bookkeeping, Incident Report to Revert, cleanup orders and Brightside Service Calls.
// Observational for stateHash (hash-neutral). Small save keys ride META (`sp` Temp permission bits, `sc` calls today,
// `sd0`/`sd1` UTC day); the full SocialState (reports, orders) is captured for the host's SaveProgress keys.
// Solo: a one-member roster whose member has every right (the gate treats a Solo member as the Holder).
import type {
  CleanupOrderState,
  ContractRole,
  IncidentReport,
  LoanerKit,
  Permissions,
  PlayerId,
  PlotId,
  RoleCapability,
  ShiftType,
  SimEventMap,
  SimEventName,
  SocialIntent,
  SocialIntentResult,
  SocialRejectReason,
  SocialState,
  SocialStateInput,
  Tick,
} from "@moon-cleanup/shared";
import {
  MAX_PLAYERS_PER_ROOM,
  ROLE_CAPABILITY_TABLE,
  SOCIAL_INTENT_CAPABILITY,
  SOCIAL_INTENT_KINDS,
  SocialStateSchema,
} from "@moon-cleanup/shared";

/** Actor value a host passes for its own (trusted) social intents: `member_set` on join / leave, `permissions_set`. */
export const SOCIAL_HOST_ACTOR = -1;
export const SOCIAL_KINDS: readonly string[] = SOCIAL_INTENT_KINDS;

export const SOCIAL_PERMS_KEY = "sp";
export const SOCIAL_CALLS_KEY = "sc";
export const SOCIAL_DAY_KEY_PREFIX = "sd";

/** True when `role` holds `cap` (Temp `"perm"` grants read `perms`). Solo shifts grant everything. */
export function roleAllows(
  role: ContractRole,
  cap: RoleCapability,
  perms: Permissions,
  shiftType?: ShiftType,
): boolean {
  if (shiftType === "solo") return true;
  const g = ROLE_CAPABILITY_TABLE[role][cap];
  if (g !== "perm") return g;
  return cap === "build"
    ? perms.tempCanBuild
    : cap === "spend_shared"
      ? perms.tempCanSpendShared
      : cap === "drive_shared"
        ? perms.tempCanDriveShared
        : false;
}

/** What the social layer needs from the room. */
export interface SocialHost {
  readonly shiftType: ShiftType;
  readonly tickHz: number;
  emit<K extends SimEventName>(name: K, payload: SimEventMap[K]): void;
  isPresent(slot: number): boolean;
  roleOf(slot: number): ContractRole;
  setRole(slot: number, role: ContractRole): void;
  displayName(slot: number): string;
  playerId(slot: number): PlayerId | null;
  permissions(): Permissions;
  setPermissions(p: Permissions): void;
  readonly plotCount: number;
  /** Plot is Polished / Empty (nothing to clear). */
  plotDone(plot: number): boolean;
  albatrossCount(): number;
  /** Removes every structure authored by `authorSlot`; refunds `refundFrac` of the paid price to the wallet. */
  revertAuthor(
    actor: number,
    authorSlot: number,
    refundFrac: number,
  ): { readonly count: number; readonly refundLm: number };
  /** Clears a plot unpaid (no Lumens, no Stamp); grams removed. */
  serviceClear(plot: number, tick: number): number;
  /** Lends the Loaner Kit to a Temp (tools into the owned mask); the kit, or null when nothing can be lent. */
  grantLoaner(slot: number): LoanerKit;
  /** Takes the Loaner Kit back. */
  returnLoaner(slot: number): void;
}

/** One roster row (plain data). */
export interface SocialRosterMember {
  readonly slot: number;
  readonly playerId: PlayerId | null;
  readonly displayName: string;
  readonly role: ContractRole;
  readonly loaner: LoanerKit | null;
}

/** Roster readout for the client (plain data, low rate; read on change of `revision`). */
export interface SocialRosterReadout {
  readonly revision: number;
  readonly shiftType: ShiftType;
  /** Solo: one member, every right. */
  readonly solo: boolean;
  readonly members: readonly SocialRosterMember[];
  readonly permissions: Permissions;
  readonly cleanupOrders: readonly CleanupOrderState[];
  readonly incidentReports: readonly IncidentReport[];
  readonly serviceCallsToday: number;
  readonly serviceCallsLeft: number;
  readonly maxFlaggedPlots: number;
}

export interface SocialRules {
  readonly refundFrac: number;
  readonly maxKept: number;
  readonly maxFlaggedPlots: number;
  readonly serviceCallS: number;
  readonly serviceCallsPerDay: number;
}

export class RoomSocial {
  revision = 1;
  serviceCallsToday = 0;
  serviceCallsDayUtc = 0;
  nextReportId = 1;
  readonly incidentReports: IncidentReport[] = [];
  readonly cleanupOrders: { plotId: number; flaggedBySlot: number; flaggedAtTick: number; serviceStartTick: number }[] =
    [];
  /** Loaner Kit per slot (Temps only). */
  readonly loaners: (LoanerKit | null)[] = new Array<LoanerKit | null>(MAX_PLAYERS_PER_ROOM).fill(null);

  constructor(readonly rules: SocialRules) {}

  /** Host clock: the UTC day number (days since epoch); a new day resets the Service Call count. */
  setUtcDay(day: number): void {
    const d = Math.max(0, Math.floor(day)) >>> 0;
    if (d === this.serviceCallsDayUtc) return;
    this.serviceCallsDayUtc = d;
    this.serviceCallsToday = 0;
    this.revision++;
  }

  /** A member joined with `role` (addActor): Temps get their kit. */
  joined(slot: number, role: ContractRole, host: SocialHost, tick: number): void {
    if (role === "temp") this.lend(slot, host, tick);
    this.revision++;
  }

  /** A member left (removeActor): the kit returns. */
  left(slot: number, host: SocialHost, tick: number): void {
    this.takeBack(slot, "left", host, tick);
    this.revision++;
  }

  private lend(slot: number, host: SocialHost, tick: number): void {
    const kit = host.grantLoaner(slot);
    this.loaners[slot] = kit;
    host.emit("loaner.granted", { tick: tick as Tick, actorSlot: slot, kit });
  }

  private takeBack(slot: number, reason: "left" | "promoted" | "shift_ended", host: SocialHost, tick: number): void {
    if (this.loaners[slot] === null) return;
    host.returnLoaner(slot);
    this.loaners[slot] = null;
    host.emit("loaner.returned", { tick: tick as Tick, actorSlot: slot, reason });
  }

  /** Emits `permission.denied` and returns the reject. */
  deny(actor: number, intentKind: string, code: SocialRejectReason, host: SocialHost, tick: number): void {
    host.emit("permission.denied", { tick: tick as Tick, actorSlot: actor, intentKind, code });
  }

  apply(actor: number, intent: SocialIntent, tick: number, host: SocialHost): SocialIntentResult {
    const requestId = intent.requestId;
    const isHost = actor === SOCIAL_HOST_ACTOR;
    const no = (code: SocialRejectReason): SocialIntentResult => {
      if (
        !isHost &&
        (code === "role_blocked" || code === "disabled" || code === "cannot_target_holder" || code === "not_owner")
      ) {
        this.deny(actor, intent.kind, code, host, tick);
      }
      return { requestId, ok: false, code };
    };
    const ok = (affected: number): SocialIntentResult => {
      this.revision++;
      return { requestId, ok: true, affected };
    };
    if (!isHost) {
      if (!(actor >= 0 && actor < MAX_PLAYERS_PER_ROOM) || !host.isPresent(actor)) return no("unknown_actor");
      const cap = SOCIAL_INTENT_CAPABILITY[intent.kind];
      if (cap === null) {
        // Host-only in Solo; in shared shifts a player needs appoint / set_permissions rights.
        if (host.shiftType === "solo") return no("disabled");
        const need: RoleCapability = intent.kind === "member_set" ? "appoint" : "set_permissions";
        if (!roleAllows(host.roleOf(actor), need, host.permissions())) return no("role_blocked");
      } else if (!roleAllows(host.roleOf(actor), cap, host.permissions(), host.shiftType)) return no("role_blocked");
    }
    switch (intent.kind) {
      case "member_set": {
        const slot = intent.slot | 0;
        if (!(slot >= 0 && slot < MAX_PLAYERS_PER_ROOM)) return no("no_target");
        if (intent.role === null) {
          this.takeBack(slot, "left", host, tick);
          return ok(1);
        }
        if (!host.isPresent(slot)) return no("unknown_actor");
        const prev = host.roleOf(slot);
        if (!isHost && (prev === "holder" || intent.role === "holder")) return no("cannot_target_holder");
        if (prev === intent.role) return ok(0);
        host.setRole(slot, intent.role);
        if (prev === "temp") this.takeBack(slot, "promoted", host, tick);
        if (intent.role === "temp") this.lend(slot, host, tick);
        return ok(1);
      }
      case "permissions_set": {
        const p = intent.permissions;
        host.setPermissions({
          tempCanBuild: p.tempCanBuild === true,
          tempCanSpendShared: p.tempCanSpendShared === true,
          tempCanDriveShared: p.tempCanDriveShared === true,
        });
        host.emit("permissions.applied", { tick: tick as Tick, permissions: host.permissions() });
        return ok(1);
      }
      case "incident_revert": {
        const author = intent.authorSlot | 0;
        if (!(author >= 0 && author < MAX_PLAYERS_PER_ROOM)) return no("no_target");
        if (host.isPresent(author) && host.roleOf(author) === "holder") return no("cannot_target_holder");
        const r = host.revertAuthor(isHost ? -1 : actor, author, this.rules.refundFrac);
        if (r.count === 0) return no("no_target");
        const reportId = this.nextReportId;
        this.nextReportId = (this.nextReportId + 1) >>> 0 || 1;
        this.incidentReports.push({
          reportId,
          authorSlot: author,
          authorName: host.displayName(author).slice(0, 20),
          byPlayerId: isHost ? null : host.playerId(actor),
          tick: tick >>> 0,
          structuresReverted: Math.min(0xffff, r.count),
        });
        const keep = Math.max(1, Math.min(64, this.rules.maxKept));
        while (this.incidentReports.length > keep) this.incidentReports.shift();
        host.emit("incident.reverted", {
          tick: tick as Tick,
          actorSlot: isHost ? null : actor,
          authorSlot: author,
          reportId,
          structuresReverted: r.count,
          refundLm: r.refundLm as never,
        });
        return ok(r.count);
      }
      case "cleanup_order": {
        const plot = intent.plotId as number;
        if (!(Number.isInteger(plot) && plot >= 0 && plot < host.plotCount)) return no("no_target");
        const k = this.orderIndex(plot);
        if (intent.action === "unflag") {
          if (k < 0) return no("invalid_target");
          this.cleanupOrders.splice(k, 1);
          host.emit("cleanup.flagged", {
            tick: tick as Tick,
            actorSlot: isHost ? null : actor,
            plotId: plot as PlotId,
            flagged: false,
          });
          return ok(1);
        }
        if (k >= 0 || host.plotDone(plot)) return no("invalid_target");
        if (this.cleanupOrders.length >= Math.min(32, this.rules.maxFlaggedPlots)) return no("limit_reached");
        this.cleanupOrders.push({
          plotId: plot,
          flaggedBySlot: isHost ? 0 : actor,
          flaggedAtTick: tick >>> 0,
          serviceStartTick: -1,
        });
        host.emit("cleanup.flagged", {
          tick: tick as Tick,
          actorSlot: isHost ? null : actor,
          plotId: plot as PlotId,
          flagged: true,
        });
        return ok(1);
      }
      case "service_call": {
        const plot = intent.plotId as number;
        const k = Number.isInteger(plot) ? this.orderIndex(plot) : -1;
        if (k < 0) return no("invalid_target");
        if (host.albatrossCount() > 0) return no("disabled");
        const o = this.cleanupOrders[k]!;
        if (o.serviceStartTick >= 0) return no("rate_limited");
        if (this.serviceCallsToday >= this.rules.serviceCallsPerDay) return no("limit_reached");
        this.serviceCallsToday++;
        o.serviceStartTick = tick;
        host.emit("service_call.started", {
          tick: tick as Tick,
          actorSlot: isHost ? null : actor,
          plotId: plot as PlotId,
          durationS: this.rules.serviceCallS,
          callsLeftToday: Math.max(0, this.rules.serviceCallsPerDay - this.serviceCallsToday),
        });
        return ok(1);
      }
      default:
        return {
          requestId: (intent as { requestId: SocialIntent["requestId"] }).requestId,
          ok: false,
          code: "invalid_target",
        };
    }
  }

  private orderIndex(plot: number): number {
    for (let k = 0; k < this.cleanupOrders.length; k++) if (this.cleanupOrders[k]!.plotId === plot) return k;
    return -1;
  }

  /** Service Calls in progress; finished ones clear their plot (unpaid) and close the order. Done plots unflag. */
  step(tick: number, host: SocialHost): void {
    const n = this.cleanupOrders.length;
    if (n === 0) return;
    const dur = Math.round(this.rules.serviceCallS * host.tickHz);
    for (let k = n - 1; k >= 0; k--) {
      const o = this.cleanupOrders[k]!;
      if (o.serviceStartTick >= 0 && tick - o.serviceStartTick >= dur) {
        const grams = host.serviceClear(o.plotId, tick);
        this.cleanupOrders.splice(k, 1);
        this.revision++;
        host.emit("service_call.completed", { tick: tick as Tick, plotId: o.plotId as PlotId, grams: grams as never });
        host.emit("cleanup.flagged", {
          tick: tick as Tick,
          actorSlot: null,
          plotId: o.plotId as PlotId,
          flagged: false,
        });
      } else if (o.serviceStartTick < 0 && (tick & 31) === 0 && host.plotDone(o.plotId)) {
        this.cleanupOrders.splice(k, 1);
        this.revision++;
        host.emit("cleanup.flagged", {
          tick: tick as Tick,
          actorSlot: null,
          plotId: o.plotId as PlotId,
          flagged: false,
        });
      }
    }
  }

  orderStates(tick: number, tickHz: number): CleanupOrderState[] {
    const dur = Math.max(1, Math.round(this.rules.serviceCallS * tickHz));
    return this.cleanupOrders.map((o) => ({
      plotId: o.plotId as PlotId,
      flaggedBySlot: o.flaggedBySlot,
      flaggedAtTick: o.flaggedAtTick,
      serviceProgress01: o.serviceStartTick >= 0 ? Math.min(1, Math.max(0, (tick - o.serviceStartTick) / dur)) : 0,
    }));
  }

  roster(tick: number, host: SocialHost): SocialRosterReadout {
    const members: SocialRosterMember[] = [];
    const solo = host.shiftType === "solo";
    for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
      if (!host.isPresent(s)) continue;
      members.push({
        slot: s,
        playerId: host.playerId(s),
        displayName: host.displayName(s),
        role: solo ? "holder" : host.roleOf(s),
        loaner: solo ? null : (this.loaners[s] ?? null),
      });
      if (solo) break;
    }
    return {
      revision: this.revision,
      shiftType: host.shiftType,
      solo,
      members,
      permissions: { ...host.permissions() },
      cleanupOrders: this.orderStates(tick, host.tickHz),
      incidentReports: this.incidentReports.slice(),
      serviceCallsToday: this.serviceCallsToday,
      serviceCallsLeft: Math.max(0, this.rules.serviceCallsPerDay - this.serviceCallsToday),
      maxFlaggedPlots: this.rules.maxFlaggedPlots,
    };
  }

  // ---- Persistence ------------------------------------------------------------------------------------------------

  registerKeys(max: Map<string, number>): void {
    max.set(SOCIAL_PERMS_KEY, 15);
    max.set(SOCIAL_CALLS_KEY, 0xff);
    max.set(`${SOCIAL_DAY_KEY_PREFIX}0`, 0xff);
    max.set(`${SOCIAL_DAY_KEY_PREFIX}1`, 0xff);
  }

  captureKeys(perms: Permissions): Record<string, number> {
    const out: Record<string, number> = {};
    // Bit 3 marks "saved" so the all-off permission set survives a round trip.
    out[SOCIAL_PERMS_KEY] =
      8 | (perms.tempCanBuild ? 1 : 0) | (perms.tempCanSpendShared ? 2 : 0) | (perms.tempCanDriveShared ? 4 : 0);
    if (this.serviceCallsToday > 0) out[SOCIAL_CALLS_KEY] = Math.min(0xff, this.serviceCallsToday);
    const d = this.serviceCallsDayUtc & 0xffff;
    if ((d & 0xff) !== 0) out[`${SOCIAL_DAY_KEY_PREFIX}0`] = d & 0xff;
    if (d >> 8 !== 0) out[`${SOCIAL_DAY_KEY_PREFIX}1`] = d >> 8;
    return out;
  }

  /** Restores from validated META keys; returns the saved permissions, or null when the save has none. */
  restoreKeys(gear: Record<string, number>): Permissions | null {
    const p = gear[SOCIAL_PERMS_KEY];
    delete gear[SOCIAL_PERMS_KEY];
    this.serviceCallsToday = gear[SOCIAL_CALLS_KEY] ?? 0;
    delete gear[SOCIAL_CALLS_KEY];
    const d0 = gear[`${SOCIAL_DAY_KEY_PREFIX}0`] ?? 0;
    const d1 = gear[`${SOCIAL_DAY_KEY_PREFIX}1`] ?? 0;
    delete gear[`${SOCIAL_DAY_KEY_PREFIX}0`];
    delete gear[`${SOCIAL_DAY_KEY_PREFIX}1`];
    this.serviceCallsDayUtc = d0 | (d1 << 8);
    this.revision++;
    if (p === undefined || (p & 8) === 0) return null;
    return { tempCanBuild: (p & 1) !== 0, tempCanSpendShared: (p & 2) !== 0, tempCanDriveShared: (p & 4) !== 0 };
  }

  captureState(perms: Permissions, tick: number, tickHz: number): SocialState {
    return {
      permissions: { ...perms },
      serviceCallsToday: Math.min(0xff, this.serviceCallsToday),
      serviceCallsDayUtc: this.serviceCallsDayUtc >>> 0,
      incidentReports: this.incidentReports.slice(),
      cleanupOrders: this.orderStates(tick, tickHz),
      nextReportId: this.nextReportId >>> 0,
    };
  }

  /** Untrusted input, parsed with the contract schema; returns the permissions to apply, or null when invalid. */
  restoreState(input: SocialStateInput, plotCount: number): Permissions | null {
    const r = SocialStateSchema.safeParse(input);
    if (!r.success) return null;
    const s = r.data;
    this.serviceCallsToday = s.serviceCallsToday;
    this.serviceCallsDayUtc = s.serviceCallsDayUtc;
    this.incidentReports.length = 0;
    this.incidentReports.push(...s.incidentReports);
    this.cleanupOrders.length = 0;
    for (const o of s.cleanupOrders) {
      if (o.plotId >= plotCount) continue;
      // A Service Call in progress at save time restarts as a plain flag (the call is refunded to the day count).
      this.cleanupOrders.push({
        plotId: o.plotId,
        flaggedBySlot: o.flaggedBySlot,
        flaggedAtTick: o.flaggedAtTick,
        serviceStartTick: -1,
      });
    }
    this.nextReportId = Math.max(1, s.nextReportId);
    this.revision++;
    return s.permissions;
  }
}
