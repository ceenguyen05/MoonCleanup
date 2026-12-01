import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { EventBus } from "@moon-cleanup/shared";
import { createUiStore } from "../../app/ui-store";
import { UiProvider } from "../ui-context";
import CodexPanel from "./CodexPanel";
import { EMPTY_PROGRESS, see } from "./codex-model";
import { CodexContext, createCodexStore } from "./codex-store";

function render(codex = createCodexStore()): string {
  const store = createUiStore();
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
      <CodexContext.Provider value={codex}>
        <CodexPanel />
      </CodexContext.Provider>
    </UiProvider>,
  );
}

describe("CodexPanel", () => {
  it("renders every milestone locked on a fresh profile, with words as well as glyphs", () => {
    const html = render();
    expect(html).toContain('data-testid="codex-milestones"');
    expect(html).toContain("0 of 22 milestones reached");
    expect(html).toContain('data-testid="milestone-milestone.full_cell"');
    expect(html).toContain("Not yet");
  });

  it("shows unlocked state from the store", () => {
    const codex = createCodexStore();
    const step = see(EMPTY_PROGRESS, "tool.desk_duster", 1);
    codex.setProgress({ ...step.progress, unlocked: { "milestone.full_cell": 5 } });
    const html = render(codex);
    expect(html).toContain("1 of 22 milestones reached");
    expect(html).toContain('data-unlocked="true"');
  });
});
