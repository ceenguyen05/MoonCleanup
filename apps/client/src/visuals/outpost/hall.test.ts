import { describe, expect, it, vi } from "vitest";
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PointLight,
  Raycaster,
  Vector3,
} from "three/webgpu";
import {
  BASE_HALL,
  baseHallWalls,
  insideBaseHall,
  VEHICLE_YARD,
  vehicleYardPoint,
  vehicleYardWalls,
} from "@moon-cleanup/game-data";
import { QUALITY_PRESETS } from "@moon-cleanup/shared";
import { borealStandInSellPoints } from "@moon-cleanup/sim";
import {
  buildHallFloor,
  buildHallGlow,
  buildHallInterior,
  buildHallShadow,
  buildHallShell,
  buildHallShellFar,
  buildHallSigns,
} from "./hall-geometry";
import { HallView } from "./hall";
import { HALL_SIGN_TEXT, SIGN_RECTS } from "./hall-signs";
import { ParkedVehicles, storedKinds, type StoredVehicleRow } from "./parked-vehicles";
import { BOREAL_SERVICE_LAYOUT, FLOOD_MAST_M, outpostLayout } from "./view";
import {
  buildYard,
  buildYardFloor,
  buildYardGlow,
  buildYardShadow,
  buildYardSigns,
  YARD_DECK_F,
  YARD_KIOSK_PATCH,
} from "./yard-geometry";

const R = 2000;
/** How far the outside ivory wall panels stand proud of the outer wall face (hall-geometry `b.panel(..., 0.16, ...)`). */
const OUTER_PANEL_RELIEF_M = 0.16;
const tris = (g: BufferGeometry): number => (g.index ? g.index.count : g.getAttribute("position").count) / 3;
const solid = new MeshBasicMaterial({ side: DoubleSide });
const caster = (g: BufferGeometry): Mesh => new Mesh(g, solid);
const ray = (from: Vector3, dir: Vector3, mesh: Mesh, far: number): number => {
  const r = new Raycaster(from, dir.clone().normalize(), 0, far);
  return r.intersectObject(mesh)[0]?.distance ?? Infinity;
};

