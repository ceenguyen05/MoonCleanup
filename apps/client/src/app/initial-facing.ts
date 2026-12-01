// Initial camera facing (client-side only): the sim spawns the avatar facing frame north, which in real flat Solo looks away
// from the outpost. Once the first pose and the station list are known, the live look yaw (not sim state, no hash impact)
// is turned once toward the Assay Counter (the Sweeper Rack when there is none). It runs only while the player has not looked
// around yet (yaw still exactly 0) and never again after it fired.

interface Dir {
  x: number;
  y: number;
  z: number;
}

export interface InitialFacingOptions {
  readonly stations: () => readonly {
    readonly kind: string;
    readonly x: number;
    readonly y: number;
    readonly z: number;
  }[];
  /** Avatar position (any scale) into `out`; false before the first pose. */
  readonly samplePos: (out: Dir) => boolean;
  /** `sphereBearingDeg`. */
  readonly bearing: (p: Readonly<Dir>, d: Readonly<Dir>) => number | null;
  /** Reads / writes the live look yaw in radians (frame north 0, + toward east). */
  readonly getYaw: () => number;
  readonly setYaw: (yawRad: number) => void;
}

// Moved to sim-host/sim-bearing.ts (M4-18: sim-host/survey-readout.ts may not import app code); re-exported here.
export { simHeadingBearingDeg } from "../sim-host/sim-bearing";

export class InitialFacing {
  private done = false;
  private readonly pos: Dir = { x: 0, y: 1, z: 0 };

  constructor(private readonly o: InitialFacingOptions) {}

  get applied(): boolean {
    return this.done;
  }

  pump(): void {
    if (this.done) return;
    const stations = this.o.stations();
    if (stations.length === 0) return;
    const p = this.pos;
    if (!this.o.samplePos(p)) return;
    const len = Math.hypot(p.x, p.y, p.z);
    if (!(len > 0)) return;
    p.x /= len;
    p.y /= len;
    p.z /= len;
    this.done = true;
    if (this.o.getYaw() !== 0) return; // the player already looked around
    const target = stations.find((s) => s.kind === "assay_counter") ?? stations.find((s) => s.kind === "sweeper_rack");
    if (target === undefined) return;
    const deg = this.o.bearing(p, target);
    if (deg === null) return;
    this.o.setYaw((deg * Math.PI) / 180);
  }
}
