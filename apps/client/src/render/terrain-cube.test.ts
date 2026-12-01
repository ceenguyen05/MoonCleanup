import { describe, expect, it } from "vitest";
import {
  chooseTerrainCube,
  describeTerrainCube,
  readTerrainCubeSignals,
  type TerrainCubeSignals,
} from "./terrain-cube";

const CAPABLE: TerrainCubeSignals = { search: "", hasWebGpu: true, deviceMemoryGb: 8, cores: 8 };

describe("chooseTerrainCube (M4-02)", () => {
  it("picks the 1024 cube on a capable WebGPU machine and with unknown memory/cores", () => {
    expect(chooseTerrainCube(CAPABLE)).toEqual({ size: 1024, reason: "capable" });
    expect(chooseTerrainCube({ ...CAPABLE, deviceMemoryGb: null, cores: null }).size).toBe(1024);
  });

  it("falls back to 256 on WebGL2, no WebGPU, low memory or few cores", () => {
    expect(chooseTerrainCube({ ...CAPABLE, search: "?backend=webgl2" })).toEqual({ size: 256, reason: "webgl2" });
    expect(chooseTerrainCube({ ...CAPABLE, hasWebGpu: false }).reason).toBe("no-webgpu");
    expect(chooseTerrainCube({ ...CAPABLE, deviceMemoryGb: 2 }).reason).toBe("low-memory");
    expect(chooseTerrainCube({ ...CAPABLE, cores: 2 }).reason).toBe("few-cores");
  });

  it("honours ?cube= and ignores junk", () => {
    expect(chooseTerrainCube({ ...CAPABLE, search: "?cube=256" })).toEqual({ size: 256, reason: "override" });
    expect(chooseTerrainCube({ ...CAPABLE, hasWebGpu: false, search: "?cube=1024" }).size).toBe(1024);
    expect(chooseTerrainCube({ ...CAPABLE, search: "?cube=512" }).size).toBe(1024);
  });

  it("reads navigator signals defensively and logs one line", () => {
    const nav = { gpu: {}, deviceMemory: 4, hardwareConcurrency: 4 } as unknown as Navigator;
    const signals = readTerrainCubeSignals(nav, "?ground=terrain");
    expect(signals).toEqual({ search: "?ground=terrain", hasWebGpu: true, deviceMemoryGb: 4, cores: 4 });
    expect(readTerrainCubeSignals(undefined, "")).toEqual({
      search: "",
      hasWebGpu: false,
      deviceMemoryGb: null,
      cores: null,
    });
    expect(describeTerrainCube(chooseTerrainCube(signals), signals)).toBe(
      "[terrain] cube=1024 reason=capable webgpu=true memoryGb=4 cores=4",
    );
  });
});
