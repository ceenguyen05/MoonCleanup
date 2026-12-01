// Keeps a third-person camera out of the home base's walls, lintels and roofs (the sim's own shell, so what stops the
// player stops the camera). The eye slides along the line from the pivot (the player's head) toward where it wants to be.
//
// The allowed length is the minimum over the line of "distance so far + SOFTNESS x spare clearance", so it changes
// continuously while the view turns past a door jamb or a corner: the camera glides in before it would be hidden, never
// cuts. It is pulled in at once and eased back out (exactly placed under reduced motion). An open doorway stays open for
// the camera: a player standing in one sees the camera trail through the opening, not through the wall beside it.
//
// Allocation-free: typed scratch only, objects (not doubles) cross the calls.

import type { SimShell } from "@moon-cleanup/sim";

/** The eye keeps this far (m) from every surface (more than the near plane's corner). */
export const SHELL_CLEARANCE_M = 0.15;
/** Length gained per metre of spare clearance: full chase length again 0.25 m past a surface (a body stands 0.4 m off). */
const SOFTNESS = 14;
/** Sample spacing along the line (m), below the clearance so no surface is stepped over, and the most samples. */
const STEP_M = 0.12;
const MAX_SAMPLES = 64;
/** Ease-out rate (1/s) once the way back is clear. */
const RELEASE_RATE = 6;

export class ShellCameraClamp {
  shell: SimShell | null = null;
  /** How far (m) the eye is pulled in, and the resulting distance to the pivot. */
  readonly state = new Float64Array(2);
  private readonly p = new Float64Array(3);
  private readonly a = new Float64Array(3);
  private readonly b = new Float64Array(3);
  private readonly io = new Float64Array(4);

  reset(): void {
    this.state[0] = 0;
  }

  /** Distance (m) of the eye to the pivot after the last `apply`. */
  get length(): number {
    return this.state[1]!;
  }

  /** Moves `eye` (moon-centred m) toward `pivot` until nothing of the base is in between. */
  apply(pivot: Float64Array, eye: Float64Array, t: { readonly dt: number }, exact: boolean): void {
    const st = this.state;
    const dx = eye[0]! - pivot[0]!;
    const dy = eye[1]! - pivot[1]!;
    const dz = eye[2]! - pivot[2]!;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    st[1] = len;
    const shell = this.shell;
    if (shell === null || len < 1e-4) {
      st[0] = 0;
      return;
    }
    let free = len;
    if (shell.near(pivot) || shell.near(eye)) {
      const a = this.a;
      const b = this.b;
      const io = this.io;
      const p = this.p;
      p[0] = eye[0]!;
      p[1] = eye[1]!;
      p[2] = eye[2]!;
      shell.toLocal(pivot, a);
      shell.toLocal(p, b);
      let n = Math.ceil(len / STEP_M);
      if (n > MAX_SAMPLES) n = MAX_SAMPLES;
      let prev = SHELL_CLEARANCE_M;
      for (let i = 0; i <= n; i++) {
        const f = i / n;
        io[0] = a[0]! + (b[0]! - a[0]!) * f;
        io[1] = a[1]! + (b[1]! - a[1]!) * f;
        io[2] = a[2]! + (b[2]! - a[2]!) * f;
        shell.distance(io);
        const d = io[3]!;
        const s = len * f;
        if (d < SHELL_CLEARANCE_M) {
          // First blocked sample: stop where the clearance ran out.
          const hit = i === 0 ? 0 : s - ((SHELL_CLEARANCE_M - d) / (prev - d)) * (len / n);
          if (hit < free) free = hit;
          break;
        }
        const soft = s + SOFTNESS * (d - SHELL_CLEARANCE_M);
        if (soft < free) free = soft;
        prev = d;
      }
    }
    const need = len - free;
    if (exact || need >= st[0]!) st[0] = need;
    else {
      st[0] = st[0]! + (need - st[0]!) * (1 - Math.exp(-RELEASE_RATE * t.dt));
      if (st[0]! < 1e-4) st[0] = 0;
    }
    if (st[0]! > 0) {
      const k = st[0]! >= len ? 0 : 1 - st[0]! / len;
      eye[0] = pivot[0]! + dx * k;
      eye[1] = pivot[1]! + dy * k;
      eye[2] = pivot[2]! + dz * k;
      st[1] = len * k;
    }
  }
}
