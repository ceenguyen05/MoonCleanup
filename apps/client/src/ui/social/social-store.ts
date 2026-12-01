// Social UI state: a UI-local typed external store (the shared `UiState` has no social slice yet), read with
// `useSyncExternalStore` selectors and written only through its setters. Holds the roster readout the app feeds, the
// panel flags, the quick chat feed, the vote-to-remove state, the local chat / ping limiter and the latest notice (with a
// sequence number so a toast shows once per call). The readout is compared field by field, so a 15 Hz feed publishes (and
// renders) only on a visible change.

import type { ContractRole, QuickChatPhraseId } from "@moon-cleanup/shared";
import { createContext, useContext, useSyncExternalStore } from "react";
import { SOCIAL_RULES } from "@moon-cleanup/game-data";
import {
  EMPTY_SOCIAL_READOUT,
  chatGateText,
  createSocialLimiter,
  memberBySlot,
  phraseText,
  pingGateText,
  refusalText,
  socialReadoutsEqual,
  type ChatGate,
  type ChatLine,
  type PingGate,
  type SocialLimiter,
  type SocialReadout,
  type SocialRefusal,
  type VoteView,
} from "./social-model";
import { STRINGS } from "../strings";

export type SocialNoticeTone = "ok" | "info" | "warn";

export interface SocialNotice {
  readonly seq: number;
  readonly tone: SocialNoticeTone;
  readonly text: string;
  readonly reward: boolean;
}

export interface SocialState {
  readonly readout: SocialReadout;
  /** The Shift Roster panel. */
  readonly open: boolean;
  /** The quick chat panel. */
  readonly chatOpen: boolean;
  readonly notice: SocialNotice | null;
  /** Most recent first-in-last order, at most `MAX_CHAT_LINES`. */
  readonly chat: readonly ChatLine[];
  readonly vote: VoteView | null;
}

export const MAX_CHAT_LINES = 4;

export interface SocialStore {
  readonly getState: () => SocialState;
  readonly subscribe: (listener: () => void) => () => void;
  /** Replaces the readout (<= ~15 Hz or on change; a no-op while nothing visible changed). */
  readonly setSocialReadout: (readout: SocialReadout) => void;
  readonly setRosterOpen: (open: boolean) => void;
  readonly toggleRoster: () => void;
  readonly setChatOpen: (open: boolean) => void;
  readonly toggleChat: () => void;
  /** A social intent came back refused (`SocialIntentResult.code` / `permission.denied`), or the UI refused locally. */
  readonly notifyRefusal: (code: SocialRefusal) => void;
  readonly notify: (tone: SocialNoticeTone, text: string, reward?: boolean) => void;
  /** `chat.quick`: a phrase from any crew member (the local one too). */
  readonly addChat: (slot: number, phraseId: QuickChatPhraseId, atMs: number) => void;
  /** `vote.kick_state`. */
  readonly setVote: (vote: VoteView | null) => void;
  /** Local quick chat limit check (records the phrase when allowed). */
  readonly tryChat: (phraseId: QuickChatPhraseId, nowMs: number) => ChatGate;
  /** Local ping limit check for the local role (records the ping when allowed). */
  readonly tryPing: (nowMs: number) => PingGate;
  readonly pingWaitS: (nowMs: number) => number;
  /** Leaving the shift: empty readout, panels closed, limiter reset. */
  readonly clear: () => void;
}

export function createSocialStore(limiter: SocialLimiter = createSocialLimiter()): SocialStore {
  let state: SocialState = {
    readout: EMPTY_SOCIAL_READOUT,
    open: false,
    chatOpen: false,
    notice: null,
    chat: [],
    vote: null,
  };
  let seq = 0;
  let chatSeq = 0;
  const listeners = new Set<() => void>();
  const publish = (next: SocialState): void => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  const notify = (tone: SocialNoticeTone, text: string, reward = false): void => {
    seq += 1;
    publish({ ...state, notice: { seq, tone, text, reward } });
  };
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setSocialReadout: (readout) => {
      if (socialReadoutsEqual(state.readout, readout)) return;
      publish({ ...state, readout });
    },
    setRosterOpen: (open) => {
      if (state.open === open) return;
      publish({ ...state, open, chatOpen: open ? false : state.chatOpen });
    },
    toggleRoster: () => publish({ ...state, open: !state.open, chatOpen: state.open ? state.chatOpen : false }),
    setChatOpen: (open) => {
      if (state.chatOpen === open) return;
      publish({ ...state, chatOpen: open, open: open ? false : state.open });
    },
    toggleChat: () => publish({ ...state, chatOpen: !state.chatOpen, open: state.chatOpen ? state.open : false }),
    notifyRefusal: (code) => notify("warn", refusalText(code)),
    notify,
    addChat: (slot, phraseId, atMs) => {
      chatSeq += 1;
      const name = memberBySlot(state.readout.members, slot)?.name ?? STRINGS.social.chatSomeone;
      const line: ChatLine = { seq: chatSeq, slot, name, text: phraseText(phraseId), atMs };
      publish({ ...state, chat: [...state.chat, line].slice(-MAX_CHAT_LINES) });
    },
    setVote: (vote) => publish({ ...state, vote }),
    tryChat: (phraseId, nowMs) => {
      const gate = limiter.chat(phraseId, nowMs);
      if (gate !== "ok") notify("info", chatGateText(gate));
      return gate;
    },
    tryPing: (nowMs) => {
      const role: ContractRole = state.readout.localRole;
      const gate = limiter.ping(role, nowMs);
      if (gate !== "ok") notify("info", pingGateText(gate, role));
      return gate;
    },
    pingWaitS: (nowMs) => limiter.pingWaitS(nowMs),
    clear: () => {
      limiter.reset();
      state = { readout: EMPTY_SOCIAL_READOUT, open: false, chatOpen: false, notice: null, chat: [], vote: null };
      for (const listener of [...listeners]) listener();
    },
  };
}

/** How long a chat line stays in the feed (the sim's bubble lifetime). */
export const CHAT_LINE_MS = SOCIAL_RULES.quickChat.bubbleS * 1000;

export function voteLeftS(vote: VoteView, nowMs: number): number {
  return Math.max(0, Math.ceil((vote.endsAtMs - nowMs) / 1000));
}

export const SocialContext = createContext<SocialStore>(createSocialStore());

export function useSocial<T>(selector: (state: SocialState) => T): T {
  const store = useContext(SocialContext);
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}

export function useSocialStore(): SocialStore {
  return useContext(SocialContext);
}
