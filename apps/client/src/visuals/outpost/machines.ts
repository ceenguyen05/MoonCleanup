// Outpost machine motion (M1-W8-T02, animation-spec section 7): the kit pieces are merged meshes, so the moving parts
// are small procedural overlays drawn as three instanced meshes (lit boxes, glowing boxes, glowing coil rings) placed
// in each piece's frame every frame:
//
//   Assay Counter   four weighing-deck pans sink 1.5 cm on `cargo.pour_started` (spring 3 Hz, zeta 0.4), bob +-2 mm
//                   while pouring; on the assay `cargo.sold` the flip-digit flaps on the readout head roll (180 deg per
//                   120 ms, three flips, staggered per flap).
//   Receiving Gate  scanner heads circle the ring at 90 deg/s, 360 deg/s for 0.5 s per arriving unit (`cargo.sold`
//                   source receiving_gate, the gate nearest the camera); the shutter slats open for the unit and close.
//   Railshot        60 m inclined coil rail outward of the first Gate (where the sim fires from; anchor:
//                   `railshotAnchorFromPoints` in railshot-geometry.ts). Drives the boreal_railshot GLB nodes (VM-10: cradle, breech, loader,
//                   muzzle; the 12 coil glow bands become one instanced draw) when the kit has it, else draws a procedural
//                   stand-in with the instanced meshes. On `railshot.fired` the cradle launches at 120 m/s^2 (rail exit
//                   after 1.00 s at 120 m/s), flies straight (4 s, or until the reload starts with the GLB: one cradle
//                   node), coils light as it passes, the breech recoils, the muzzle kicks at exit; the next sled rises
//                   from the loader at +3 s (2 s) and shudders through a 1 s charge hold. `railshotProgress` (0..1) is
//                   published for the visuals coil lights.
//
// Pure consumer of sim events; never touches sim state. Allocation-free per frame (scratch math objects reused).

import {
  BoxGeometry,
  Color,
  InstancedMesh,
  Matrix4,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  Quaternion,
  Mesh,
  TorusGeometry,
  Vector3,
  type Camera,
  type Object3D,
} from "three/webgpu";
import type { EventBus, EventMap, Unsubscribe } from "@moon-cleanup/shared";
import { RAILSHOT_COIL_COUNT, RAILSHOT_NODES, railshotCoilName } from "./assets";
import { RAILSHOT_RAIL_ANGLE, RAILSHOT_RAIL_LEN_M, RAILSHOT_RAIL_ORIGIN_M } from "./railshot-geometry";
import type { OutpostView } from "./view";

/** A GLB node and its rest transform (meshopt quantization bakes offsets/scales into mesh nodes). */
interface DrivenNode {
  readonly node: Object3D;
  readonly px: number;
  readonly py: number;
  readonly pz: number;
  readonly s: number;
}

/** The boreal_railshot GLB parts the driver moves (VM-10). */
interface RailshotNodes {
  readonly cradle: DrivenNode;
  /** Clone of the cradle that flies the launch to its end (the cradle itself reloads at +3 s). */
  readonly flight: Object3D;
  readonly breech: DrivenNode;
  readonly muzzle: DrivenNode;
  readonly loader: DrivenNode | null;
  /** The 12 coil glow bands as one instanced draw (one material; per-coil glow via instance colour). */
  readonly coils: InstancedMesh;
}

function driven(node: Object3D): DrivenNode {
  return { node, px: node.position.x, py: node.position.y, pz: node.position.z, s: node.scale.x };
}

/**
 * Looks up the driven parts in a Railshot clone and replaces the 12 coil glow meshes by one InstancedMesh (coil 0's
 * geometry, each coil's rest matrix, one glow material) under the rail node. Null if a part is missing.
 */
