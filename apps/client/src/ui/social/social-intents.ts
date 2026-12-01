// Intents the social UI raises. The UI never changes sim state: a click calls one of these and the app routes it
// (`app/social-meta-ports.ts`): the sim-local ones (`incident_revert`, `cleanup_order`, `service_call`) through
// RoomHost.sendIntent, the session ones (`quick_chat`, `ping_marker`, `set_permissions`, `appoint_role`, `vote_kick`)
// through the session sender. The defaults do nothing.

import { createContext, useContext } from "react";
import type { AppointableRole, ModerationReasonCode, Permissions, QuickChatPhraseId } from "@moon-cleanup/shared";

export interface SocialIntentPort {
  /** Holder: set the Temp permissions (`set_permissions`). */
  readonly setPermissions: (permissions: Permissions) => void;
  /** Holder: appoint a crew member (`appoint_role`). */
  readonly appointRole: (playerId: string, role: AppointableRole) => void;
  /** Holder / Supervisor: Incident Report to Revert every build of one author (`incident_revert`). */
  readonly incidentRevert: (authorSlot: number) => void;
  /** Holder / Supervisor: flag or clear a plot for the nearest Albatross (`cleanup_order`). */
  readonly cleanupOrder: (plotId: string, action: "flag" | "unflag") => void;
  /** Brightside Service Call on a flagged plot (`service_call`). */
  readonly serviceCall: (plotId: string) => void;
  /** Staff: vote to remove a crew member (`vote_kick`). */
  readonly voteKick: (targetPlayerId: string, vote: boolean) => void;
  /** Holder / Supervisor: remove a crew member from the shift (control message `kick`). */
  readonly kickPlayer: (playerId: string, reasonCode: ModerationReasonCode) => void;
  /** Holder (Supervisor: 24 h): remove and block a crew member (`ban`). */
  readonly banPlayer: (playerId: string, reasonCode: ModerationReasonCode) => void;
  /** Any role: report a crew member (`report_player`, at most one per minute). */
  readonly reportPlayer: (playerId: string, reasonCode: ModerationReasonCode) => void;
  /** Quick chat phrase (`quick_chat`); the UI already checked the local limits. */
  readonly quickChat: (phraseId: QuickChatPhraseId) => void;
  /** Ping the spot the player aims at (`ping_marker`; the app resolves the plot and local position). */
  readonly ping: () => void;
}

const noop = (): void => undefined;

export const NO_SOCIAL_INTENTS: SocialIntentPort = {
  setPermissions: noop,
  appointRole: noop,
  incidentRevert: noop,
  cleanupOrder: noop,
  serviceCall: noop,
  voteKick: noop,
  kickPlayer: noop,
  banPlayer: noop,
  reportPlayer: noop,
  quickChat: noop,
  ping: noop,
};

export const UiSocialIntentsContext = createContext<SocialIntentPort>(NO_SOCIAL_INTENTS);

export function useSocialIntents(): SocialIntentPort {
  return useContext(UiSocialIntentsContext);
}
