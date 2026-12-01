// Brightside Monument (custom progression, docs/design/custom-progression-m2.md 24.8): a purely cosmetic landmark west of
// the Assay Counter that grows one tier per `monument_build` (7 tiers, `monument.tier_built`). Procedural parts, drawn as
// five InstancedMesh draws (lit boxes, lit hex cylinders, glowing boxes / rings / spheres) in one anchored group; unbuilt
// parts sit at zero scale. A new tier rises piece by piece (stagger 0.14 s, 1.2 s overshoot ease, glow flash).
//
// Tier source (client only): `getTier()` (the Solo host's progression read-out, `readouts.progression.state.monumentTier`,
// polled in `update`; null when the host has none) and the event bus (`monument.tier_built`, `progression.state_changed`
// for hosts without a read-out). The first tier seen snaps with no animation (loaded saves); only a +1 step animates.
//
// Pure consumer; never touches sim state. Allocation-free per frame (scratch math objects reused).

import {
  BoxGeometry,
  Color,
  CylinderGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  type BufferGeometry,
  type Camera,
} from "three/webgpu";
import type { EventBus, Unsubscribe } from "@moon-cleanup/shared";
import type { OutpostPoint, OutpostView } from "./view";

export const MONUMENT_TIERS = 7;
/** Metres from the Assay Counter along its east / south tangents (outside the 15 m gate ring, off the spawn diagonal). */
export const MONUMENT_EAST_M = -22;
export const MONUMENT_SOUTH_M = 20;
/** Hidden beyond this distance (m) from the camera. */
const FAR_M = 700;
const STAGGER_S = 0.14;
const RISE_S = 1.2;

type Kind = "box" | "cyl" | "gbox" | "ring" | "orb";

interface Part {
  readonly tier: number;
  readonly kind: Kind;
  /** Bottom (box / cyl) or centre (ring / orb) height. */
  readonly y: number;
  readonly x?: number;
  readonly z?: number;
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  /** Yaw (rad); rings: yaw 90 deg faces the ring plane to the front. */
  readonly ry?: number;
  /** Rings only: lies flat on the ground (normal up). */
  readonly flat?: boolean;
  readonly color: number;
  /** Glow parts: HDR multiplier on `color`. */
  readonly glow?: number;
  /** Orbiting bead (ring bead index 0..7) of the tier-6 sun ring. */
  readonly bead?: number;
}

const STONE = 0xbdb7aa;
const STONE_DARK = 0x8d8a84;
const BRASS = 0xd9b45a;
const TEAL = 0x2ec9c0;
const SUN = 0xffc766;
const BEADS = 8;
const RING_Y = 9.1;
const RING_R = 1.7;

function buildParts(): Part[] {
  const p: Part[] = [];
  // Tier 1: two stepped hex plinths.
  p.push({ tier: 1, kind: "cyl", y: 0, sx: 5.2, sy: 0.4, sz: 5.2, color: STONE_DARK });
  p.push({ tier: 1, kind: "cyl", y: 0.4, sx: 4.2, sy: 0.3, sz: 4.2, color: STONE });
  // Tier 2: four corner lamp posts with glowing caps.
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    const x = Math.cos(a) * 3.5;
    const z = Math.sin(a) * 3.5;
    p.push({ tier: 2, kind: "box", y: 0.7, x, z, sx: 0.22, sy: 1.5, sz: 0.22, ry: -a, color: STONE_DARK });
    p.push({ tier: 2, kind: "gbox", y: 2.2, x, z, sx: 0.38, sy: 0.3, sz: 0.38, ry: -a, color: TEAL, glow: 1.5 });
  }
  // Tier 3: pedestal with a brass collar.
  p.push({ tier: 3, kind: "box", y: 0.7, sx: 2.4, sy: 1.2, sz: 2.4, color: STONE });
  p.push({ tier: 3, kind: "box", y: 1.9, sx: 2.6, sy: 0.18, sz: 2.6, color: BRASS });
  // Tier 4: lower obelisk with a glowing band.
  p.push({ tier: 4, kind: "box", y: 2.08, sx: 1.5, sy: 2.9, sz: 1.5, color: STONE });
  p.push({ tier: 4, kind: "gbox", y: 3.4, sx: 1.56, sy: 0.14, sz: 1.56, color: TEAL, glow: 1.3 });
  // Tier 5: upper obelisk, turned 45 degrees, with a band.
  p.push({ tier: 5, kind: "box", y: 4.98, sx: 1.0, sy: 2.6, sz: 1.0, ry: Math.PI / 4, color: STONE });
  p.push({ tier: 5, kind: "gbox", y: 6.2, sx: 1.06, sy: 0.12, sz: 1.06, ry: Math.PI / 4, color: TEAL, glow: 1.3 });
  // Tier 6: neck, brass sun ring and eight orbiting beads.
  p.push({ tier: 6, kind: "box", y: 7.58, sx: 0.4, sy: 0.9, sz: 0.4, ry: Math.PI / 4, color: BRASS });
  p.push({
    tier: 6,
    kind: "ring",
    y: RING_Y,
    sx: RING_R,
    sy: RING_R,
    sz: RING_R,
    ry: Math.PI / 2,
    color: BRASS,
    glow: 0.9,
  });
  for (let i = 0; i < BEADS; i++) {
    p.push({ tier: 6, kind: "orb", y: RING_Y, sx: 0.16, sy: 0.16, sz: 0.16, color: SUN, glow: 2.2, bead: i });
  }
  // Tier 7: the Brightside beacon (core, spire, ground halo).
  p.push({ tier: 7, kind: "orb", y: RING_Y, sx: 0.55, sy: 0.55, sz: 0.55, color: SUN, glow: 3.0 });
  p.push({ tier: 7, kind: "gbox", y: RING_Y + 0.5, sx: 0.1, sy: 3.4, sz: 0.1, color: SUN, glow: 2.4 });
  p.push({ tier: 7, kind: "ring", y: 0.72, sx: 4.6, sy: 4.6, sz: 4.6, flat: true, color: SUN, glow: 1.4 });
  return p;
}