function railshotNodes(root: Object3D, mats: { dispose(): void }[]): RailshotNodes | null {
  const cradle = root.getObjectByName(RAILSHOT_NODES.cradle);
  const breech = root.getObjectByName(RAILSHOT_NODES.breech);
  const muzzle = root.getObjectByName(RAILSHOT_NODES.muzzle);
  if (!cradle || !breech || !muzzle) return null;
  const loader = root.getObjectByName(RAILSHOT_NODES.loader);
  const coilNodes: Object3D[] = [];
  let coilMesh: Mesh | null = null;
  const coilMeshes: Mesh[] = [];
  for (let i = 0; i < RAILSHOT_COIL_COUNT; i++) {
    const coil = root.getObjectByName(railshotCoilName(i));
    if (!coil) return null;
    // The coil glow band is the part's `_LOD0` mesh child (older GLBs: the coil node itself).
    const mesh = coil instanceof Mesh ? coil : coil.getObjectByName(`${coil.name}_LOD0`);
    if (!(mesh instanceof Mesh)) return null;
    coilNodes.push(coil);
    coilMeshes.push(mesh);
    coilMesh ??= mesh;
  }
  const rail = coilNodes[0]!.parent;
  if (coilMesh === null || rail === null) return null;
  const mat = new MeshBasicNodeMaterial();
  mats.push(mat);
  const coils = new InstancedMesh(coilMesh.geometry, mat, RAILSHOT_COIL_COUNT);
  coils.name = "railshot_coils";
  coils.frustumCulled = false;
  const color = new Color(0.06, 0.3, 0.3);
  const instance = new Matrix4();
  for (let i = 0; i < RAILSHOT_COIL_COUNT; i++) {
    const coil = coilNodes[i]!;
    const mesh = coilMeshes[i]!;
    coil.updateMatrix();
    mesh.updateMatrix();
    // Rail-local matrix of the band: the coil part's rest transform times its mesh's (quantization) transform.
    instance.copy(coil.matrix);
    if (mesh !== coil) instance.multiply(mesh.matrix);
    coils.setMatrixAt(i, instance);
    coils.setColorAt(i, color);
    coil.visible = false;
  }
  rail.add(coils);
  // Flying copy of the cradle (shares geometry and materials with the original; nothing extra to dispose).
  const flight = cradle.clone(true);
  flight.name = `${cradle.name}_flight`;
  flight.visible = false;
  (cradle.parent ?? rail).add(flight);
  return {
    cradle: driven(cradle),
    flight,
    breech: driven(breech),
    muzzle: driven(muzzle),
    loader: loader ? driven(loader) : null,
    coils,
  };
}

const TAU = Math.PI * 2;
const RAIL_ANGLE = RAILSHOT_RAIL_ANGLE;
const RAIL_LEN = RAILSHOT_RAIL_LEN_M;
const RAIL_ACCEL = 120;
const RAIL_FREE_S = 4;
const RAIL_RELOAD_AT = 3;
const RAIL_RELOAD_S = 2;
const RAIL_CHARGE_S = 1;
const RAIL_BASE_Y = RAILSHOT_RAIL_ORIGIN_M;
const COILS = 12;
const LEGS = [8, 18, 28, 38, 48, 57] as const;
const GATE_SLATS = 5;
const GATE_HEADS = 8;
const FLAPS = 8;
const DECKS = 4;

const smooth = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

interface GateState {
  readonly lodIndex: number;
  readonly slat0: number;
  readonly head0: number;
  ang: number;
  spd: number;
  boost: number;
  open: number;
  hold: number;
}

export class OutpostMachines {
  readonly lit: InstancedMesh;
  readonly glow: InstancedMesh;
  readonly coils: InstancedMesh;
  /** Railshot sled progress along the rail (0..1; 0 while idle), for the visuals coil lights. */
  railshotProgress = 0;
  private readonly offs: Unsubscribe[] = [];
  private readonly mats: { dispose(): void }[] = [];
  private readonly geos: { dispose(): void }[] = [];
  // Scratch
  private readonly m = new Matrix4();
  private readonly local = new Matrix4();
  private readonly rsFrame = new Matrix4();
  private readonly pos = new Vector3();
  private readonly scl = new Vector3();
  private readonly cam = new Vector3();
  private readonly q = new Quaternion();
  private readonly q2 = new Quaternion();
  private readonly axisX = new Vector3(1, 0, 0);
  private readonly axisY = new Vector3(0, 1, 0);
  private readonly axisZ = new Vector3(0, 0, 1);
  private readonly col = new Color();
  // Assay
  private readonly assayLod: number;
  private readonly deck0: number;
  private readonly flap0: number;
  private readonly deckX = new Float64Array(DECKS);
  private readonly deckV = new Float64Array(DECKS);
  private readonly pourOn = new Uint8Array(DECKS);
  private readonly pourActor = new Int32Array(DECKS);
  private readonly pourT = new Float64Array(DECKS);
  private readonly flapT = new Float64Array(FLAPS).fill(-1e9);
  // Gates
  private readonly gates: GateState[] = [];
  // Railshot
  private readonly hasRail: boolean;
  /** The Railshot GLB parts (VM-10), or null: then the procedural stand-in (`standIn`) is drawn instead. */
  private readonly rsNodes: RailshotNodes | null;
  private readonly standIn: boolean;
  private readonly rsPos: Float64Array;
  private readonly rsFront: Float64Array;
  private readonly rail0: number;
  private readonly coil0 = 0;
  private readonly coilGlow = new Float64Array(COILS);
  private railT = 1e9;
  private recoil = 0;
  private recoilV = 0;