describe("CleanUp Crew HQ shell", () => {
  const shell = caster(buildHallShell());
  it("has its inner wall faces on the layout's wall runs (5 cm), except trims narrower than the panels", () => {
    for (const w of baseHallWalls()) {
      const dx = w.e1 - w.e0;
      const dy = w.n1 - w.n0;
      const len = Math.hypot(dx, dy);
      // Outward normal of the run.
      let ne = dy / len;
      let nn = -dx / len;
      const me = (w.e0 + w.e1) / 2;
      const mn = (w.n0 + w.n1) / 2;
      if (ne * me + nn * mn < 0) {
        ne = -ne;
        nn = -nn;
      }
      // Clear of the corner columns and the door trims.
      for (let t = 0.6; t <= len - 0.6; t += 0.25) {
        const e = w.e0 + (dx * t) / len;
        const n = w.n0 + (dy * t) / len;
        for (const [y, sign] of [
          [1.6, 1],
          [2.2, 1],
          [3.3, 1],
          [1.6, -1],
        ] as const) {
          const from = new Vector3(e - ne * sign * 1.5, y, -(n - nn * sign * 1.5));
          const d = ray(from, new Vector3(ne * sign, 0, -nn * sign), shell, 3);
          // Outside, the ivory panels stand up to 16 cm proud of the outer face (2026-11-24 exterior relief).
          const err = d - (1.5 - BASE_HALL.wallThicknessM / 2);
          expect(err).toBeLessThan(0.05 + 1e-6);
          expect(err).toBeGreaterThan(-(sign < 0 ? OUTER_PANEL_RELIEF_M : 0) - 0.05 - 1e-6);
        }
      }
    }
  });
  it("leaves every doorway clear up to the lintel", () => {
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2;
      const out = new Vector3(Math.sin(a), 0, -Math.cos(a));
      const side = new Vector3(Math.cos(a), 0, Math.sin(a));
      for (let t = -2.45; t <= 2.451; t += 0.35)
        for (const y of [0.1, 1, 2, 3, 3.5]) {
          const from = side.clone().multiplyScalar(t).addScaledVector(out, 8).setY(y);
          expect(ray(from, out, shell, 8)).toBe(Infinity);
        }
      const lintel = out
        .clone()
        .multiplyScalar(8)
        .setY(BASE_HALL.doorHeightM + 0.2);
      expect(ray(lintel, out, shell, 8)).toBeLessThan(5);
    }
  });
  it("closes over the hall: the roof stays above the sim's headroom pyramid and the layout's peak is its highest point", () => {
    const up = new Vector3(0, 1, 0);
    for (let e = -11; e <= 11; e += 1.37)
      for (let n = -11; n <= 11; n += 1.37) {
        if (!insideBaseHall(e, n)) continue;
        if (Math.max(Math.abs(e), Math.abs(n), (Math.abs(e) + Math.abs(n)) * Math.SQRT1_2) > 11) continue;
        const a = Math.max(Math.abs(e), Math.abs(n), (Math.abs(e) + Math.abs(n)) * Math.SQRT1_2);
        const inner = BASE_HALL.apothemM - BASE_HALL.wallThicknessM / 2;
        const pyramid = BASE_HALL.wallHeightM + ((inner - a) / inner) * (BASE_HALL.roofPeakM - BASE_HALL.wallHeightM);
        // Skylights and the crown are open (glass); where there is roof it clears the pyramid, but for slim rafters.
        const hit = ray(new Vector3(e, 1, -n), up, shell, 20);
        if (hit !== Infinity) expect(1 + hit).toBeGreaterThan(pyramid - 0.5);
      }
  });
  it("keeps the stations off the standing points and out of the doorway lanes", () => {
    const interior = buildHallInterior();
    const p = interior.getAttribute("position");
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      if (y > 2.4 || y < 0.3) continue;
      const e = p.getX(i);
      const n = -p.getZ(i);
      expect(insideBaseHall(e, n)).toBe(true);
      expect(Math.min(Math.abs(e), Math.abs(n))).toBeGreaterThan(2.5);
      for (const c of BASE_HALL.counters) expect(Math.hypot(e - c.eastM, n - c.northM)).toBeGreaterThan(0.6);
    }
    interior.dispose();
  });
  it("stands the kit counters 1.2-1.5 m behind their standing points, inside the hall, facing the centre", () => {
    expect(BOREAL_SERVICE_LAYOUT).toHaveLength(2);
    for (const s of BOREAL_SERVICE_LAYOUT) {
      const n = -s.south;
      expect(insideBaseHall(s.east, n)).toBe(true);
      const c = [...BASE_HALL.counters].sort(
        (a, b) => Math.hypot(a.eastM - s.east, a.northM - n) - Math.hypot(b.eastM - s.east, b.northM - n),
      )[0]!;
      const back = Math.hypot(c.eastM - s.east, c.northM - n);
      expect(back).toBeGreaterThan(1.1);
      expect(back).toBeLessThan(1.6);
      expect(s.frontEast).toBeCloseTo(c.frontEast, 6);
      expect(-s.frontSouth).toBeCloseTo(c.frontNorth, 6);
    }
    expect(BOREAL_SERVICE_LAYOUT.map((s) => s.piece)).toEqual(["requisitions_desk", "ops_console"]);
  });
  it("moves the flood masts and habitats outside the hall and off the gate lanes", () => {
    const at = (p: Float64Array): [number, number] => [p[0]!, -p[2]!];
    const placed = outpostLayout(borealStandInSellPoints(R), R, true);
    for (const pl of placed) {
      if (pl.piece !== "flood_mast" && pl.piece !== "boreal_hab_module") continue;
      const [e, n] = at(pl.position);
      expect(Math.hypot(e, n)).toBeGreaterThan(19);
      if (pl.piece === "flood_mast") expect(Math.hypot(e, n)).toBeCloseTo(FLOOD_MAST_M, 1);
      for (const w of [-9, 9]) {
        const c = vehicleYardPoint(-4.5, w);
        expect(Math.hypot(e - c.eastM, n - c.northM)).toBeGreaterThan(8);
      }
    }
  });
  it("stays inside the shared Low budget (20k triangles, 14 draws) with the parked vehicles' three draws", () => {
    const hall = [buildHallShell(), buildHallInterior(), buildHallGlow(R), buildHallSigns(), buildHallFloor(R)];
    const yard = [buildYard(R), buildYardGlow(R), buildYardSigns(), buildYardFloor(R)];
    const sum = (gs: BufferGeometry[]): number => gs.reduce((a, g) => a + tris(g), 0);
    expect(sum(hall)).toBeLessThan(12_000);
    expect(sum(hall) + sum(yard)).toBeLessThan(20_000);
    expect(hall.length + yard.length + VEHICLE_YARD.bays.length).toBeLessThanOrEqual(14);
    expect(tris(buildHallShellFar())).toBeLessThan(700);
    expect(tris(buildHallShadow()) + tris(buildYardShadow())).toBeLessThan(1200);
    for (const g of [...hall, ...yard])
      for (const name of Object.keys(g.attributes))
        for (const v of (g.getAttribute(name) as BufferAttribute).array) expect(Number.isFinite(v)).toBe(true);
  });
  it("paints the owner's name", () => {
    expect(HALL_SIGN_TEXT.name).toBe("CleanUp Crew HQ");
    for (const [x, y, w, h] of Object.values(SIGN_RECTS)) {
      expect(x + w).toBeLessThanOrEqual(1024);
      expect(y + h).toBeLessThanOrEqual(1184);
    }
  });
});

