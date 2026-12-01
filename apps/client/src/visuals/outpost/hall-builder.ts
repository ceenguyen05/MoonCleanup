// Vertex-baked geometry builder of CleanUp Crew HQ (hall.ts): flat-shaded quads, chamfered panels, boxes and tubes, each vertex
// carrying an albedo (`color`) and a baked light (`aLit`: rgb = light leaving the surface in display units, w = 1 on the
// hall's inside, 0 outside). One opaque Lambert draw then needs no lamps, textures or extra shadow casters.
//
// Hall frame: x = metres east, y = up from the pad at the Assay Counter, z = metres south.

import { BufferAttribute, BufferGeometry, Color, Vector3 } from "three/webgpu";

export type V3 = readonly [number, number, number];
/** Linear rgb albedo (or display rgb for emitters, which may exceed 1). */
export type Rgb = readonly [number, number, number];

/** Light arriving (as albedo multiplier) at a point with a normal; writes into `out`. */
export type BakeFn = (x: number, y: number, z: number, nx: number, ny: number, nz: number, out: Vector3) => void;

const scratchColor = new Color();
/** sRGB hex to linear rgb. */
export function rgb(hex: number): Rgb {
  scratchColor.setHex(hex);
  return [scratchColor.r, scratchColor.g, scratchColor.b];
}

/** A local frame: `at(t, y, d)` maps right / up / depth to hall coordinates. */
export interface Frame {
  at(t: number, y: number, d: number): V3;
}

/**
 * Frame of hall side `side` (0 = north, then clockwise, as `baseHallWalls`): t runs along the wall (clockwise), d = metres
 * from the centre along the outward normal. Half sides (0.5 = the north / north-east corner) are the corner directions.
 */
export function sideFrame(side: number): Frame {
  const a = (side * Math.PI) / 4;
  const s = Math.sin(a);
  const c = Math.cos(a);
  return { at: (t, y, d) => [s * d + c * t, y, -c * d + s * t] };
}

export class HallBuilder {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly col: number[] = [];
  private readonly lit: number[] = [];
  private readonly idx: number[] = [];
  private readonly tmp = new Vector3();
  private readonly u = new Vector3();
  private readonly v = new Vector3();
  /** Light and inside flag of the vertices that follow. */
  bake: BakeFn | null = null;
  inside: 0 | 1 = 0;

  get triangles(): number {
    return this.idx.length / 3;
  }

  private vertex(p: V3, n: Vector3, c: Rgb, emit: Rgb | null): number {
    const i = this.pos.length / 3;
    this.pos.push(p[0], p[1], p[2]);
    this.nor.push(n.x, n.y, n.z);
    if (emit) {
      this.col.push(0, 0, 0);
      this.lit.push(emit[0], emit[1], emit[2], this.inside);
    } else {
      this.col.push(c[0], c[1], c[2]);
      this.tmp.set(0, 0, 0);
      this.bake?.(p[0], p[1], p[2], n.x, n.y, n.z, this.tmp);
      this.lit.push(c[0] * this.tmp.x, c[1] * this.tmp.y, c[2] * this.tmp.z, this.inside);
    }
    return i;
  }

  /**
   * Quad a-b-c-d (a perimeter order), wound so its normal points along `toward`. `nu` x `nv` cells (a-b is u, a-d is v) so
   * the baked light follows large panels. `emit` makes it a light source instead (display rgb, may exceed 1).
   */
  quad(
    a: V3,
    b: V3,
    c: V3,
    d: V3,
    toward: V3,
    color: Rgb,
    emit: Rgb | null = null,
    nu = 1,
    nv = 1,
    cornerNormals?: readonly [V3, V3, V3, V3],
  ): void {
    this.u.set(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
    this.v.set(d[0] - b[0], d[1] - b[1], d[2] - b[2]);
    const n = new Vector3().crossVectors(this.u, this.v);
    if (n.lengthSq() < 1e-12) return;
    n.normalize();
    const flip = n.x * toward[0] + n.y * toward[1] + n.z * toward[2] < 0;
    if (flip) n.negate();
    const ids: number[] = [];
    for (let j = 0; j <= nv; j++)
      for (let i = 0; i <= nu; i++) {
        const s = i / nu;
        const t = j / nv;
        const wa = (1 - s) * (1 - t);
        const wb = s * (1 - t);
        const wc = s * t;
        const wd = (1 - s) * t;
        const p: V3 = [
          a[0] * wa + b[0] * wb + c[0] * wc + d[0] * wd,
          a[1] * wa + b[1] * wb + c[1] * wc + d[1] * wd,
          a[2] * wa + b[2] * wb + c[2] * wc + d[2] * wd,
        ];
        if (cornerNormals) {
          const [a, b, c, d] = cornerNormals;
          this.u
            .set(
              a[0] * wa + b[0] * wb + c[0] * wc + d[0] * wd,
              a[1] * wa + b[1] * wb + c[1] * wc + d[1] * wd,
              a[2] * wa + b[2] * wb + c[2] * wc + d[2] * wd,
            )
            .normalize();
        }
        ids.push(this.vertex(p, cornerNormals ? this.u : n, color, emit));
      }
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const p0 = ids[j * (nu + 1) + i]!;
        const p1 = ids[j * (nu + 1) + i + 1]!;
        const p2 = ids[(j + 1) * (nu + 1) + i + 1]!;
        const p3 = ids[(j + 1) * (nu + 1) + i]!;
        if (flip) this.idx.push(p0, p3, p2, p0, p2, p1);
        else this.idx.push(p0, p1, p2, p0, p2, p3);
      }
  }

