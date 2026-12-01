// Intents the Break Room UI raises. The UI never changes sim state: each call goes through RoomHost.sendIntent
// (`app/break-room-wiring.ts`). Solo: the worker routes BREAK_ROOM_INTENT_KINDS to the sim. Online: the meta intent family.
// `createBreakRoomPortHandle` is the late-bound delegate: calls before `bind` do nothing.

import type { NoticePhraseId } from "@moon-cleanup/shared";
import { createContext, useContext } from "react";

export interface BreakRoomIntentPort {
  readonly puckStart: () => void;
  /** charge 0..1000, aim -1000..1000 (integers). */
  readonly puckThrow: (charge: number, aim: number) => void;
  readonly puckCancel: () => void;
  readonly noticePostPhrase: (phraseId: NoticePhraseId) => void;
  readonly noticePostText: (text: string) => void;
  readonly noticeRemove: (messageId: number) => void;
}

const noop = (): void => undefined;

export const NO_BREAK_ROOM_INTENTS: BreakRoomIntentPort = {
  puckStart: noop,
  puckThrow: noop,
  puckCancel: noop,
  noticePostPhrase: noop,
  noticePostText: noop,
  noticeRemove: noop,
};

export interface BreakRoomPortHandle {
  readonly port: BreakRoomIntentPort;
  bind(impl: BreakRoomIntentPort | null): void;
}

export function createBreakRoomPortHandle(): BreakRoomPortHandle {
  let impl: BreakRoomIntentPort | null = null;
  return {
    port: {
      puckStart: () => impl?.puckStart(),
      puckThrow: (c, a) => impl?.puckThrow(c, a),
      puckCancel: () => impl?.puckCancel(),
      noticePostPhrase: (id) => impl?.noticePostPhrase(id),
      noticePostText: (t) => impl?.noticePostText(t),
      noticeRemove: (id) => impl?.noticeRemove(id),
    },
    bind: (next) => {
      impl = next;
    },
  };
}

export const breakRoomPortHandle: BreakRoomPortHandle = createBreakRoomPortHandle();

export const BreakRoomIntentsContext = createContext<BreakRoomIntentPort>(breakRoomPortHandle.port);

export function useBreakRoomIntents(): BreakRoomIntentPort {
  return useContext(BreakRoomIntentsContext);
}
