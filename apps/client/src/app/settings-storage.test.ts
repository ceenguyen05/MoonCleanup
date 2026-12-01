import { describe, expect, it } from "vitest";
import { resolveDynresPreference } from "../render";
import { createSettingsStorage } from "./settings-storage";

function storage(): { mem: Map<string, string>; problems: string[]; st: ReturnType<typeof createSettingsStorage> } {
  const mem = new Map<string, string>();
  const problems: string[] = [];
  const st = createSettingsStorage({ getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) }, (s) =>
    problems.push(s),
  );
  return { mem, problems, st };
}

describe("Prefer: Sharpness / Frame rate setting", () => {
  it("is unset by default, so the preset decides: Frame rate on Low / Medium, Sharpness on High / Ultra", () => {
    const { st } = storage();
    const stored = st.loadDynresPreference();
    expect(stored).toBeNull();
    expect(resolveDynresPreference(stored, "low")).toBe("framerate");
    expect(resolveDynresPreference(stored, "medium")).toBe("framerate");
    expect(resolveDynresPreference(stored, "high")).toBe("sharpness");
    expect(resolveDynresPreference(stored, "ultra")).toBe("sharpness");
  });

  it("a stored choice overrides the preset default", () => {
    const { st } = storage();
    st.saveDynresPreference("sharpness");
    expect(resolveDynresPreference(st.loadDynresPreference(), "low")).toBe("sharpness");
    st.saveDynresPreference("framerate");
    expect(resolveDynresPreference(st.loadDynresPreference(), "ultra")).toBe("framerate");
    st.saveDynresPreference(null);
    expect(st.loadDynresPreference()).toBeNull();
  });

  it("ignores and reports a corrupt value", () => {
    const { mem, problems, st } = storage();
    mem.set("mc.settings.dynresPreference", "blurry");
    expect(st.loadDynresPreference()).toBeNull();
    expect(problems).toEqual(["settings load"]);
  });
});