/** Regolith puff pool shown when a tier is built (group-local space, +Y up). */
const PUFFS = 24;
const PUFF_LIFE_S = 1.9;
const PUFF_RING_M = 2.8;
const PUFF_COLOR = 0xa8a398;

const clamp01 = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x);
/** Ease out with a small overshoot. */
function easeOutBack(t: number): number {
  const c1 = 1.4;
  const c3 = c1 + 1;
  const u = t - 1;
  return 1 + c3 * u * u * u + c1 * u * u;
}

export class MonumentView {
  readonly group = new Group();
  /** Tier currently shown (target; pieces may still be rising). */
  tier = 0;
  private known = false;
  private readonly parts: readonly Part[];
  private readonly partTier: Uint8Array;
  private readonly partSlot: Int32Array;
  private readonly partDelay: Float32Array;
  /** Per part build progress 0..1 (set to 1 for built tiers, driven by `clock` for the rising tier). */
  private readonly progress: Float32Array;
  private readonly meshes: Record<Kind, InstancedMesh>;
  private readonly offs: Unsubscribe[] = [];
  private readonly geos: BufferGeometry[] = [];
  private readonly mats: { dispose(): void }[] = [];
  private readonly position = new Float64Array(3);
  private readonly front = new Float64Array(3);
  private readonly frame = new Matrix4();
  private readonly local = new Matrix4();
  private readonly pos = new Vector3();
  private readonly scl = new Vector3();
  private readonly cam = new Vector3();
  private readonly q = new Quaternion();
  private readonly col = new Color();
  private readonly axisY = new Vector3(0, 1, 0);
  private riseTier = 0;
  private clock = 0;
  private time = 0;
  private dirty = true;
  private lastPolled = -1;
  private readonly axisX = new Vector3(1, 0, 0);
  private readonly hasAnchor: boolean;
  private readonly puffMesh: InstancedMesh;
  private readonly puffPos = new Float32Array(PUFFS * 3);
  private readonly puffVel = new Float32Array(PUFFS * 3);
  /** Seconds alive; negative = free slot. */
  private readonly puffAge = new Float32Array(PUFFS).fill(-1);
  private readonly puffSize = new Float32Array(PUFFS);
  private puffNext = 0;
  private puffLive = 0;
  private puffSeed = 0x2f6e2b1;