describe("Vehicle Yard", () => {
  it("has its garage walls on the layout's runs (5 cm) and an open front", () => {
    const mesh = caster(buildYard(R));
    // Yard frame (f, r) of the runs.
    const inv = new Matrix4();
    const o = vehicleYardPoint(0, 0);
    const f = vehicleYardPoint(1, 0);
    const r = vehicleYardPoint(0, 1);
    inv.set(
      f.eastM - o.eastM,
      f.northM - o.northM,
      0,
      0,
      r.eastM - o.eastM,
      r.northM - o.northM,
      0,
      0,
      0,
      0,
      1,
      0,
      0,
      0,
      0,
      1,
    );
    const walls = vehicleYardWalls();
    expect(walls).toHaveLength(3);
    for (const w of walls) {
      const m = new Vector3((w.e0 + w.e1) / 2 - o.eastM, (w.n0 + w.n1) / 2 - o.northM, 0).applyMatrix4(inv);
      const along = new Vector3(w.e1 - w.e0, w.n1 - w.n0, 0).applyMatrix4(inv).normalize();
      const out = new Vector3(-along.y, along.x, 0);
      const mid = new Vector3(-VEHICLE_YARD.garageDepthM / 2, 0, 0);
      if (out.dot(m.clone().sub(mid)) < 0) out.negate();
      for (const s of [-3.2, -1.1, 1.3, 3.1]) {
        // From outside, where nothing stands in front of the wall.
        const p = m.clone().addScaledVector(along, s).addScaledVector(out, 2);
        const d = ray(new Vector3(p.x, 3.4, p.y), new Vector3(-out.x, 0, -out.y), mesh, 4);
        expect(Math.abs(d - (2 - VEHICLE_YARD.wallThicknessM / 2))).toBeLessThan(0.05 + 1e-6);
      }
    }
    for (let t = -8.4; t <= 8.41; t += 0.7)
      for (const y of [0.5, 2, 3.8]) expect(ray(new Vector3(4, y, t), new Vector3(-1, 0, 0), mesh, 5.5)).toBe(Infinity);
  });
  it("lays no floor and no ground light over the Landing Apron plot in front of the deck", () => {
    expect(YARD_DECK_F).toBeLessThanOrEqual(1);
    const floor = buildYardFloor(R).getAttribute("position");
    for (let i = 0; i < floor.count; i++) {
      if (floor.getX(i) <= YARD_DECK_F + 1e-6) continue;
      expect(floor.getX(i)).toBeLessThanOrEqual(YARD_KIOSK_PATCH.f + 1e-6);
      expect(floor.getZ(i)).toBeGreaterThanOrEqual(YARD_KIOSK_PATCH.r0 - 1e-6);
      expect(floor.getZ(i)).toBeLessThanOrEqual(YARD_KIOSK_PATCH.r1 + 1e-6);
    }
    const glow = buildYardGlow(R).getAttribute("position");
    for (let i = 0; i < glow.count; i++)
      if (glow.getY(i) < 0.3) expect(glow.getX(i)).toBeLessThanOrEqual(YARD_DECK_F + 1e-6);
  });
  it("parks the owned kinds that are not out, largest first, one per bay", async () => {
    const row = (id: string, tier: number, copies: number, outIndex: number): StoredVehicleRow => ({
      kindId: `vehicle.${id}`,
      tier,
      copies,
      outIndex,
    });
    const rows = [
      row("trundle", 1, 1, -1),
      row("skiff", 2, 1, 0),
      row("carryall", 3, 0, -1),
      row("behemoth", 5, 2, -1),
    ];
    expect(storedKinds(rows)).toEqual(["vehicle.behemoth", "vehicle.trundle"]);
    expect(storedKinds(null)).toEqual([]);
    expect(storedKinds([row("a", 1, 1, -1), row("b", 2, 1, -1), row("c", 3, 1, -1), row("d", 4, 1, -1)])).toEqual([
      "vehicle.d",
      "vehicle.c",
      "vehicle.b",
    ]);
    const load = vi.fn(async () => {
      const g = new BoxGeometry(2, 2, 4);
      g.computeBoundingBox();
      return g as BufferGeometry;
    });
    const parent = new Group();
    const parked = new ParkedVehicles(parent, load);
    parked.set(rows);
    parked.set(rows);
    await vi.waitFor(() => expect(parked.group.children.filter((c) => c.visible)).toHaveLength(2));
    expect(load).toHaveBeenCalledTimes(2);
    const shown = parked.group.children.filter((c) => c.visible);
    expect(shown.map((c) => c.position.z).sort((a, b) => a - b)).toEqual([
      VEHICLE_YARD.bays[1]!.r,
      VEHICLE_YARD.bays[2]!.r,
    ]);
    // Called out: its bay empties (the model stays cached).
    parked.set([row("trundle", 1, 1, 0), row("behemoth", 5, 2, -1)]);
    expect(parked.group.children.filter((c) => c.visible)).toHaveLength(1);
    const spies = parked.group.children.map((c) => vi.spyOn((c as Mesh).geometry, "dispose"));
    parked.dispose();
    for (const s of spies) expect(s).toHaveBeenCalledOnce();
    expect(parent.children).toHaveLength(0);
  });
});

