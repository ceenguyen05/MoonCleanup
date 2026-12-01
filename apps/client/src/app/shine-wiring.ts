// W9 wiring (Shine meter, Spot Check, Next Requisition tracker): feeds the UI's typed stores from the Solo host's worker
// read-outs (sim-host/session-readout.ts, 10 Hz flat arrays) and owns two keys. Keys (every letter is bound; bindings.ts
// untouched): Digit7 = Spot Check ping (no cooldown; Digit1-6 are the holster slots, Equal / PageUp / PageDown / Slash / Backspace belong to the Assembly Gun), Digit0 = cycle the tracked Next Requisition (off -> cheapest buyable
// -> next dearer ... -> off). With nothing chosen the cheapest buyable Desk item is tracked automatically until the
// player cycles it off. Keys never fire while typing, with a menu / modal open, or before the shift is ready.
//
// Solo-first: `pump` returns at once between 10 Hz samples except the Spot Check arrow (one whole-degree DOM rotate,
// change-only, only while a plot is tracked). Remote hosts answer the same API from the Schema (online-session-readouts.ts).
// Requisition pings come from `requisition.progress` events (hud-writer.ts, filtered to the own slot), not from
// `feedRequisitionFunding`, so a crossing never pings twice.

import type { RoomHost, ShiftStateView, UiStore, Unsubscribe } from "@moon-cleanup/shared";
import {
  clearSpotCheck,
  notifySpotCheckFound,
  notifySpotCheckNone,
  setShineContributors,
  setSpotCheckArrow,
  setSpotCheckRange,
  updateSpotCheckDistance,
  type ShineContributor,
} from "../ui/shine";
import {
  REQ_FUNDED_PCT,
  REQ_LAST_PING_PCT,
  REQ_PRICE,
  SHINE_CREDITED0,
  SHINE_LEN,
  SHINE_PCT_PER_PLOT,
  SPOT_DIST,
  SPOT_RANGE,
  SPOT_SEQ,
  SPOT_STATUS,
  SPOT_STATUS_DONE,
  SPOT_STATUS_NONE,
  SPOT_STATUS_TRACKING,
  SPOT_X,
  SPOT_Y,
  SPOT_Z,
  SPOT_PLOT,
} from "../sim-host/session-offsets";

export const SPOT_CHECK_KEY = "Digit7";
export const TRACK_REQUISITION_KEY = "Digit0";
/** Spot Check range with the Finisher Certification (meta.json `cert.finisher`, `spotCheckRangeM`). */
export const FINISHER_SPOT_RANGE_M = 600;

const SAMPLE_MS = 100;

interface Dir {
  x: number;
  y: number;
  z: number;
}

/** What the feed reads from the Solo host's cache (`HostReadouts`). */
export interface SessionReadoutsView {
  readonly shine?: readonly number[] | undefined;
  readonly reqItem: string | null;
  readonly req?: readonly number[] | undefined;
  readonly spot?: readonly number[] | undefined;
  /** Online only (`OnlineReadouts`): display name of a roster slot, "" when unknown (Solo reads `host.shiftState`). */
  slotName?(slot: number): string;
}

/** The Solo host's session API (`LocalRoomHostImpl`). */
export interface SessionHost {
  readonly readouts: SessionReadoutsView;
  readonly shiftState?: ShiftStateView | null;
  setTrackedRequisition(itemId: string | null): void;
  requestSpotCheck(): number;
  clearSpotCheck(): void;
  setSpotCheckRange(rangeM: number): void;
  /** Online only (`RemoteRoomHost`): the tracked item's current Desk price, pushed every pump (Solo quotes in the worker). */
  setRequisitionPrice?(priceLm: number): void;
}

export function sessionHostOf(host: RoomHost | null): SessionHost | null {
  // Local (worker read-outs) and remote (Schema-built read-outs, app/online-session-readouts.ts) hosts both qualify.
  return host !== null && "requestSpotCheck" in host && "readouts" in host ? (host as unknown as SessionHost) : null;
}

export interface ShineFeedOptions {
  readonly win: Pick<Window, "addEventListener" | "removeEventListener">;
  readonly store: Pick<UiStore, "getState" | "dispatch">;
  readonly host: () => RoomHost | null;
  /** Avatar position (any scale from the moon centre) into `out`; false before the first pose. */
  readonly samplePos: (out: Dir) => boolean;
  /** Bearing of unit direction `d` from unit position `p` in the sim heading frame (`simHeadingBearingDeg`). */
  readonly bearing: (p: Readonly<Dir>, d: Readonly<Dir>) => number | null;
  /** Live look yaw in radians (0 = north, + toward east). */
  readonly yawRad: () => number;
  /** Own slot (0 in Solo). */
  readonly ownSlot: () => number;
  /**
   * Whether the local member owns the Finisher Certification (Spot Check range 600 m); boot feeds it from the host's
   * social read-out (`SocialMetaMessage.finisherCertified`). Default false.
   */
  readonly finisherCertified?: () => boolean;
}