  constructor(
    private readonly view: OutpostView,
    points: readonly OutpostPoint[],
    radius: number,
    events: Pick<EventBus, "on">,
    private readonly getTier: () => number | null,
  ) {
    this.group.name = "Brightside Monument";
    this.group.matrixAutoUpdate = false;
    this.hasAnchor = anchorFromPoints(points, radius, this.position, this.front);
    const parts = buildParts();
    this.parts = parts;
    const n = parts.length;
    this.partTier = new Uint8Array(n);
    this.partSlot = new Int32Array(n);
    this.partDelay = new Float32Array(n);
    this.progress = new Float32Array(n);

    const counts: Record<Kind, number> = { box: 0, cyl: 0, gbox: 0, ring: 0, orb: 0 };
    const tierSeen = new Int32Array(MONUMENT_TIERS + 1);
    for (let i = 0; i < n; i++) {
      const part = parts[i]!;
      this.partTier[i] = part.tier;
      this.partSlot[i] = counts[part.kind]++;
      this.partDelay[i] = tierSeen[part.tier]!++ * STAGGER_S;
    }

    const box = new BoxGeometry(1, 1, 1);
    const cyl = new CylinderGeometry(1, 1, 1, 6);
    const ring = new TorusGeometry(1, 0.045, 6, 40);
    const orb = new SphereGeometry(1, 12, 8);
    this.geos.push(box, cyl, ring, orb);
    const lit = new MeshStandardNodeMaterial({ roughness: 0.62, metalness: 0.18 });
    const glow = new MeshBasicNodeMaterial();
    this.mats.push(lit, glow);
    const make = (
      kind: Kind,
      geo: BufferGeometry,
      mat: MeshStandardNodeMaterial | MeshBasicNodeMaterial,
      shadow: boolean,
    ): InstancedMesh => {
      const mesh = new InstancedMesh(geo, mat, Math.max(1, counts[kind]));
      mesh.name = `mc:monument-${kind}`;
      mesh.count = counts[kind];
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.castShadow = shadow;
      mesh.receiveShadow = shadow;
      this.group.add(mesh);
      return mesh;
    };
    this.meshes = {
      box: make("box", box, lit, true),
      cyl: make("cyl", cyl, lit, true),
      gbox: make("gbox", box, glow, false),
      ring: make("ring", ring, glow, false),
      orb: make("orb", orb, glow, false),
    };
    // Static colours; unbuilt parts start collapsed.
    for (let i = 0; i < n; i++) {
      const part = parts[i]!;
      const mesh = this.meshes[part.kind];
      mesh.setColorAt(this.partSlot[i]!, this.col.setHex(part.color));
      this.writeMatrix(i, 0, 0);
    }
    for (const kind of Object.keys(this.meshes) as Kind[]) {
      const mesh = this.meshes[kind];
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor !== null) mesh.instanceColor.needsUpdate = true;
    }
    // Puff pool: unlit translucent spheres, collapsed until a +1 tier is built.
    const puffGeo = new SphereGeometry(1, 8, 6);
    const puffMat = new MeshBasicNodeMaterial({ transparent: true, opacity: 0.42, depthWrite: false });
    this.geos.push(puffGeo);
    this.mats.push(puffMat);
    const puffs = new InstancedMesh(puffGeo, puffMat, PUFFS);
    puffs.name = "mc:monument-puffs";
    puffs.frustumCulled = false;
    puffs.matrixAutoUpdate = false;
    puffs.castShadow = false;
    puffs.receiveShadow = false;
    puffs.renderOrder = 2;
    this.local.makeScale(0, 0, 0);
    for (let i = 0; i < PUFFS; i++) {
      puffs.setMatrixAt(i, this.local);
      puffs.setColorAt(i, this.col.setHex(PUFF_COLOR));
    }
    puffs.instanceMatrix.needsUpdate = true;
    if (puffs.instanceColor !== null) puffs.instanceColor.needsUpdate = true;
    this.puffMesh = puffs;
    this.group.add(puffs);
    this.group.visible = false;
    view.root.add(this.group);

