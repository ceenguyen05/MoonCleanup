import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { EventBus } from "@moon-cleanup/shared";
import { createUiStore } from "../app/ui-store";
import { NO_BUILD_INTENTS } from "./building/building-intents";
import { NO_MOTOR_POOL_INTENTS } from "./motorpool/motorpool-intents";
import { NO_SUIT_INTENTS } from "./suit/suit-intents";
import { NO_TRAVEL_INTENTS } from "./travel/travel-intents";
import { ShiftLayers, SHIFT_LAYER_STAGES } from "./ShiftLayers";
import { UiProvider } from "./ui-context";

function render(live: boolean, immediate: boolean): string {
  const win = {
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
  };
  return renderToStaticMarkup(
    <UiProvider
      store={createUiStore()}
      events={{} as EventBus}
      host={{} as HTMLElement}
      win={win as unknown as Window}
      motion="full"
      glass="auto"
    >
      <ShiftLayers
        live={live}
        immediate={immediate}
        guidance
        suitIntents={NO_SUIT_INTENTS}
        travelIntents={NO_TRAVEL_INTENTS}
        motorPoolIntents={NO_MOTOR_POOL_INTENTS}
        buildIntents={NO_BUILD_INTENTS}
        socialMeta={undefined}
        socialIntents={undefined}
        metaIntents={undefined}
      />
    </UiProvider>,
  );
}

describe("ShiftLayers", () => {
  it("has several mount stages so no single commit carries every layer", () => {
    expect(SHIFT_LAYER_STAGES).toBeGreaterThan(4);
  });

  it("starts empty (first commit stays cheap) when not immediate", () => {
    const html = render(false, false);
    expect(html).toContain('data-live="false"');
    expect(html).not.toContain('data-testid="hud"');
  });

  it("mounts the HUD hidden and inert before the shift is ready, then reveals it", () => {
    const hidden = render(false, true);
    expect(hidden).toContain('data-testid="hud"');
    expect(hidden).toContain('data-live="false"');
    expect(hidden).toContain("inert");
    const live = render(true, true);
    expect(live).toContain('data-live="true"');
    expect(live).not.toContain("inert");
  });
});