  constructor(
    private readonly view: OutpostView,
    events: Pick<EventBus, "on">,
  ) {
    const placed = view.placed;
    let lit = 0;
    let glow = 0;
    let assay = -1;
    let firstGate = -1;
    const gateIdx: number[] = [];
    for (let i = 0; i < placed.length; i++) {
      const piece = placed[i]!.placement.piece;
      if (piece === "assay_counter" && assay < 0) assay = i;
      else if (piece === "receiving_gate") {
        gateIdx.push(i);
        if (firstGate < 0) firstGate = i;
      }
    }
    this.assayLod = assay;
    this.deck0 = lit;
    if (assay >= 0) lit += DECKS;
    this.flap0 = glow;
    if (assay >= 0) glow += FLAPS;
    for (const g of gateIdx) {
      this.gates.push({ lodIndex: g, slat0: lit, head0: glow, ang: 0, spd: Math.PI / 2, boost: 0, open: 0, hold: 0 });
      lit += GATE_SLATS;
      glow += GATE_HEADS;
    }
    // Launcher anchor: the view's (first Gate, RAILSHOT_OFFSET_M outward); the GLB clone is placed there by the view.
    this.hasRail = view.hasRailshotAnchor && firstGate >= 0;
    this.rsPos = view.railshotPosition;
    this.rsFront = view.railshotFront;
    this.rsNodes = this.hasRail && view.railshot ? railshotNodes(view.railshot, this.mats) : null;
    this.standIn = this.hasRail && this.rsNodes === null;
    this.rail0 = lit;
    // Stand-in only: rail beam, legs, breech, loader, flying sled, loading sled.
    if (this.standIn) lit += 1 + LEGS.length + 4;

    const box = new BoxGeometry(1, 1, 1);
    const torus = new TorusGeometry(1, 0.1, 6, 20);
    const litMat = new MeshStandardNodeMaterial({ roughness: 0.55, metalness: 0.25 });
    const glowMat = new MeshBasicNodeMaterial();
    const coilMat = new MeshBasicNodeMaterial();
    this.geos.push(box, torus);
    this.mats.push(litMat, glowMat, coilMat);
    this.lit = new InstancedMesh(box, litMat, Math.max(1, lit));
    this.lit.count = lit;
    this.lit.castShadow = true;
    this.lit.receiveShadow = true;
    this.glow = new InstancedMesh(box, glowMat, Math.max(1, glow));
    this.glow.count = glow;
    this.coils = new InstancedMesh(torus, coilMat, COILS);
    this.coils.count = this.standIn ? COILS : 0;
    for (const mesh of [this.lit, this.glow, this.coils]) {
      mesh.name = "mc:outpost-machines";
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      view.root.add(mesh);
    }
    // Static colours (lit), initial glow colours.
    const c = this.col;
    const setLit = (i: number, hex: number): void => {
      this.lit.setColorAt(i, c.setHex(hex));
    };
    for (let i = 0; i < lit; i++) setLit(i, 0x8a9096);
    for (const g of this.gates) for (let s = 0; s < GATE_SLATS; s++) setLit(g.slat0 + s, 0x2f6f73);
    if (this.standIn) {
      const r0 = this.rail0;
      setLit(r0, 0x5a6168);
      for (let k = 0; k < LEGS.length; k++) setLit(r0 + 1 + k, 0x3a3f45);
      setLit(r0 + 1 + LEGS.length, 0x2f6f73);
      setLit(r0 + 2 + LEGS.length, 0x3a3f45);
      setLit(r0 + 3 + LEGS.length, 0xe8e4da);
      setLit(r0 + 4 + LEGS.length, 0xe8e4da);
    }
    for (let i = 0; i < glow; i++) this.glow.setColorAt(i, c.setRGB(0.3, 1.6, 1.5));
    for (let i = 0; i < COILS; i++) this.coils.setColorAt(i, c.setRGB(0.06, 0.3, 0.3));

    this.offs.push(
      events.on("cargo.pour_started", (p) => this.onPour(p)),
      events.on("cargo.sold", (p) => this.onSold(p)),
      events.on("railshot.fired", () => this.onRailshot()),
    );
  }