    this.offs.push(
      events.on("monument.tier_built", (e) => this.setTier(e.tier, true)),
      events.on("progression.state_changed", (e) => this.setTier(e.state.monumentTier, true)),
    );
  }

  /** Sets the tier. Only a +1 step on an already-known tier animates (the rest snaps). */
  setTier(next: number, animate: boolean): void {
    const t = next < 0 ? 0 : next > MONUMENT_TIERS ? MONUMENT_TIERS : Math.floor(next);
    if (t === this.tier && this.known) return;
    const step = this.known && animate && t === this.tier + 1;
    this.known = true;
    this.tier = t;
    this.riseTier = step ? t : 0;
    this.clock = 0;
    if (step) this.emitPuffs();
    for (let i = 0; i < this.parts.length; i++) {
      const pt = this.partTier[i]!;
      this.progress[i] = pt <= t && !(step && pt === t) ? 1 : 0;
    }
    this.dirty = true;
  }

  /** Call after `OutpostView.update`. */
  update(dt: number, camera: Camera): void {
    const d = dt > 0 ? (dt > 0.05 ? 0.05 : dt) : 0;
    // The read-out lags the events by up to 100 ms: apply it on change only, so it cannot undo a just-built tier.
    const polled = this.getTier();
    if (polled !== null && polled !== this.lastPolled) {
      this.lastPolled = polled;
      this.setTier(polled, true);
    }
    if (!this.hasAnchor || this.tier === 0) {
      this.group.visible = false;
      return;
    }
    this.time += d;
    this.view.frameOf(this.position, this.front, this.frame);
    this.group.matrix.copy(this.frame);
    this.group.matrixWorldNeedsUpdate = true;
    camera.getWorldPosition(this.cam);
    this.view.root.worldToLocal(this.cam);
    const e = this.frame.elements;
    const dx = this.cam.x - e[12]!;
    const dy = this.cam.y - e[13]!;
    const dz = this.cam.z - e[14]!;
    this.group.visible = dx * dx + dy * dy + dz * dz < FAR_M * FAR_M;
    if (!this.group.visible) return;

    const rising = this.riseTier > 0;
    if (rising) {
      this.clock += d;
      let done = true;
      for (let i = 0; i < this.parts.length; i++) {
        if (this.partTier[i] !== this.riseTier) continue;
        const p = clamp01((this.clock - this.partDelay[i]!) / RISE_S);
        this.progress[i] = p;
        if (p < 1) done = false;
      }
      if (done) this.riseTier = 0;
      this.dirty = true;
    }
    const animated = this.tier >= 6;
    if (this.dirty || animated) {
      for (let i = 0; i < this.parts.length; i++) {
        const prog = this.progress[i]!;
        if (!this.dirty && this.parts[i]!.bead === undefined) continue;
        this.writeMatrix(i, prog, this.time);
      }
      for (const kind of ["box", "cyl", "gbox", "ring", "orb"] as const)
        this.meshes[kind].instanceMatrix.needsUpdate = true;
    }
    // Glow: idle pulse on built tiers, a flash on the rising tier.
    const pulse = 1 + 0.18 * Math.sin(this.time * 2.1);
    for (const kind of ["gbox", "ring", "orb"] as const) {
      const mesh = this.meshes[kind];
      for (let i = 0; i < this.parts.length; i++) {
        const part = this.parts[i]!;
        if (part.kind !== kind) continue;
        const flash = this.riseTier === part.tier ? 1 + 4 * (1 - this.progress[i]!) * (1 - this.progress[i]!) : 1;
        const k = (part.glow ?? 1) * pulse * flash;
        this.col.setHex(part.color).multiplyScalar(k);
        mesh.setColorAt(this.partSlot[i]!, this.col);
      }
      if (mesh.instanceColor !== null) mesh.instanceColor.needsUpdate = true;
    }
    this.dirty = false;
    this.updatePuffs(d);
  }

  private puffRand(): number {
    // xorshift32: deterministic, allocation-free.
    let s = this.puffSeed;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.puffSeed = s;
    return (s >>> 0) / 4294967296;
  }

  /** A ring of regolith puffs kicked outward from the monument base (recycles the oldest slots). */
  private emitPuffs(): void {
    const count = 16;
    for (let n = 0; n < count; n++) {
      const i = this.puffNext;
      this.puffNext = (i + 1) % PUFFS;
      const a = ((n + this.puffRand() * 0.8) / count) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const speed = 1.4 + this.puffRand() * 1.6;
      const k = i * 3;
      this.puffPos[k] = ca * PUFF_RING_M;
      this.puffPos[k + 1] = 0.35 + this.puffRand() * 0.2;
      this.puffPos[k + 2] = sa * PUFF_RING_M;
      this.puffVel[k] = ca * speed;
      this.puffVel[k + 1] = 0.25 + this.puffRand() * 0.45;
      this.puffVel[k + 2] = sa * speed;
      this.puffSize[i] = 0.5 + this.puffRand() * 0.5;
      this.puffAge[i] = 0;
    }
    this.puffLive = PUFFS;
  }

  private updatePuffs(dt: number): void {
    if (this.puffLive === 0) return;
    const drag = Math.max(0, 1 - 1.6 * dt);
    let live = 0;
    for (let i = 0; i < PUFFS; i++) {
      const age = this.puffAge[i]!;
      if (age < 0) continue;
      const k = i * 3;
      const next = age + dt;
      if (next >= PUFF_LIFE_S) {
        this.puffAge[i] = -1;
        this.local.makeScale(0, 0, 0);
        this.puffMesh.setMatrixAt(i, this.local);
        continue;
      }
      live++;
      this.puffAge[i] = next;
      this.puffVel[k] = this.puffVel[k]! * drag;
      this.puffVel[k + 1] = this.puffVel[k + 1]! * drag;
      this.puffVel[k + 2] = this.puffVel[k + 2]! * drag;
      this.puffPos[k] = this.puffPos[k]! + this.puffVel[k]! * dt;
      this.puffPos[k + 1] = this.puffPos[k + 1]! + this.puffVel[k + 1]! * dt;
      this.puffPos[k + 2] = this.puffPos[k + 2]! + this.puffVel[k + 2]! * dt;
      const u = next / PUFF_LIFE_S;
      const fade = u < 0.55 ? 1 : 1 - (u - 0.55) / 0.45;
      const s = this.puffSize[i]! * (0.5 + 1.3 * Math.sqrt(u)) * fade;
      this.pos.set(this.puffPos[k]!, this.puffPos[k + 1]!, this.puffPos[k + 2]!);
      this.scl.set(s, s * 0.7, s);
      this.q.identity();
      this.local.compose(this.pos, this.q, this.scl);
      this.puffMesh.setMatrixAt(i, this.local);
    }
    this.puffLive = live;
    this.puffMesh.instanceMatrix.needsUpdate = true;
  }

  /** Writes the instance matrix of part `i` at build progress `prog` (0 collapsed, 1 built) and clock `time`. */
  private writeMatrix(i: number, prog: number, time: number): void {
    const part = this.parts[i]!;
    const mesh = this.meshes[part.kind];
    if (prog <= 0) {
      this.local.makeScale(0, 0, 0);
      mesh.setMatrixAt(this.partSlot[i]!, this.local);
      return;
    }
    const s = prog >= 1 ? 1 : easeOutBack(prog);
    const grounded = part.kind === "box" || part.kind === "cyl" || part.kind === "gbox";
    let px = part.x ?? 0;
    let pz = part.z ?? 0;
    let py = part.y;
    if (part.bead !== undefined) {
      const a = time * 0.9 + (part.bead * Math.PI * 2) / BEADS;
      // Ring plane faces the front (+X): beads orbit in the local Y-Z plane.
      py = RING_Y + Math.sin(a) * RING_R;
      pz = Math.cos(a) * RING_R;
      px = 0;
    }
    if (grounded) {
      // Rises from the ground, growing upward.
      this.scl.set(part.sx * (0.6 + 0.4 * s), part.sy * s, part.sz * (0.6 + 0.4 * s));
      py += (part.sy * s) / 2;
    } else {
      this.scl.set(part.sx * s, part.sy * s, part.sz * s);
      py -= (1 - Math.min(1, s)) * 1.2;
    }
    this.pos.set(px, py, pz);
    if (part.flat === true) this.q.setFromAxisAngle(this.axisX, -Math.PI / 2);
    else this.q.setFromAxisAngle(this.axisY, part.ry ?? 0);
    this.local.compose(this.pos, this.q, this.scl);
    mesh.setMatrixAt(this.partSlot[i]!, this.local);
  }

  dispose(): void {
    for (const off of this.offs) off();
    this.offs.length = 0;
    this.group.removeFromParent();
    for (const kind of Object.keys(this.meshes) as Kind[]) this.meshes[kind].dispose();
    this.puffMesh.dispose();
    this.group.clear();
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
  }
}

/** Moon-centred anchor (radius sphere position) and tangent front of the monument; false without an Assay Counter. */
function anchorFromPoints(
  points: readonly OutpostPoint[],
  radius: number,
  position: Float64Array,
  front: Float64Array,
): boolean {
  const counter = points.find((point) => point.kind === "assay_counter");
  if (!counter) return false;
  const centre = new Vector3(counter.x, counter.y, counter.z).normalize();
  // Same tangent frame as `outpostLayout`: east = +x projected onto the tangent plane, south = east x up.
  const east = new Vector3(1, 0, 0).addScaledVector(centre, -centre.x).normalize();
  const south = east.clone().cross(centre).normalize();
  const at = centre
    .clone()
    .multiplyScalar(radius)
    .addScaledVector(east, MONUMENT_EAST_M)
    .addScaledVector(south, MONUMENT_SOUTH_M)
    .normalize()
    .multiplyScalar(radius);
  // Front toward the Assay Counter (the compound), so the sun ring faces the outpost.
  const toward = centre.clone().multiplyScalar(radius).sub(at).normalize();
  position.set(at.toArray());
  front.set(toward.toArray());
  return true;
}