function isEditable(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return t.isContentEditable === true || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

export class ShineFeed {
  private lastMs = Number.NEGATIVE_INFINITY;
  private lastHost: SessionHost | null = null;
  private sentRange = -1;
  // Spot Check state.
  private announcedSeq = 0;
  private tracking = false;
  private plotId = -1;
  private readonly plotDir: Dir = { x: 0, y: 1, z: 0 };
  private readonly pos: Dir = { x: 0, y: 1, z: 0 };
  private writtenRange = -1;
  // Requisition tracking.
  private trackedWanted: string | null = null;
  private manualOff = false;
  private writtenReq = "";
  private readonly off: Unsubscribe;

  constructor(private readonly o: ShineFeedOptions) {
    const onKey = (e: KeyboardEvent): void => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.defaultPrevented) return;
      if (e.code !== SPOT_CHECK_KEY && e.code !== TRACK_REQUISITION_KEY) return;
      if (isEditable(e.target)) return;
      const { menus, shift } = this.o.store.getState();
      if (menus.open !== null || menus.modal !== null || !shift.ready) return;
      const host = sessionHostOf(this.o.host());
      if (host === null) return;
      if (e.code === SPOT_CHECK_KEY) host.requestSpotCheck();
      else this.cycleTracked(host);
      e.preventDefault();
    };
    o.win.addEventListener("keydown", onKey);
    this.off = () => o.win.removeEventListener("keydown", onKey);
  }

  dispose(): void {
    this.off();
  }

  /** Buyable Desk items, cheapest first. */
  private candidates(): { itemId: string; priceLm: number }[] {
    const out: { itemId: string; priceLm: number }[] = [];
    for (const it of this.o.store.getState().desk.items) {
      if (it.standardIssue || it.requires.length > 0 || it.levelOwned >= it.levelMax || !(it.priceLm > 0)) continue;
      out.push({ itemId: it.itemId, priceLm: it.priceLm });
    }
    out.sort((a, b) => a.priceLm - b.priceLm || (a.itemId < b.itemId ? -1 : 1));
    return out;
  }

  /** Desk "Track" button: track `itemId` (null stops and turns auto-tracking off until cycled on again). */
  trackItem(itemId: string | null): void {
    const host = sessionHostOf(this.o.host());
    if (host === null) return;
    this.manualOff = itemId === null;
    this.setTracked(host, itemId);
  }

  private cycleTracked(host: SessionHost): void {
    const list = this.candidates();
    const cur = this.trackedWanted;
    const at = cur === null ? -1 : list.findIndex((c) => c.itemId === cur);
    const next = at + 1 < list.length ? list[at + 1]!.itemId : null;
    this.manualOff = next === null;
    this.setTracked(host, next);
  }

  private setTracked(host: SessionHost, itemId: string | null): void {
    if (itemId === this.trackedWanted) return;
    this.trackedWanted = itemId;
    host.setTrackedRequisition(itemId);
  }

  /** Once per frame (before the store flush). */
  pump(nowMs: number): void {
    if (this.tracking) this.pumpArrow();
    if (nowMs - this.lastMs < SAMPLE_MS) return;
    this.lastMs = nowMs;
    const host = sessionHostOf(this.o.host());
    if (host !== this.lastHost) {
      this.lastHost = host;
      this.sentRange = -1;
      this.trackedWanted = null;
      this.announcedSeq = 0;
      if (this.tracking) this.stopTracking();
      this.writtenRange = -1;
      if (host === null) {
        setShineContributors([]);
        return;
      }
    }
    if (host === null) return;
    const range = this.o.finisherCertified?.() === true ? FINISHER_SPOT_RANGE_M : 0;
    if (range !== this.sentRange) {
      this.sentRange = range;
      host.setSpotCheckRange(range);
    }
    const r = host.readouts;
    this.pumpShine(host, r);
    this.pumpRequisition(host, r);
    this.pumpSpot(r);
  }

  private pumpShine(host: SessionHost, r: SessionReadoutsView): void {
    const sh = r.shine;
    if (sh === undefined || sh.length < SHINE_LEN) return;
    const perPlot = sh[SHINE_PCT_PER_PLOT]!;
    const me = this.o.ownSlot();
    const players = host.shiftState?.players ?? [];
    const rows: ShineContributor[] = [];
    for (let slot = 0; slot < 6; slot++) {
      const credited = sh[SHINE_CREDITED0 + slot]!;
      if (credited <= 0 && slot !== me) continue;
      const name = players.find((p) => p.slot === slot)?.displayName ?? r.slotName?.(slot) ?? "";
      rows.push({ id: `slot-${slot}`, name, pct: credited * perPlot, local: slot === me });
    }
    // Solo: a lone row hides the "shared" chrome in the HUD; the flock's share stays out of the crew list.
    setShineContributors(rows);
  }

  private pumpRequisition(host: SessionHost, r: SessionReadoutsView): void {
    // Auto-track the cheapest buyable Desk item until the player cycles tracking off.
    const cur = this.trackedWanted;
    if (!this.manualOff) {
      const list = this.candidates();
      const stillBuyable = cur !== null && list.some((c) => c.itemId === cur);
      if (!stillBuyable && list.length > 0) this.setTracked(host, list[0]!.itemId);
      else if (!stillBuyable && cur !== null) this.setTracked(host, null);
    }
    if (host.setRequisitionPrice !== undefined) {
      const wanted = this.trackedWanted;
      let price = -1;
      if (wanted !== null)
        for (const it of this.o.store.getState().desk.items) if (it.itemId === wanted) price = it.priceLm;
      host.setRequisitionPrice(price);
    }
    const item = r.reqItem;
    const req = r.req;
    let key: string;
    if (item === null || req === undefined || req.length === 0) key = "";
    else key = `${item}|${req[REQ_PRICE]}|${req[REQ_FUNDED_PCT]}|${req[REQ_LAST_PING_PCT]}`;
    if (key === this.writtenReq) return;
    this.writtenReq = key;
    if (item === null || req === undefined || req.length === 0) {
      this.o.store.dispatch({
        type: "nextReq.set",
        patch: { itemId: null, priceLm: 0, fundedPct: 0, lastPingStep: 0 },
      });
      return;
    }
    const ping = req[REQ_LAST_PING_PCT]!;
    this.o.store.dispatch({
      type: "nextReq.set",
      patch: {
        itemId: item,
        priceLm: Math.max(0, req[REQ_PRICE]!),
        fundedPct: req[REQ_FUNDED_PCT]!,
        lastPingStep: ping === 25 || ping === 50 || ping === 75 ? ping : 0,
      },
    });
  }

  private pumpSpot(r: SessionReadoutsView): void {
    const sp = r.spot;
    if (sp === undefined || sp.length === 0) {
      if (this.tracking) this.stopTracking();
      return;
    }
    const range = sp[SPOT_RANGE]!;
    if (range !== this.writtenRange) {
      this.writtenRange = range;
      setSpotCheckRange(range);
    }
    const seq = sp[SPOT_SEQ]!;
    const status = sp[SPOT_STATUS]!;
    if (seq !== this.announcedSeq) {
      this.announcedSeq = seq;
      if (status === SPOT_STATUS_TRACKING) {
        this.plotId = sp[SPOT_PLOT]!;
        this.plotDir.x = sp[SPOT_X]!;
        this.plotDir.y = sp[SPOT_Y]!;
        this.plotDir.z = sp[SPOT_Z]!;
        this.tracking = true;
        notifySpotCheckFound({
          plotLabel: `#${this.plotId}`,
          distanceM: sp[SPOT_DIST]!,
          bearingDeg: this.bearingToPlot() ?? 0,
        });
      } else {
        this.tracking = false;
        this.plotId = -1;
        notifySpotCheckNone();
      }
      return;
    }
    if (!this.tracking) return;
    if (status === SPOT_STATUS_DONE || status === SPOT_STATUS_NONE) {
      this.stopTracking();
      return;
    }
    this.plotDir.x = sp[SPOT_X]!;
    this.plotDir.y = sp[SPOT_Y]!;
    this.plotDir.z = sp[SPOT_Z]!;
    updateSpotCheckDistance(sp[SPOT_DIST]!);
  }

  private stopTracking(): void {
    this.tracking = false;
    this.plotId = -1;
    clearSpotCheck();
    const host = sessionHostOf(this.o.host());
    host?.clearSpotCheck();
    this.announcedSeq = 0;
  }

  /** Absolute bearing of the tracked plot from the avatar, degrees; null while the pose is unknown. */
  private bearingToPlot(): number | null {
    const p = this.pos;
    if (!this.o.samplePos(p)) return null;
    const len = Math.hypot(p.x, p.y, p.z);
    if (!(len > 0)) return null;
    p.x /= len;
    p.y /= len;
    p.z /= len;
    return this.o.bearing(p, this.plotDir);
  }

  private pumpArrow(): void {
    const b = this.bearingToPlot();
    if (b === null) return;
    setSpotCheckArrow(b - (this.o.yawRad() * 180) / Math.PI);
  }
}
