// Production overlays: the wireless power-radius ring and the regolith dust-fill mound. Both are small pooled meshes that
// follow integrator-supplied state (pure consumers). Ids that disappear from a frame's array are released to a free list; a
// new id acquires a pooled entry, so steady-state updates allocate nothing.
//
// Power-radius ring: a flat translucent disc, a crisp rim and a slow expanding wave, lying in the surface plane at the given
// point (`orient` = surface frame quaternion; local +Y is up). It does not follow terrain relief: a small `lift` and
// polygon offset keep it above the ground on the gentle slopes of a plot; it is hidden behind hills by depth test.
//
// Dust-fill mound: a truncated cone of regolith whose height scales with fill (hopper / buffer / stockpile readout), with a
// base rim; fill is eased for display only.

import {
  CircleGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  RingGeometry,
  type BufferGeometry,
} from "three/webgpu";

type Quat = { x: number; y: number; z: number; w: number };

const TAU = Math.PI * 2;
export const POWER_RING_COLOR_ON = 0x2fe0d0;
export const POWER_RING_COLOR_OFF = 0xffa840;

function hashId(id: number | string): number {
  if (typeof id === "number") return ((id * 2654435761) >>> 0) / 4294967296;
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

function setUpAxis(group: Group, x: number, y: number, z: number, orient: Quat | undefined, lift: number): void {
  if (orient === undefined) {
    group.position.set(x, y + lift, z);
    group.quaternion.set(0, 0, 0, 1);
    return;
  }
  group.quaternion.set(orient.x, orient.y, orient.z, orient.w);
  const ux = 2 * (orient.x * orient.y - orient.w * orient.z);
  const uy = 1 - 2 * (orient.x * orient.x + orient.z * orient.z);
  const uz = 2 * (orient.y * orient.z + orient.w * orient.x);
  group.position.set(x + ux * lift, y + uy * lift, z + uz * lift);
}

// ---- power radius -------------------------------------------------------------------------------------------------

/**
 * Integrator mapping (power node readout -> field):
 *   id       structure id of the node (power pole, generator, storage); a missing id releases its ring
 *   x,y,z    ground point under the node (power_anchor projected to the ground), world space
 *   orient   optional surface frame quaternion (preferred on the moon sphere)
 *   radius   PowerNodeComponent.radiusM, metres
 *   powered  grid has power (teal) vs. dead/isolated (amber)
 *   level01  optional grid load / charge 0..1 (modulates the wave brightness); default 1
 */
export interface PowerRingState {
  id: number | string;
  x: number;
  y: number;
  z: number;
  orient?: Quat | undefined;
  radius: number;
  powered: boolean;
  level01?: number | undefined;
}

interface RingEntry {
  id: number | string;
  seen: number;
  seed: number;
  node: Group;
  disc: Mesh;
  rim: Mesh;
  wave: Mesh;
  discMat: MeshBasicNodeMaterial;
  rimMat: MeshBasicNodeMaterial;
  waveMat: MeshBasicNodeMaterial;
  powered: boolean | null;
}

export class PowerRadiusRings {
  readonly group = new Group();
  /** Metres above the ground plane (default 0.12). */
  lift = 0.12;
  private readonly ringGeometry: BufferGeometry;
  private readonly discGeometry: BufferGeometry;
  private readonly byId = new Map<number | string, RingEntry>();
  private readonly active: RingEntry[] = [];
  private readonly free: RingEntry[] = [];
  private readonly all: RingEntry[] = [];
  private frame = 0;
  private time = 0;
  private disposed = false;

  constructor() {
    this.group.name = "power_radius_rings";
    this.ringGeometry = new RingGeometry(0.985, 1, 96, 1).rotateX(-Math.PI / 2);
    this.discGeometry = new CircleGeometry(1, 64).rotateX(-Math.PI / 2);
  }

  get activeCount(): number {
    return this.active.length;
  }

  update(states: ArrayLike<PowerRingState>, dtSeconds: number, count: number = states.length): void {
    if (this.disposed) return;
    this.time += dtSeconds > 0.1 ? 0.1 : dtSeconds > 0 ? dtSeconds : 0;
    this.frame++;
    for (let i = 0; i < count; i++) {
      const s = states[i];
      if (s === undefined) continue;
      let e = this.byId.get(s.id);
      if (e === undefined) e = this.acquire(s.id);
      e.seen = this.frame;
      this.apply(e, s);
    }
    for (let i = this.active.length - 1; i >= 0; i--) {
      const e = this.active[i];
      if (e !== undefined && e.seen !== this.frame) this.release(i, e);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const e of this.all) {
      e.node.removeFromParent();
      e.discMat.dispose();
      e.rimMat.dispose();
      e.waveMat.dispose();
    }
    this.all.length = 0;
    this.active.length = 0;
    this.free.length = 0;
    this.byId.clear();
    this.ringGeometry.dispose();
    this.discGeometry.dispose();
    this.group.removeFromParent();
  }

  private material(opacity: number): MeshBasicNodeMaterial {
    const m = new MeshBasicNodeMaterial({ color: POWER_RING_COLOR_ON, transparent: true, opacity, side: DoubleSide });
    m.depthWrite = false;
    m.polygonOffset = true;
    m.polygonOffsetFactor = -2;
    m.polygonOffsetUnits = -2;
    return m;
  }

  private acquire(id: number | string): RingEntry {
    let e = this.free.pop();
    if (e === undefined) {
      const node = new Group();
      node.name = "power_ring";
      const discMat = this.material(0.07);
      const rimMat = this.material(0.7);
      const waveMat = this.material(0.3);
      const disc = new Mesh(this.discGeometry, discMat);
      const rim = new Mesh(this.ringGeometry, rimMat);
      const wave = new Mesh(this.ringGeometry, waveMat);
      disc.renderOrder = 1;
      rim.renderOrder = 2;
      wave.renderOrder = 2;
      for (const m of [disc, rim, wave]) {
        m.frustumCulled = false;
        m.castShadow = false;
        m.receiveShadow = false;
        node.add(m);
      }
      e = { id, seen: 0, seed: 0, node, disc, rim, wave, discMat, rimMat, waveMat, powered: null };
      this.all.push(e);
    }
    e.id = id;
    e.seed = hashId(id);
    e.seen = 0;
    e.powered = null;
    e.node.visible = true;
    this.group.add(e.node);
    this.byId.set(id, e);
    this.active.push(e);
    return e;
  }

  private release(index: number, e: RingEntry): void {
    this.byId.delete(e.id);
    const last = this.active.pop();
    if (last !== undefined && last !== e) this.active[index] = last;
    e.node.visible = false;
    e.node.removeFromParent();
    this.free.push(e);
  }

  private apply(e: RingEntry, s: PowerRingState): void {
    setUpAxis(e.node, s.x, s.y, s.z, s.orient, this.lift);
    const r = s.radius > 0.1 ? s.radius : 0.1;
    e.disc.scale.set(r, 1, r);
    e.rim.scale.set(r, 1, r);
    if (e.powered !== s.powered) {
      e.powered = s.powered;
      const hex = s.powered ? POWER_RING_COLOR_ON : POWER_RING_COLOR_OFF;
      e.discMat.color.setHex(hex);
      e.rimMat.color.setHex(hex);
      e.waveMat.color.setHex(hex);
    }
    const level = s.level01 === undefined ? 1 : s.level01 < 0 ? 0 : s.level01 > 1 ? 1 : s.level01;
    const t = this.time;
    e.rimMat.opacity = s.powered
      ? 0.55 + 0.15 * Math.sin(t * 1.8 + e.seed * TAU)
      : 0.4 + 0.25 * (Math.sin(t * 5 + e.seed * TAU) > 0 ? 1 : 0);
    if (s.powered) {
      const w = (t * 0.28 + e.seed) % 1;
      e.wave.visible = true;
      e.wave.scale.set(r * w, 1, r * w);
      e.waveMat.opacity = 0.32 * (1 - w) * (0.4 + 0.6 * level);
    } else {
      e.wave.visible = false;
    }
  }
}

// ---- dust fill ----------------------------------------------------------------------------------------------------

/**
 * Integrator mapping (buffer readout -> field):
 *   id       owner id (structure id, hopper id); a missing id releases its mound
 *   x,y,z    base centre of the mound, world space
 *   orient   optional surface frame quaternion
 *   radius   base radius, metres
 *   height   mound height at fill 1, metres
 *   fill01   inputGrams / capacity, 0..1 (eased for display; the mound is hidden below 0.002)
 */
export interface DustFillState {
  id: number | string;
  x: number;
  y: number;
  z: number;
  orient?: Quat | undefined;
  radius: number;
  height: number;
  fill01: number;
}

interface MoundEntry {
  id: number | string;
  seen: number;
  node: Group;
  mound: Mesh;
  rim: Mesh;
  fill: number;
}

export class DustFillOverlay {
  readonly group = new Group();
  /** Metres above the supplied base point (default 0.02). */
  lift = 0.02;
  private readonly moundGeometry: BufferGeometry;
  private readonly rimGeometry: BufferGeometry;
  private readonly moundMaterial = new MeshStandardNodeMaterial({ color: 0xb4a894, roughness: 1, metalness: 0 });
  private readonly rimMaterial = new MeshBasicNodeMaterial({
    color: 0xe8d9b5,
    transparent: true,
    opacity: 0.45,
    side: DoubleSide,
  });
  private readonly byId = new Map<number | string, MoundEntry>();
  private readonly active: MoundEntry[] = [];
  private readonly free: MoundEntry[] = [];
  private readonly all: MoundEntry[] = [];
  private frame = 0;
  private disposed = false;

  constructor() {
    this.group.name = "dust_fill_overlay";
    this.moundGeometry = new CylinderGeometry(0.5, 1, 1, 24, 1, false).translate(0, 0.5, 0);
    this.rimGeometry = new RingGeometry(0.96, 1, 48, 1).rotateX(-Math.PI / 2);
    this.moundMaterial.transparent = true;
    this.moundMaterial.opacity = 0.7;
    this.moundMaterial.depthWrite = false;
    this.rimMaterial.depthWrite = false;
  }

  get activeCount(): number {
    return this.active.length;
  }

  update(states: ArrayLike<DustFillState>, dtSeconds: number, count: number = states.length): void {
    if (this.disposed) return;
    const dt = dtSeconds > 0.1 ? 0.1 : dtSeconds > 0 ? dtSeconds : 0;
    this.frame++;
    const k = Math.min(1, 6 * dt);
    for (let i = 0; i < count; i++) {
      const s = states[i];
      if (s === undefined) continue;
      let e = this.byId.get(s.id);
      if (e === undefined) {
        e = this.acquire(s.id);
        e.fill = s.fill01;
      }
      e.seen = this.frame;
      const target = s.fill01 < 0 ? 0 : s.fill01 > 1 ? 1 : s.fill01;
      e.fill += (target - e.fill) * k;
      setUpAxis(e.node, s.x, s.y, s.z, s.orient, this.lift);
      const shown = e.fill > 0.002;
      e.node.visible = shown;
      if (shown) {
        const r = s.radius > 0.05 ? s.radius : 0.05;
        // A low heap flattens toward the rim as it fills: radius grows from 70% to 100%.
        const rr = r * (0.7 + 0.3 * e.fill);
        e.mound.scale.set(rr, Math.max(0.01, s.height * e.fill), rr);
        e.rim.scale.set(r, 1, r);
      }
    }
    for (let i = this.active.length - 1; i >= 0; i--) {
      const e = this.active[i];
      if (e !== undefined && e.seen !== this.frame) this.release(i, e);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const e of this.all) e.node.removeFromParent();
    this.all.length = 0;
    this.active.length = 0;
    this.free.length = 0;
    this.byId.clear();
    this.moundGeometry.dispose();
    this.rimGeometry.dispose();
    this.moundMaterial.dispose();
    this.rimMaterial.dispose();
    this.group.removeFromParent();
  }

  private acquire(id: number | string): MoundEntry {
    let e = this.free.pop();
    if (e === undefined) {
      const node = new Group();
      node.name = "dust_fill";
      const mound = new Mesh(this.moundGeometry, this.moundMaterial);
      const rim = new Mesh(this.rimGeometry, this.rimMaterial);
      mound.castShadow = false;
      mound.receiveShadow = true;
      rim.frustumCulled = false;
      mound.frustumCulled = false;
      node.add(mound);
      node.add(rim);
      e = { id, seen: 0, node, mound, rim, fill: 0 };
      this.all.push(e);
    }
    e.id = id;
    e.seen = 0;
    this.group.add(e.node);
    this.byId.set(id, e);
    this.active.push(e);
    return e;
  }

  private release(index: number, e: MoundEntry): void {
    this.byId.delete(e.id);
    const last = this.active.pop();
    if (last !== undefined && last !== e) this.active[index] = last;
    e.node.visible = false;
    e.node.removeFromParent();
    this.free.push(e);
  }
}