  private onPour(p: EventMap["cargo.pour_started"]): void {
    const k = p.pourSlot - 1;
    if (k < 0 || k >= DECKS) return;
    this.pourOn[k] = 1;
    this.pourActor[k] = p.actorSlot;
    this.pourT[k] = 0;
  }

  private onSold(p: EventMap["cargo.sold"]): void {
    if (p.source === "assay_counter") {
      let k = -1;
      for (let i = 0; i < DECKS; i++) if (this.pourOn[i] === 1 && this.pourActor[i] === p.actorSlot) k = i;
      if (k < 0) for (let i = 0; i < DECKS; i++) if (this.pourOn[i] === 1 && k < 0) k = i;
      if (k >= 0) this.pourOn[k] = 0;
      for (let j = 0; j < FLAPS; j++) this.flapT[j] = -0.04 * j;
    } else if (p.source === "receiving_gate") {
      // The event carries no gate: the one nearest the camera (where a local seller stands).
      let best: GateState | null = null;
      let bestD = Number.POSITIVE_INFINITY;
      const placed = this.view.placed;
      for (const g of this.gates) {
        const d = placed[g.lodIndex]!.lod.position.distanceToSquared(this.cam);
        if (d < bestD) {
          bestD = d;
          best = g;
        }
      }
      if (best !== null) {
        best.boost = 0.5;
        best.hold = 1.0;
      }
    }
  }

  private onRailshot(): void {
    this.railT = 0;
    this.recoilV -= 1.6;
    this.coilGlow.fill(0);
  }

  /** `local` (T R S) composed with an anchor into instance `i` of `mesh`. */
  private put(mesh: InstancedMesh, i: number, anchor: Matrix4, sx: number, sy: number, sz: number): void {
    this.scl.set(sx, sy, sz);
    this.local.compose(this.pos, this.q, this.scl);
    this.m.multiplyMatrices(anchor, this.local);
    mesh.setMatrixAt(i, this.m);
  }

  /** Call after `OutpostView.update` (the piece matrices are current). */
  update(dt: number, camera: Camera): void {
    const d = dt > 0 ? (dt > 0.05 ? 0.05 : dt) : 0;
    camera.getWorldPosition(this.cam);
    this.view.root.worldToLocal(this.cam);
    const placed = this.view.placed;
    if (this.assayLod >= 0) this.updateAssay(d, placed[this.assayLod]!.lod.matrix);
    for (const g of this.gates) this.updateGate(g, d, placed[g.lodIndex]!.lod.matrix);
    if (this.hasRail) {
      if (this.standIn) this.view.frameOf(this.rsPos, this.rsFront, this.rsFrame);
      this.updateRail(d);
    }
    this.lit.instanceMatrix.needsUpdate = true;
    this.glow.instanceMatrix.needsUpdate = true;
    if (this.glow.instanceColor !== null) this.glow.instanceColor.needsUpdate = true;
    this.coils.instanceMatrix.needsUpdate = true;
    if (this.coils.instanceColor !== null) this.coils.instanceColor.needsUpdate = true;
  }

