// Feeds the W10 social store and the W11 meta store (Showcase, Locker, ending resync) from the Solo host's worker read-outs
// (`sim-host/roster-readout.ts`, 10 Hz, change-only: the host cache notifies once per content change). Remote hosts have no
// such cache; the feed then leaves the stores empty. Keys, refusals and events stay in `social-meta-wiring.ts`.

import type { RoomHost, RoomHostService, Unsubscribe } from "@moon-cleanup/shared";
import { plotLabel } from "../ui/hud/plot-label";
import type { SocialMetaHandle } from "../ui/social-meta-handle";
import { EMPTY_SOCIAL_READOUT, type SocialReadout } from "../ui/social/social-model";
import { EMPTY_LOCKER_PROFILE } from "../ui/meta/meta-model";
import type { SocialMetaMessage } from "../sim-host/roster-readout";

/** The slice of `HostReadouts` this feed uses. */
interface SocialReadoutsView {
  readonly social?: SocialMetaMessage | null | undefined;
  subscribeSocialMeta(listener: () => void): () => void;
}

function socialViewOf(host: RoomHost | null): SocialReadoutsView | null {
  if (host === null || !("readouts" in host)) return null;
  const r = (host as unknown as { readouts: Partial<SocialReadoutsView> }).readouts;
  return typeof r.subscribeSocialMeta === "function" ? (r as SocialReadoutsView) : null;
}

/** Latest social / meta read-out of the Solo host's cache (null on a remote host or before the first sample). */
export function socialMetaOf(host: RoomHost | null): SocialMetaMessage | null {
  return socialViewOf(host)?.social ?? null;
}

export interface SocialMetaFeedsOptions {
  readonly roomHost: RoomHostService;
  readonly handle: SocialMetaHandle;
  /** Tenure level of a slot; default: the level the sim read-out derives from the member's Tenure XP (meta.json table). */
  readonly tenureLevel?: (slot: number) => number;
}

export function installSocialMetaFeeds(o: SocialMetaFeedsOptions): Unsubscribe {
  const { handle } = o;
  let current: SocialMetaMessage | null = null;
  const tenure =
    o.tenureLevel ??
    ((slot: number): number => {
      if (current === null) return 0;
      if (slot === current.slot) return current.tenureLevel;
      return current.members.find((member) => member.slot === slot)?.tenureLevel ?? 0;
    });
  let view: SocialReadoutsView | null = null;
  let off: Unsubscribe | null = null;
  let lastEndingPhase: string = "none";
  let lastSkippable = false;

  const apply = (m: SocialMetaMessage): void => {
    current = m;
    const me = m.members.find((member) => member.slot === m.slot);
    const level = tenure(m.slot);
    const readout: SocialReadout = {
      localSlot: m.slot,
      localPlayerId: me?.playerId ?? null,
      localRole: m.solo ? "holder" : (me?.role ?? "temp"),
      multiplayer: m.members.length > 1,
      members: m.members.map((member) => ({
        playerId: member.playerId ?? `slot-${member.slot}`,
        slot: member.slot,
        name: member.name,
        role: member.role,
        tenureLevel: member.tenureLevel ?? tenure(member.slot),
        connected: member.connected ?? true,
        afk: member.afk ?? false,
      })),
      permissions: m.permissions,
      incidents: m.incidents,
      flagged: m.orders.map((order) => ({
        plotId: String(order.plotId),
        label: plotLabel(order.plotId),
        flaggedBySlot: order.flaggedBySlot,
        serviceProgress01: order.serviceProgress01,
      })),
      here: m.hereId < 0 ? null : { plotId: String(m.hereId), label: plotLabel(m.hereId), flagged: m.hereFlagged },
      serviceCallsLeft: m.serviceCallsLeft,
      albatrossActive: m.albatross,
      loaner: me?.loaner == null ? null : { kit: me.loaner, capLm: null },
    };
    handle.social.setSocialReadout(readout);
    if (m.renewalRemainingS !== undefined) handle.meta.syncRenewal(m.renewalRemainingS);
    // Online (Schema-built) messages carry the roster, the Showcase flags and the ending phase (`schemaEnding`); Locker and
    // the per-leg Beacon Run bests stay with their event feeds (the Schema carries neither).
    if (m.online === true && m.schemaEnding !== true) return;
    const showcase = handle.meta.getState().showcase;
    handle.meta.setShowcase({
      open: m.showcaseOpen,
      bests: m.online === true ? showcase.bests : m.bests,
      points: m.beaconPoints,
      beaconsSet: showcase.beaconsSet,
    });
    if (m.online !== true) {
      handle.meta.setLockerProfile({
        owned: m.locker.owned,
        equipped: m.locker.equipped,
        tenureLevel: level,
        commendations: m.locker.commendations,
      });
    }
    // Resync of the ending for a late join / reconnect; live phases come from the ending events.
    // Online: the Schema has no per-member "has seen the ending" flag, so the skippable bit stays what the events set.
    const skippable = m.online === true ? handle.meta.getState().ending.skippable : m.endingSkippable;
    if (m.endingPhase !== lastEndingPhase || (m.online !== true && skippable !== lastSkippable)) {
      lastEndingPhase = m.endingPhase;
      lastSkippable = skippable;
      handle.meta.syncEnding(m.endingPhase, m.endingElapsedS, skippable);
    }
  };

  const pull = (): void => {
    const m = view?.social;
    if (m != null) apply(m);
  };
  const bind = (next: RoomHost | null): void => {
    const nv = socialViewOf(next);
    if (nv === view) return;
    off?.();
    off = null;
    view = nv;
    lastEndingPhase = "none";
    lastSkippable = false;
    if (nv === null) {
      handle.social.setSocialReadout(EMPTY_SOCIAL_READOUT);
      handle.meta.setLockerProfile(EMPTY_LOCKER_PROFILE);
      return;
    }
    off = nv.subscribeSocialMeta(pull);
    pull();
  };
  bind(o.roomHost.current);
  const offChange = o.roomHost.onChange((h) => bind(h));
  return () => {
    offChange();
    off?.();
  };
}
