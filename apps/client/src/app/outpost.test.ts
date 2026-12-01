import { describe, expect, it, vi } from "vitest";
import type { ClientModule, ModuleContext } from "@moon-cleanup/shared";
import type { ClientServices } from "./services";
const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  dispose: vi.fn(),
  viewDispose: vi.fn(),
  viewUpdate: vi.fn(),
  quality: vi.fn(),
  stored: vi.fn(),
  sun: vi.fn(),
}));
vi.mock("../visuals/outpost", () => ({
  loadOutpostKit: mocks.load,
  disposeOutpostKit: mocks.dispose,
  OutpostView: class {
    root = {};
    placed = [];
    dispose = mocks.viewDispose;
    update = mocks.viewUpdate;
    applyQuality = mocks.quality;
    setStoredVehicles = mocks.stored;
    setSunElevation = mocks.sun;
  },
  MonumentView: class {
    update = vi.fn();
    dispose = vi.fn();
  },
  OutpostMachines: class {
    update = vi.fn();
    dispose = vi.fn();
  },
}));
import { withOutpost } from "./outpost";

describe("outpost asynchronous lifecycle", () => {
  it("disposes a kit arriving after shutdown without attaching it to the scene", async () => {
    let resolve!: (kit: object) => void;
    mocks.load.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const add = vi.fn();
    const unsubscribe = vi.fn();
    const services = {
      renderer: { renderer: {}, onRecreated: () => unsubscribe },
      sceneRoots: { world: { add }, camera: {} },
    };
    const ctx = {
      services: { get: (key: keyof typeof services) => services[key] },
    } as unknown as ModuleContext<ClientServices>;
    const visuals = {
      id: "visuals",
      init: vi.fn(),
      update: vi.fn(),
      dispose: vi.fn(),
    } as unknown as ClientModule<ClientServices>;
    const wrapper = withOutpost(visuals, { point() {}, direction() {} }, 2000, true, vi.fn());
    await wrapper.init(ctx);
    wrapper.dispose();
    const kit = {};
    resolve(kit);
    await Promise.resolve();
    expect(add).not.toHaveBeenCalled();
    expect(mocks.dispose).toHaveBeenCalledWith(kit);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(visuals.dispose).toHaveBeenCalledOnce();
  });
  it("applies the preset before the first draw and feeds the yard and the dusk light every frame", async () => {
    mocks.load.mockResolvedValueOnce({});
    const add = vi.fn();
    const quality = { preset: "low" };
    const roomHost: { current: unknown } = { current: null };
    const services = {
      renderer: { renderer: {}, onRecreated: () => vi.fn() },
      sceneRoots: { world: { add }, camera: {} },
      quality: { current: quality },
      eventBus: {},
      roomHost,
    };
    const ctx = {
      services: { get: (key: keyof typeof services) => services[key] },
    } as unknown as ModuleContext<ClientServices>;
    const visuals = {
      id: "visuals",
      state: { sunElevationDeg: 4 },
      init: vi.fn(),
      update: vi.fn(),
      dispose: vi.fn(),
    } as unknown as ClientModule<ClientServices>;
    const wrapper = withOutpost(visuals, { point() {}, direction() {} }, 2000, true, vi.fn());
    await wrapper.init(ctx);
    await vi.waitFor(() => expect(add).toHaveBeenCalledOnce());
    expect(mocks.quality).toHaveBeenCalledWith(quality);
    const frame = { quality, dt: 0.016 } as unknown as Parameters<typeof wrapper.update>[0];
    wrapper.update(frame);
    expect(mocks.sun).toHaveBeenLastCalledWith(4);
    expect(mocks.stored).toHaveBeenLastCalledWith(null);
    const rows = [{ kindId: "vehicle.trundle", tier: 1, copies: 1, outIndex: -1 }];
    roomHost.current = { readouts: { motorPool: rows } };
    wrapper.update(frame);
    expect(mocks.stored).toHaveBeenLastCalledWith(rows);
    wrapper.dispose();
    expect(mocks.viewDispose).toHaveBeenCalled();
  });
});