  private updateAssay(d: number, anchor: Matrix4): void {
    const w = TAU * 3;
    const zeta = 0.4;
    for (let k = 0; k < DECKS; k++) {
      if (this.pourOn[k] === 1) {
        this.pourT[k] = this.pourT[k]! + d;
        if (this.pourT[k]! > 12) this.pourOn[k] = 0; // missed sale: never sink forever
      }
      const on = this.pourOn[k] === 1;
      const target = on ? -0.015 : 0;
      const h = d * 0.5;
      for (let s = 0; s < 2; s++) {
        this.deckV[k] = this.deckV[k]! + (-w * w * (this.deckX[k]! - target) - 2 * zeta * w * this.deckV[k]!) * h;
        this.deckX[k] = this.deckX[k]! + this.deckV[k]! * h;
      }
      const bob = on ? 0.002 * Math.sin(TAU * 4 * this.pourT[k]!) : 0;
      const a = (k * Math.PI) / 2;
      this.pos.set(0.8 * Math.cos(a), 1.132 + this.deckX[k]! + bob, -0.8 * Math.sin(a));
      this.q.setFromAxisAngle(this.axisY, a);
      this.put(this.lit, this.deck0 + k, anchor, 0.46, 0.014, 0.82);
    }
    // Flip-digit flaps: two rows per readout face, 3 flips of 180 deg in 120 ms each.
    for (let j = 0; j < FLAPS; j++) {
      const t = this.flapT[j]! + d;
      this.flapT[j] = t;
      let ang = 0;
      if (t > 0 && t < 0.36) {
        const n = Math.floor(t / 0.12);
        ang = Math.PI * (n + smooth(t / 0.12 - n));
      }
      const face = j >> 1;
      const row = j & 1;
      const a = (face * Math.PI) / 2;
      const r = 0.665;
      this.pos.set(r * Math.cos(a), 2.7 + (row === 0 ? 0.07 : -0.07), -r * Math.sin(a));
      this.q.setFromAxisAngle(this.axisY, a);
      this.q2.setFromAxisAngle(this.axisZ, ang);
      this.q.multiply(this.q2);
      this.put(this.glow, this.flap0 + j, anchor, 0.012, 0.12, 0.8);
      const b = 0.35 + 0.65 * Math.abs(Math.cos(ang));
      this.glow.setColorAt(this.flap0 + j, this.col.setRGB(1.6 * b, 0.9 * b, 0.25 * b));
    }
  }

  private updateGate(g: GateState, d: number, anchor: Matrix4): void {
    g.boost = g.boost > d ? g.boost - d : 0;
    g.hold = g.hold > d ? g.hold - d : 0;
    const want = g.boost > 0 ? TAU : Math.PI / 2;
    g.spd += (want - g.spd) * (1 - Math.exp(-10 * d));
    g.ang = (g.ang + g.spd * d) % TAU;
    const openWant = g.hold > 0 ? 1 : 0;
    const step = d / 0.25;
    g.open = openWant > g.open ? Math.min(1, g.open + step) : Math.max(0, g.open - step);
    // Shutter slats in the ring bore (rotate about their long, sideways axis).
    const rot = 1.35 * smooth(g.open);
    for (let s = 0; s < GATE_SLATS; s++) {
      const dy = (s - 2) * 0.39;
      const chord = 2 * Math.sqrt(Math.max(0.01, 0.975 * 0.975 - dy * dy));
      this.pos.set(0, 1.25 + dy, 0);
      this.q.setFromAxisAngle(this.axisZ, rot);
      this.put(this.lit, g.slat0 + s, anchor, 0.03, 0.38, chord);
    }
    // Scanner heads on both ring faces.
    for (let h = 0; h < GATE_HEADS; h++) {
      const th = g.ang + (h & 3) * (Math.PI / 2);
      const x = h < 4 ? 0.14 : -0.14;
      this.pos.set(x, 1.25 + 1.09 * Math.cos(th), 1.09 * Math.sin(th));
      this.q.setFromAxisAngle(this.axisX, th);
      this.put(this.glow, g.head0 + h, anchor, 0.04, 0.12, 0.18);
    }
  }

  private updateRail(d: number): void {
    const ca = Math.cos(RAIL_ANGLE);
    const sa = Math.sin(RAIL_ANGLE);
    this.railT += d;
    const t = this.railT;
    // Breech recoil spring (4 Hz, zeta 0.35).
    const w = TAU * 4;
    this.recoilV += (-w * w * this.recoil - 2 * 0.35 * w * this.recoilV) * d;
    this.recoil += this.recoilV * d;
    if (this.recoil < -0.35) this.recoil = -0.35;
    if (this.rsNodes !== null) this.driveRailshot(this.rsNodes, d, t, ca, sa);
    else this.drawStandInRail(d, t, ca, sa);
  }

  /** Coil glow 0..1 for coil `i` with the cradle at `s` m along the rail (`after`: time into the charge hold). */
  private coilLevel(i: number, s: number, after: number, decay: number): number {
    const cs = 3 + (i * (RAIL_LEN - 6)) / (COILS - 1);
    let gl = this.coilGlow[i]! * decay;
    if (s >= cs && s <= RAIL_LEN + 2) gl = 1;
    if (i === 0 && after > 0 && after < RAIL_CHARGE_S) gl = Math.max(gl, 0.5 + 0.5 * Math.sin(TAU * 3 * after));
    this.coilGlow[i] = gl;
    return gl;
  }

