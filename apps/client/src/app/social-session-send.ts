// Client session-channel send path of the social UI: gives `createSocialMetaPorts` its `sendSession`, `sendKick` and
// `resolvePing`. Session intents (`quick_chat`, `ping_marker`, `set_permissions`, `appoint_role`, `vote_kick`,
// `report_player`) go out as control messages named after their kind with the intent's other fields as payload
// (OnlineRoom.sendControl, which holds them across a resync); `ban` and `kick` use the ACTIVE `kick` message (`ban: true`)
// through RoomSession.sendKick. Solo has no room: `room()` returns null and every call drops silently.
// Several of these control messages are still RESERVED in the catalog (the server answers `error INVALID`/ignores them).

import { PlotIdSchema, type ModerationReasonCode, type PlotId, type SessionIntent } from "@moon-cleanup/shared";

/** The slice of `OnlineRoom` this module uses. */
export interface SessionRoomLink {
  sendControl(type: string, payload: unknown): boolean;
  readonly session: {
    sendKick(playerId: string, reasonCode: ModerationReasonCode, ban?: boolean): boolean;
  };
}

export interface SocialSessionSendOptions {
  /** The open online room, or null (Solo, not joined yet). Read at call time. */
  readonly room: () => SessionRoomLink | null;
}

export interface SocialSessionSend {
  readonly sendSession: (intent: SessionIntent) => void;
  readonly sendKick: (playerId: string, reasonCode: ModerationReasonCode) => void;
}

const MODERATION_REASONS: readonly string[] = ["griefing", "harassment", "cheating", "other"];
const asReason = (code: string): ModerationReasonCode =>
  (MODERATION_REASONS.includes(code) ? code : "other") as ModerationReasonCode;

export function createSocialSessionSend(o: SocialSessionSendOptions): SocialSessionSend {
  return {
    sendSession(intent) {
      const room = o.room();
      if (room === null) return;
      if (intent.kind === "ban") {
        room.session.sendKick(intent.playerId, asReason(intent.reasonCode), true);
        return;
      }
      const { kind, ...payload } = intent;
      room.sendControl(kind, payload);
    },
    sendKick(playerId, reasonCode) {
      o.room()?.session.sendKick(playerId, reasonCode);
    },
  };
}

/** The part of the plot grid the ping resolver needs (`IcoPlotGrid` satisfies it). */
export interface PingGrid {
  plotAt(dir: never): number;
  toPlotLocal(id: never, dir: never, out: never): { readonly u: number; readonly v: number };
}

export interface PingResolverOptions {
  /** Moon-centred aim point (`gameplay.rig.aim`), or null when there is no gameplay rig. */
  readonly aim: () => Float64Array | null;
  readonly grid: () => PingGrid | null;
}

/** `resolvePing` for `createSocialMetaPorts`: the aimed plot and plot-local centimetres, or null (no aim, no grid). */
export function createPingResolver(
  o: PingResolverOptions,
): () => { readonly plotId: PlotId; readonly local: readonly [x: number, y: number] } | null {
  const dir = { x: 0, y: 0, z: 0 };
  const local = { u: 0, v: 0 };
  return () => {
    const aim = o.aim();
    const grid = o.grid();
    if (aim === null || grid === null) return null;
    const x = aim[0] ?? 0;
    const y = aim[1] ?? 0;
    const z = aim[2] ?? 0;
    const l = Math.hypot(x, y, z);
    if (!(l > 1)) return null;
    dir.x = x / l;
    dir.y = y / l;
    dir.z = z / l;
    const plot = grid.plotAt(dir as never);
    const loc = grid.toPlotLocal(plot as never, dir as never, local as never);
    const clamp = (mm: number): number => Math.max(-2047, Math.min(2047, Math.round(mm / 10)));
    const parsed = PlotIdSchema.safeParse(plot);
    return parsed.success ? { plotId: parsed.data, local: [clamp(loc.u), clamp(loc.v)] } : null;
  };
}