  /** Wall-parallel rectangle of a frame at depth `d`, facing along `sign` x depth. */
  rect(
    f: Frame,
    t0: number,
    t1: number,
    y0: number,
    y1: number,
    d: number,
    sign: 1 | -1,
    color: Rgb,
    emit: Rgb | null = null,
    nu = 1,
    nv = 1,
  ): void {
    const a = f.at(t0, y0, d);
    const o = f.at(t0, y0, d + sign);
    const toward: V3 = [o[0] - a[0], o[1] - a[1], o[2] - a[2]];
    this.quad(a, f.at(t1, y0, d), f.at(t1, y1, d), f.at(t0, y1, d), toward, color, emit, nu, nv);
  }

  /** Box in a frame: t0..t1, y0..y1, d0..d1. `faces`: t T y Y d D (low / high of each axis); omit hidden ones. */
  box(
    f: Frame,
    t0: number,
    t1: number,
    y0: number,
    y1: number,
    d0: number,
    d1: number,
    color: Rgb,
    faces = "tTyYdD",
    emit: Rgb | null = null,
  ): void {
    const o = f.at(0, 0, 0);
    const dir = (t: number, y: number, d: number): V3 => {
      const p = f.at(t, y, d);
      return [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
    };
    const c = (t: 0 | 1, y: 0 | 1, d: 0 | 1): V3 => f.at(t ? t1 : t0, y ? y1 : y0, d ? d1 : d0);
    if (faces.includes("t")) this.quad(c(0, 0, 0), c(0, 1, 0), c(0, 1, 1), c(0, 0, 1), dir(-1, 0, 0), color, emit);
    if (faces.includes("T")) this.quad(c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1), dir(1, 0, 0), color, emit);
    if (faces.includes("y")) this.quad(c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1), dir(0, -1, 0), color, emit);
    if (faces.includes("Y")) this.quad(c(0, 1, 0), c(1, 1, 0), c(1, 1, 1), c(0, 1, 1), dir(0, 1, 0), color, emit);
    if (faces.includes("d")) this.quad(c(0, 0, 0), c(1, 0, 0), c(1, 1, 0), c(0, 1, 0), dir(0, 0, -1), color, emit);
    if (faces.includes("D")) this.quad(c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1), dir(0, 0, 1), color, emit);
  }

  /** Chamfered panel standing `h` proud of depth `d` (toward `sign`), chamfer `k`. */
  panel(
    f: Frame,
    t0: number,
    t1: number,
    y0: number,
    y1: number,
    d: number,
    sign: 1 | -1,
    h: number,
    k: number,
    color: Rgb,
    nu = 1,
    nv = 1,
  ): void {
    const e = d + sign * h;
    this.rect(f, t0 + k, t1 - k, y0 + k, y1 - k, e, sign, color, null, nu, nv);
    const out = f.at(0, 0, sign);
    const o = f.at(0, 0, 0);
    const toward: V3 = [out[0] - o[0], out[1] - o[1], out[2] - o[2]];
    const outer: V3[] = [f.at(t0, y0, d), f.at(t1, y0, d), f.at(t1, y1, d), f.at(t0, y1, d)];
    const inner: V3[] = [
      f.at(t0 + k, y0 + k, e),
      f.at(t1 - k, y0 + k, e),
      f.at(t1 - k, y1 - k, e),
      f.at(t0 + k, y1 - k, e),
    ];
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      this.quad(outer[i]!, outer[j]!, inner[j]!, inner[i]!, toward, color);
    }
  }

  /** Tube of `sides` faces between two points; `cap` closes the far end. */
  tube(a: V3, b: V3, ra: number, rb: number, color: Rgb, sides = 6, cap = false, emit: Rgb | null = null): void {
    const ax = new Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
    const steep = Math.abs(ax.y) > 0.9;
    const ux = new Vector3(steep ? 1 : 0, steep ? 0 : 1, 0).cross(ax).normalize();
    const vx = ax.clone().cross(ux);
    const p = (o: V3, r: number, i: number): V3 => {
      const th = (i / sides) * Math.PI * 2;
      const cu = Math.cos(th) * r;
      const cv = Math.sin(th) * r;
      return [o[0] + ux.x * cu + vx.x * cv, o[1] + ux.y * cu + vx.y * cv, o[2] + ux.z * cu + vx.z * cv];
    };
    for (let i = 0; i < sides; i++) {
      const th = ((i + 0.5) / sides) * Math.PI * 2;
      const cu = Math.cos(th);
      const cv = Math.sin(th);
      const toward: V3 = [ux.x * cu + vx.x * cv, ux.y * cu + vx.y * cv, ux.z * cu + vx.z * cv];
      const normal = (k: number): V3 => {
        const c = Math.cos((k * 2 * Math.PI) / sides),
          s = Math.sin((k * 2 * Math.PI) / sides);
        const taper = (ra - rb) / (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) || 1);
        return [
          ux.x * c + vx.x * s + ax.x * taper,
          ux.y * c + vx.y * s + ax.y * taper,
          ux.z * c + vx.z * s + ax.z * taper,
        ];
      };
      const n0 = normal(i),
        n1 = normal(i + 1);
      this.quad(
        p(a, ra, i),
        p(a, ra, i + 1),
        p(b, rb, i + 1),
        p(b, rb, i),
        toward,
        color,
        emit,
        1,
        1,
        sides >= 6 ? [n0, n1, n1, n0] : undefined,
      );
    }
    if (!cap) return;
    const top: V3 = [ax.x, ax.y, ax.z];
    for (let i = 1; i + 1 < sides; i += 2)
      this.quad(p(b, rb, 0), p(b, rb, i), p(b, rb, i + 1), p(b, rb, Math.min(i + 2, sides)), top, color, emit);
  }

  /** Ellipsoid band between the latitude fractions `from`..`to` (0 = bottom, 1 = top), coloured by `colorOf(normal)`. */
  ball(
    c: V3,
    rx: number,
    ry: number,
    rz: number,
    segs: number,
    rings: number,
    colorOf: (n: V3) => Rgb,
    from = 0,
    to = 1,
  ): void {
    const at = (i: number, j: number): V3 => {
      const phi = (from + ((to - from) * j) / rings - 0.5) * Math.PI;
      const th = (i / segs) * Math.PI * 2;
      return [Math.cos(phi) * Math.cos(th), Math.sin(phi), Math.cos(phi) * Math.sin(th)];
    };
    const w = (n: V3): V3 => [c[0] + n[0] * rx, c[1] + n[1] * ry, c[2] + n[2] * rz];
    for (let j = 0; j < rings; j++)
      for (let i = 0; i < segs; i++) {
        const n0 = at(i, j);
        const n2 = at(i + 1, j + 1);
        const m: V3 = [n0[0] + n2[0], n0[1] + n2[1], n0[2] + n2[2]];
        const n1 = at(i + 1, j),
          n3 = at(i, j + 1);
        const surface = (v: V3): V3 => [v[0] / rx, v[1] / ry, v[2] / rz];
        this.quad(w(n0), w(n1), w(n2), w(n3), m, colorOf(m), null, 1, 1, [
          surface(n0),
          surface(n1),
          surface(n2),
          surface(n3),
        ]);
      }
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute("normal", new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute("color", new BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute("aLit", new BufferAttribute(new Float32Array(this.lit), 4));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

/** Kinds of additive light geometry (w of `aGlow`). */
export const GLOW_CONST = 0;
/** Scaled by the night factor (light spilling out of the doorways). */
export const GLOW_NIGHT = 1;
/** Hologram: spins about the vehicle bay's axis. */
export const GLOW_SPIN = 2;

/** Additive, double-sided light geometry: position and `aGlow` (rgb, kind). */
export class GlowBuilder {
  private readonly pos: number[] = [];
  private readonly glow: number[] = [];
  private readonly idx: number[] = [];

  get triangles(): number {
    return this.idx.length / 3;
  }

  /** Quad with a colour per corner. */
  quad(p: readonly [V3, V3, V3, V3], c: readonly [Rgb, Rgb, Rgb, Rgb], kind: number): void {
    const i = this.pos.length / 3;
    for (let k = 0; k < 4; k++) {
      this.pos.push(...p[k]!);
      this.glow.push(...c[k]!, kind);
    }
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  flat(a: V3, b: V3, c: V3, d: V3, color: Rgb, kind: number): void {
    this.quad([a, b, c, d], [color, color, color, color], kind);
  }

  /** A glowing edge: two crossed ribbons of width `w`. */
  edge(a: V3, b: V3, w: number, color: Rgb, kind: number): void {
    const ax = new Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
    const steep = Math.abs(ax.y) > 0.9;
    const u = new Vector3(steep ? 1 : 0, steep ? 0 : 1, 0).cross(ax).normalize();
    const v = ax.clone().cross(u);
    for (const s of [u, v]) {
      const x = s.x * w * 0.5;
      const y = s.y * w * 0.5;
      const z = s.z * w * 0.5;
      this.flat(
        [a[0] - x, a[1] - y, a[2] - z],
        [a[0] + x, a[1] + y, a[2] + z],
        [b[0] + x, b[1] + y, b[2] + z],
        [b[0] - x, b[1] - y, b[2] - z],
        color,
        kind,
      );
    }
  }

  build(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute("aGlow", new BufferAttribute(new Float32Array(this.glow), 4));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}