  /**
   * Drives the boreal_railshot GLB parts (VM-10), each relative to its rest transform. Positions of the cradle, breech
   * and muzzle are rail-local (+X along the rail); the loader is in the launcher frame (+Y up). One cradle node: it
   * flies on past the muzzle until the reload starts (+3 s), then rises from the loader pit for the next shot.
   */
  private driveRailshot(n: RailshotNodes, d: number, t: number, ca: number, sa: number): void {
    // Cradle: launch along the rail, free flight, then the reload rise and the charge-hold shudder.
    let s = -1;
    if (t <= 1) s = 0.5 * RAIL_ACCEL * t * t;
    else if (t <= 1 + RAIL_FREE_S) s = RAIL_LEN + RAIL_ACCEL * (t - 1);
    this.railshotProgress = s >= 0 && s <= RAIL_LEN ? s / RAIL_LEN : 0;
    const after = t - RAIL_RELOAD_AT - RAIL_RELOAD_S;
    const c = n.cradle;
    let sledY = RAIL_BASE_Y; // cradle centre height above the foot (launcher frame), for the loader deck
    // The launched sled is a clone (`flight`) that keeps flying for the whole free flight, while the one real cradle
    // node hides until the next sled rises from the loader at +3 s; a single node cut the flight short at the reload.
    const f = n.flight;
    f.visible = s >= 0;
    if (s >= 0) f.position.set(c.px + s, c.py, c.pz);
    if (t < RAIL_RELOAD_AT && s >= 0) {
      c.node.visible = false;
      sledY = -1;
    } else {
      const u = t < RAIL_RELOAD_AT ? 0 : smooth((t - RAIL_RELOAD_AT) / RAIL_RELOAD_S);
      const shudder = after > 0 && after < RAIL_CHARGE_S ? 0.002 * Math.sin(TAU * 12 * after) : 0;
      // Launcher-frame offset from the rail origin, rotated into rail-local space.
      const dx = -shudder * sa;
      const dy = 0.2 + (RAIL_BASE_Y - 0.2) * u + shudder * ca - RAIL_BASE_Y;
      c.node.position.set(c.px + dx * ca + dy * sa, c.py - dx * sa + dy * ca, c.pz);
      c.node.visible = true;
      sledY = RAIL_BASE_Y + dy;
    }
    // Loader deck: under the rising sled, back down to the pit floor over 1.5 s after a launch.
    const l = n.loader;
    if (l !== null) {
      const deck = sledY < 0 ? 0.75 * (1 - smooth(t / 1.5)) : Math.min(0.75, Math.max(0, sledY - 0.22));
      l.node.position.set(l.px, l.py + deck, l.pz);
    }
    // Breech recoils along the rail (clamped so it stays out of the pad).
    const b = n.breech;
    b.node.position.set(b.px + Math.max(-0.25, this.recoil), b.py, b.pz);
    // Muzzle kick at rail exit (t = 1 s): pushes forward and swells, settles in 0.6 s.
    const k = t >= 1 && t < 1.6 ? (1 - (t - 1) / 0.6) ** 2 : 0;
    const m = n.muzzle;
    m.node.position.set(m.px + 0.12 * k, m.py, m.pz);
    m.node.scale.setScalar(m.s * (1 + 0.06 * k));
    // Coils light in sequence as the cradle passes (coil 0 pulses through the charge hold).
    const decay = Math.exp(-d / 0.6);
    for (let i = 0; i < COILS; i++) {
      const gl = this.coilLevel(i, s, after, decay);
      n.coils.setColorAt(i, this.col.setRGB(0.06 + 0.54 * gl, 0.3 + 2.1 * gl, 0.3 + 1.9 * gl));
    }
    if (n.coils.instanceColor !== null) n.coils.instanceColor.needsUpdate = true;
  }

