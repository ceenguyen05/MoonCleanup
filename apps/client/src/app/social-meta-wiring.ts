// App wiring of the W10 social UI and W11 meta UI: refusal events of the Solo host -> store notices, the local slot, and
// the keys. Keys (owner: R = Shift Roster; Tab stays the Assembly Gun browse key; every letter is bound): Enter quick chat
// panel, Minus ping. holsterNext moved to Backquote (bindings rev 3), so R is free for the roster. They never fire while typing in a field, while a menu or modal is open, or during the ending.

import type { RoomHost, RoomHostService, RoomSimEvent, UiStore, Unsubscribe } from "@moon-cleanup/shared";
import type { MetaEndingRejectReason, SocialRejectReason } from "@moon-cleanup/shared";
import { BEACON_RUN_REFUSED_CODES } from "../ui/beacon-run/beacon-run-events";
import type { SocialIntentPort } from "../ui/social/social-intents";
import type { SocialMetaHandle } from "../ui/social-meta-handle";

export const ROSTER_KEY = "KeyR";
export const CHAT_KEY = "Enter";
export const PING_KEY = "Minus";

export interface SocialMetaWiringOptions {
  readonly win: Pick<Window, "addEventListener" | "removeEventListener">;
  readonly store: Pick<UiStore, "getState" | "subscribe">;
  readonly roomHost: RoomHostService;
  readonly handle: SocialMetaHandle;
  readonly social: SocialIntentPort;
  /** The local player's slot (0 in Solo). */
  readonly ownSlot: () => number;
  readonly now?: () => number;
}

function isEditable(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return t.isContentEditable === true || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

export function installSocialMetaWiring(o: SocialMetaWiringOptions): Unsubscribe {
  const { handle } = o;
  const now = o.now ?? ((): number => Date.now());
  let host: RoomHost | null = null;
  let offEvent: Unsubscribe | null = null;
  const onEvent = (event: RoomSimEvent): void => {
    const name = event.name as string;
    if (name !== "social.refused" && name !== "meta.refused") return;
    const p = event.payload as unknown as Readonly<Record<string, unknown>>;
    if (p["actorSlot"] !== o.ownSlot()) return;
    const code = String(p["code"]);
    // Beacon Run refusals are worded (and toasted) by the Beacon Run layer: skip them here so there is no double toast.
    if (name === "meta.refused" && BEACON_RUN_REFUSED_CODES.has(code)) return;
    if (name === "social.refused") handle.social.notifyRefusal(code as SocialRejectReason);
    else handle.meta.notifyReject(code as MetaEndingRejectReason);
  };
  const bind = (next: RoomHost | null): void => {
    if (next === host) return;
    offEvent?.();
    offEvent = null;
    host = next;
    handle.meta.setLocalSlot(o.ownSlot());
    if (next !== null) offEvent = next.onEvent(onEvent);
  };
  bind(o.roomHost.current);
  const offChange = o.roomHost.onChange((h) => bind(h));
  // The online room assigns the slot after the join: follow it.
  let lastSlot = o.ownSlot();
  const offStore = o.store.subscribe(() => {
    const slot = o.ownSlot();
    if (slot === lastSlot) return;
    lastSlot = slot;
    handle.meta.setLocalSlot(slot);
  });

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.code !== ROSTER_KEY && event.code !== CHAT_KEY && event.code !== PING_KEY) return;
    if (event.defaultPrevented || isEditable(event.target) || handle.endingActive()) return;
    const { menus, shift } = o.store.getState();
    if (menus.open !== null || menus.modal !== null || !shift.ready) return;
    if (event.code === ROSTER_KEY) handle.social.toggleRoster();
    else if (event.code === CHAT_KEY) handle.social.toggleChat();
    else if (handle.social.getState().readout.multiplayer && handle.social.tryPing(now()) === "ok") o.social.ping();
    else return;
    event.preventDefault();
  };
  o.win.addEventListener("keydown", onKeyDown);
  return () => {
    o.win.removeEventListener("keydown", onKeyDown);
    offStore();
    offChange();
    offEvent?.();
  };
}
