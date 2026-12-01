// Intent ports of the W10 social UI and the W11 meta UI (app side). Builds `SocialIntentPort` / `MetaIntentPort` from two
// senders the composition root supplies:
//   - `send`: RoomHost.sendIntent (sim-local social intents, ending / Beacon Run intents, `locker_buy` / `locker_equip`);
//   - `sendSession` / `sendKick`: the session / control channel for `quick_chat`, `ping_marker`, `set_permissions`,
//     `appoint_role`, `vote_kick`, `ban`, `report_player` and `kick` (`createSocialSessionSend` in
//     `social-session-send.ts`; when absent, or in Solo, those calls are dropped without logging).
// `resolvePing` turns the player's aim into a plot and plot-local position for `ping_marker`; absent = pings are dropped.

import {
  PlayerIdSchema,
  PlotIdSchema,
  RequestIdSchema,
  type LockerBuyIntent,
  type LockerEquipIntent,
  type MetaEndingIntent,
  type ModerationReasonCode,
  type PlotId,
  type SessionIntent,
  type SocialIntent,
} from "@moon-cleanup/shared";
import type { MetaIntentPort } from "../ui/meta/meta-intents";
import type { SocialIntentPort } from "../ui/social/social-intents";

export type SocialMetaSend = (intent: SocialIntent | MetaEndingIntent | LockerBuyIntent | LockerEquipIntent) => void;

export interface SocialMetaPortsOptions {
  readonly send: SocialMetaSend;
  readonly sendSession?: (intent: SessionIntent) => void;
  /** Holder / Supervisor `kick` control message (not a `SessionIntent` kind); see `social-session-send.ts`. */
  readonly sendKick?: (playerId: string, reasonCode: ModerationReasonCode) => void;
  readonly newRequestId: () => string;
  readonly resolvePing?: () => { readonly plotId: PlotId; readonly local: readonly [x: number, y: number] } | null;
}

export function createSocialMetaPorts(o: SocialMetaPortsOptions): { social: SocialIntentPort; meta: MetaIntentPort } {
  const rid = () => RequestIdSchema.parse(o.newRequestId());
  const session = (intent: SessionIntent): void => o.sendSession?.(intent);
  const social: SocialIntentPort = {
    setPermissions: (p) =>
      session({
        kind: "set_permissions",
        tempCanBuild: p.tempCanBuild,
        tempCanSpendShared: p.tempCanSpendShared,
        tempCanDriveShared: p.tempCanDriveShared,
      }),
    appointRole: (playerId, role) => session({ kind: "appoint_role", playerId: PlayerIdSchema.parse(playerId), role }),
    incidentRevert: (authorSlot) => o.send({ kind: "incident_revert", requestId: rid(), authorSlot }),
    cleanupOrder: (plotId, action) =>
      o.send({ kind: "cleanup_order", requestId: rid(), plotId: PlotIdSchema.parse(Number(plotId)), action }),
    serviceCall: (plotId) =>
      o.send({ kind: "service_call", requestId: rid(), plotId: PlotIdSchema.parse(Number(plotId)) }),
    voteKick: (targetPlayerId, vote) =>
      session({ kind: "vote_kick", targetPlayerId: PlayerIdSchema.parse(targetPlayerId), vote }),
    kickPlayer: (playerId, reasonCode) => o.sendKick?.(PlayerIdSchema.parse(playerId), reasonCode),
    banPlayer: (playerId, reasonCode) => session({ kind: "ban", playerId: PlayerIdSchema.parse(playerId), reasonCode }),
    reportPlayer: (playerId, reasonCode) =>
      session({ kind: "report_player", playerId: PlayerIdSchema.parse(playerId), reasonCode }),
    quickChat: (phraseId) => session({ kind: "quick_chat", phraseId }),
    ping: () => {
      const target = o.resolvePing?.() ?? null;
      if (target !== null) session({ kind: "ping_marker", plotId: target.plotId, local: target.local });
    },
  };
  const meta: MetaIntentPort = {
    endingSkip: () => o.send({ kind: "ending_skip", requestId: rid() }),
    endingContinue: () => o.send({ kind: "ending_continue", requestId: rid() }),
    beaconRunStart: (fromBeacon, toBeacon) =>
      o.send({ kind: "beacon_run_start", requestId: rid(), fromBeacon, toBeacon }),
    beaconRunCancel: () => o.send({ kind: "beacon_run_cancel", requestId: rid() }),
    lockerBuy: (itemId) => o.send({ kind: "locker_buy", requestId: rid(), itemId }),
    lockerEquip: (itemId) => o.send({ kind: "locker_equip", requestId: rid(), itemId }),
    renewalStart: () => o.send({ kind: "renewal_start", requestId: rid() }),
    renewalCancel: () => o.send({ kind: "renewal_cancel", requestId: rid() }),
  };
  return { social, meta };
}