  /** Procedural stand-in launcher (no Railshot GLB in the kit), drawn into the instanced meshes. */
  private drawStandInRail(d: number, t: number, ca: number, sa: number): void {
    const F = this.rsFrame;
    const r0 = this.rail0;
    // Beam
    this.q.setFromAxisAngle(this.axisZ, RAIL_ANGLE);
    this.pos.set(30 * ca + 0.5 * sa, RAIL_BASE_Y + 30 * sa - 0.5 * ca, 0);
    this.put(this.lit, r0, F, RAIL_LEN, 0.3, 0.5);
    // Legs
    this.q.identity();
    for (let k = 0; k < LEGS.length; k++) {
      const s = LEGS[k]!;
      const hgt = RAIL_BASE_Y + s * sa - 0.6;
      this.pos.set(s * ca, hgt * 0.5, 0);
      this.put(this.lit, r0 + 1 + k, F, 0.35, hgt, 0.35);
    }
    // Breech (recoils along the rail)
    this.q.setFromAxisAngle(this.axisZ, RAIL_ANGLE);
    const bs = -1.0 + this.recoil;
    this.pos.set(bs * ca, RAIL_BASE_Y + bs * sa, 0);
    this.put(this.lit, r0 + 1 + LEGS.length, F, 1.4, 1.5, 1.5);
    // Loader
    this.q.identity();
    this.pos.set(0, 0.3, 0);
    this.put(this.lit, r0 + 2 + LEGS.length, F, 1.8, 0.6, 1.4);
    // Flying sled
    let s = -1;
    if (t <= 1) s = 0.5 * RAIL_ACCEL * t * t;
    else if (t <= 1 + RAIL_FREE_S) s = RAIL_LEN + RAIL_ACCEL * (t - 1);
    this.railshotProgress = s >= 0 && s <= RAIL_LEN ? s / RAIL_LEN : 0;
    this.q.setFromAxisAngle(this.axisZ, RAIL_ANGLE);
    if (s >= 0) {
      this.pos.set(s * ca, RAIL_BASE_Y + s * sa, 0);
      this.put(this.lit, r0 + 3 + LEGS.length, F, 1.3, 0.42, 0.46);
    } else this.put(this.lit, r0 + 3 + LEGS.length, F, 0, 0, 0);
    // Loading sled: hidden from launch until the reload, rises from the loader, then a charge-hold shudder.
    if (t < RAIL_RELOAD_AT) this.put(this.lit, r0 + 4 + LEGS.length, F, 0, 0, 0);
    else {
      const u = smooth((t - RAIL_RELOAD_AT) / RAIL_RELOAD_S);
      const after = t - RAIL_RELOAD_AT - RAIL_RELOAD_S;
      const shudder = after > 0 && after < RAIL_CHARGE_S ? 0.002 * Math.sin(TAU * 12 * after) : 0;
      this.pos.set(-shudder * sa, 0.2 + (RAIL_BASE_Y - 0.2) * u + shudder * ca, 0);
      this.put(this.lit, r0 + 4 + LEGS.length, F, 1.3, 0.42, 0.46);
    }
    // Coils: light as the sled passes (and the first coil pulses through the charge hold), decay over 0.6 s.
    this.q2.setFromAxisAngle(this.axisY, Math.PI / 2);
    this.q.setFromAxisAngle(this.axisZ, RAIL_ANGLE).multiply(this.q2);
    const after = t - RAIL_RELOAD_AT - RAIL_RELOAD_S;
    const decay = Math.exp(-d / 0.6);
    for (let i = 0; i < COILS; i++) {
      const cs = 3 + (i * (RAIL_LEN - 6)) / (COILS - 1);
      const gl = this.coilLevel(i, s, after, decay);
      this.pos.set(cs * ca, RAIL_BASE_Y + cs * sa, 0);
      this.put(this.coils, this.coil0 + i, F, 0.75, 0.75, 0.75);
      this.coils.setColorAt(i, this.col.setRGB(0.06 + 0.54 * gl, 0.3 + 2.1 * gl, 0.3 + 1.9 * gl));
    }
  }

  dispose(): void {
    for (const off of this.offs) off();
    this.offs.length = 0;
    this.lit.removeFromParent();
    this.glow.removeFromParent();
    this.coils.removeFromParent();
    this.lit.dispose();
    this.glow.dispose();
    this.coils.dispose();
    if (this.rsNodes !== null) {
      // The coil geometry belongs to the kit (disposed with it); only the instance buffers are ours.
      this.rsNodes.coils.removeFromParent();
      this.rsNodes.coils.dispose();
    }
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
  }
}
