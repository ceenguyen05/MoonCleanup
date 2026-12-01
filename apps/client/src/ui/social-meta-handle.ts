// Everything the UI module needs for the W10 social UI and the W11 meta UI in one object: the two stores (the app feeds them
// through `uiModule.socialMeta.social.*` / `.meta.*`), the event wiring and the gamepad / keyboard navigation of their
// panels. The module creates one handle, calls `wire(ctx.events)` in `init`, `navigate(...)` in its own `navigate`, and
// `dispose()` in its own `dispose`.

import type { EventBus, Unsubscribe } from "@moon-cleanup/shared";
import { activateFocused, moveFocus, type UiNavAction } from "./menus/focus-nav";
import { wireMetaEvents } from "./meta/meta-events";
import type { MetaIntentPort } from "./meta/meta-intents";
import { createMetaStore, endingActive, type MetaStore } from "./meta/meta-store";
import { META_NAV_ATTR, SOCIAL_NAV_ATTR } from "./nav-attrs";
import { wireSocialEvents } from "./social/social-events";
import { createSocialStore, type SocialStore } from "./social/social-store";

export interface SocialMetaHandle {
  readonly social: SocialStore;
  readonly meta: MetaStore;
  /** Subscribes both stores to the event bus. */
  readonly wire: (events: EventBus) => Unsubscribe;
  /** True while the ending timeline or card is up (suppress the pause menu and gameplay prompts then). */
  readonly endingActive: () => boolean;
  /**
   * Gamepad / keyboard navigation for the W10 / W11 surfaces. Returns true when one took the action: the ending (B arms
   * then skips, A continues on the card), or an open social / Showcase / Locker panel (D-pad, A, B).
   */
  readonly navigate: (host: HTMLElement, action: UiNavAction, meta: MetaIntentPort, menuOpen: boolean) => boolean;
  readonly dispose: () => void;
}

export function createSocialMetaHandle(): SocialMetaHandle {
  const social = createSocialStore();
  const meta = createMetaStore();
  let off: Unsubscribe | null = null;
  const panelNav = (host: HTMLElement, attr: string, action: UiNavAction, close: () => void): boolean => {
    if (action === "back") {
      close();
      return true;
    }
    const panel = host.querySelector<HTMLElement>(`[${attr}]`);
    if (panel === null) return false;
    return action === "confirm" ? activateFocused(panel) : moveFocus(panel, action);
  };
  return {
    social,
    meta,
    wire: (events) => {
      off?.();
      const offSocial = wireSocialEvents(events, social);
      const offMeta = wireMetaEvents(events, meta);
      off = () => {
        offSocial();
        offMeta();
      };
      return off;
    },
    endingActive: () => endingActive(meta.getState()),
    navigate: (host, action, intents, menuOpen) => {
      const state = meta.getState();
      const phase = state.ending.phase;
      if (phase !== "none") {
        if (phase === "card") {
          if (action !== "confirm") return false;
          const button = host.querySelector<HTMLElement>('[data-testid="ending-continue"]');
          button?.click();
          return button !== null;
        }
        if (action !== "back") return false;
        if (meta.padSkip() === "skip") intents.endingSkip();
        return true;
      }
      if (menuOpen) return false;
      const s = social.getState();
      if (s.open) return panelNav(host, SOCIAL_NAV_ATTR, action, () => social.setRosterOpen(false));
      if (s.chatOpen) return panelNav(host, SOCIAL_NAV_ATTR, action, () => social.setChatOpen(false));
      if (state.lockerOpen) return panelNav(host, META_NAV_ATTR, action, () => meta.setLockerOpen(false));
      if (state.showcase.panelOpen)
        return panelNav(host, META_NAV_ATTR, action, () => meta.setShowcasePanelOpen(false));
      return false;
    },
    dispose: () => {
      off?.();
      off = null;
      social.clear();
      meta.clear();
    },
  };
}
