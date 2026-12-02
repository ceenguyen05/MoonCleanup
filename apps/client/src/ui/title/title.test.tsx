import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { EventBus, UiAction } from "@moon-cleanup/shared";
import { createUiStore } from "../../app/ui-store";
import { UiProvider } from "../ui-context";
import { TitleScreen } from "./TitleScreen";
import { TitleContext, createTitleStore, type TitleHandle, type TitleState } from "./title-store";
import type { OnlineEntryPort } from "../online/online-model";

function handleOf(state: Partial<TitleState>): TitleHandle {
  return {
    store: createTitleStore(state),
    port: { playSolo: vi.fn(), newGame: vi.fn(), quitToTitle: vi.fn(async () => undefined), version: "1.2.3" },
  };
}

function render(handle: TitleHandle | null, online: OnlineEntryPort | null = null, actions: UiAction[] = []): string {
  const store = createUiStore();
  for (const action of actions) store.dispatch(action);
  store.flush(1000);
  const win = {
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
  };
  return renderToStaticMarkup(
    <UiProvider
      store={store}
      events={{} as EventBus}
      host={{} as HTMLElement}
      win={win as unknown as Window}
      motion="full"
      glass="auto"
    >
      <TitleContext.Provider value={handle}>
        <TitleScreen online={online} />
      </TitleContext.Provider>
    </UiProvider>,
  );
}

const ONLINE = { httpUrl: "http://x" } as unknown as OnlineEntryPort;

describe("title store", () => {
  it("starts closed on the main menu and only notifies on real changes", () => {
    const store = createTitleStore();
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.getState()).toMatchObject({ open: false, view: "main", hasSave: false, invite: null, leaving: false });
    store.hide();
    expect(listener).not.toHaveBeenCalled();
    store.show();
    expect(store.getState().open).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("back walks each view to its parent and stays on the main menu", () => {
    const store = createTitleStore({ open: true });
    store.setView("online");
    store.back();
    expect(store.getState().view).toBe("play");
    store.setView("newGame");
    store.back();
    expect(store.getState().view).toBe("play");
    store.back();
    expect(store.getState().view).toBe("main");
    store.back();
    expect(store.getState().view).toBe("main");
    store.setView("credits");
    store.back();
    expect(store.getState().view).toBe("main");
  });

  it("show clears a finished quit and hide resets the view", () => {
    const store = createTitleStore({ open: false, leaving: true });
    store.show("play");
    expect(store.getState()).toMatchObject({ open: true, view: "play", leaving: false });
    store.hide();
    expect(store.getState()).toMatchObject({ open: false, view: "main" });
  });
});

describe("TitleScreen", () => {
  it("renders nothing without a handle or while closed", () => {
    expect(render(null)).toBe("");
    expect(render(handleOf({ open: false }))).toBe("");
  });

  it("main menu: title, every entry, version and the tip line", () => {
    const html = render(handleOf({ open: true }));
    expect(html).toContain("Clean The Moon!");
    for (const id of ["title-play", "title-howto", "title-settings", "title-credits"])
      expect(html).toContain(`data-testid="${id}"`);
    expect(html).not.toContain("title-fieldlog");
    expect(html).toContain("Version 1.2.3");
    expect(html).toContain("DOT tip");
    expect(html).toContain('data-mc-title-nav=""');
  });

  it("play view without a save offers a new shift and no New game", () => {
    const html = render(handleOf({ open: true, view: "play", hasSave: false }), ONLINE);
    expect(html).toContain("Start a new shift");
    expect(html).not.toContain('data-testid="title-new-game"');
    expect(html).toContain('data-testid="title-online"');
  });

  it("play view with a save offers Continue and New game; no online card without a port", () => {
    const html = render(handleOf({ open: true, view: "play", hasSave: true }), null);
    expect(html).toContain("Continue shift");
    expect(html).toContain('data-testid="title-new-game"');
    expect(html).not.toContain('data-testid="title-online"');
  });

  it("an invite code is announced on the online card", () => {
    const html = render(handleOf({ open: true, view: "play", invite: "ABCD2345" }), ONLINE);
    expect(html).toContain("Invite code ABCD2345 is ready to join");
    expect(html).toContain('data-invite="pending"');
  });

  it("new game asks for confirmation; credits name the owner", () => {
    const confirm = render(handleOf({ open: true, view: "newGame" }));
    expect(confirm).toContain('data-testid="title-newgame-confirm"');
    expect(confirm).toContain('data-testid="title-newgame-cancel"');
    const credits = render(handleOf({ open: true, view: "credits" }));
    expect(credits).toContain("All rights reserved.");
  });

  it("goes inert while a menu surface (Settings, Handbook) is open over it", () => {
    const html = render(handleOf({ open: true }), null, [{ type: "menus.open", surface: "settings" }]);
    expect(html).toMatch(/data-testid="title-screen"[^>]*inert=""/);
  });
});