describe("HallView", () => {
  const build = (): { view: HallView; root: Group } => {
    const root = new Group();
    const frames = {
      root,
      frameOf(position: Float64Array, front: Float64Array, out: Matrix4): void {
        const up = new Vector3().fromArray(position).normalize();
        const f = new Vector3().fromArray(front).normalize();
        out.makeBasis(f, up, f.clone().cross(up)).setPosition(position[0]!, position[1]! - R, position[2]!);
      },
    };
    const anchor = { centre: new Vector3(0, 1, 0), east: new Vector3(1, 0, 0), south: new Vector3(0, 0, 1) };
    return { view: new HallView(frames, anchor, R, false), root };
  };
  const named = (root: Group, name: string): Mesh => root.getObjectByName(name) as Mesh;

  it("anchors the yard on its layout point, facing the hall", () => {
    const { view } = build();
    const camera = new PerspectiveCamera();
    camera.updateMatrixWorld();
    view.update(camera);
    const m = view.yard.group.matrix.elements;
    expect(m[12]).toBeCloseTo(VEHICLE_YARD.eastM, 1);
    expect(-m[14]).toBeCloseTo(VEHICLE_YARD.northM, 1);
    // Kiosk standing point through the model's own frame = the layout's.
    const k = new Vector3(VEHICLE_YARD.kiosk.f, 0, VEHICLE_YARD.kiosk.r).applyMatrix4(view.yard.group.matrix);
    const want = vehicleYardPoint(VEHICLE_YARD.kiosk.f, VEHICLE_YARD.kiosk.r);
    expect(k.x).toBeCloseTo(want.eastM, 1);
    expect(-k.z).toBeCloseTo(want.northM, 1);
    view.dispose();
  });
  it("swaps the shell by distance and hides the inside far out, scaled by the preset", () => {
    const { view, root } = build();
    view.applyQuality(QUALITY_PRESETS.low);
    const camera = new PerspectiveCamera();
    const at = (z: number): void => {
      camera.position.set(0, 2, z);
      camera.updateMatrixWorld();
      view.update(camera);
    };
    at(20);
    expect([named(root, "mc:hall-shell").visible, named(root, "mc:hall-shell-far").visible]).toEqual([true, false]);
    expect(named(root, "mc:hall-interior").visible).toBe(true);
    at(200);
    expect([named(root, "mc:hall-shell").visible, named(root, "mc:hall-shell-far").visible]).toEqual([false, true]);
    expect(named(root, "mc:hall-interior").visible).toBe(false);
    view.dispose();
  });
  it("has no lamp on Low, one above it, and casts only through proxies no view camera draws", () => {
    const { view, root } = build();
    view.applyQuality(QUALITY_PRESETS.low);
    expect(view.lantern).toBeInstanceOf(PointLight);
    expect(view.lantern.visible).toBe(false);
    view.applyQuality(QUALITY_PRESETS.high);
    expect(view.lantern.visible).toBe(true);
    const camera = new PerspectiveCamera();
    root.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      if (o.castShadow) expect(o.layers.test(camera.layers)).toBe(false);
    });
    expect(named(root, "mc:hall-shadow").castShadow && named(root, "mc:yard-shadow").castShadow).toBe(true);
    view.dispose();
  });
  it("disposes every geometry and material and leaves the scene", () => {
    const { view, root } = build();
    const spies: ReturnType<typeof vi.spyOn>[] = [];
    root.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      spies.push(vi.spyOn(o.geometry as BufferGeometry, "dispose") as never);
    });
    const opaque = vi.spyOn(view.materials.opaque, "dispose");
    expect(spies.length).toBeGreaterThan(9);
    view.dispose();
    for (const s of spies) expect(s).toHaveBeenCalledOnce();
    expect(opaque).toHaveBeenCalledOnce();
    expect(root.children).toHaveLength(0);
  });
});
