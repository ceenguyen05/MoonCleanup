// The 4 outposts of the whole Moon as the sim sees them (M2-W1-T02): pad centres, Relay Pads and the per-slot arrival
// ring, all unit directions from game-data `WORLD_CONTENT.outposts` (outposts.json) through the deterministic table
// trig of ./geo. Built once per room; read-only afterwards.

import { MAX_PLAYERS_PER_ROOM } from "@moon-cleanup/shared";
import type { WorldContent } from "@moon-cleanup/game-data";
import { TURN_UNITS, cosTurn, sinTurn } from "../math/trig";
import { chordSqTo, frameLocalToUnit, frameOfLatLon } from "./geo";

export class OutpostTable {
  readonly count: number;
  /** `outpost.<id>` in outposts.json order (bit k of the visited mask = outpost k). */
  readonly ids: readonly string[];
  /** Index of the home outpost (spawn, always visited). */
  readonly home: number;
  /** Pad centre unit directions, xyz triples. */
  readonly pad: Float64Array;
  /** Relay Pad unit directions, xyz triples (pad centre when an outpost has none). */
  readonly relayPad: Float64Array;
  /** Arrival unit directions: (outpost x MAX_PLAYERS_PER_ROOM + slot) xyz triples on the Relay Pad arrival ring. */
  readonly arrival: Float64Array;
  /** Pad radius per outpost, metres. */
  readonly padRadiusM: Float64Array;
  private readonly indexById = new Map<string, number>();

  constructor(content: WorldContent, moonRadiusM: number) {
    const list = content.outposts;
    const n = list.length;
    this.count = n;
    this.ids = Object.freeze(list.map((o) => o.id as string));
    const home = list.findIndex((o) => o.home);
    this.home = home < 0 ? 0 : home;
    this.pad = new Float64Array(3 * n);
    this.relayPad = new Float64Array(3 * n);
    this.arrival = new Float64Array(3 * n * MAX_PLAYERS_PER_ROOM);
    this.padRadiusM = new Float64Array(n);
    const frame = new Float64Array(9);
    const ring = content.travel.relayArrivalRingM;
    list.forEach((o, k) => {
      this.indexById.set(o.id, k);
      frameOfLatLon(o.latDeg, o.lonDeg, frame);
      this.pad[3 * k] = frame[0]!;
      this.pad[3 * k + 1] = frame[1]!;
      this.pad[3 * k + 2] = frame[2]!;
      this.padRadiusM[k] = o.padRadiusM;
      const relay = o.services.find((s) => s.kind === "relay_pad");
      const re = relay?.eastM ?? 0;
      const rn = relay?.northM ?? 0;
      frameLocalToUnit(frame, re, rn, moonRadiusM, this.relayPad, 3 * k);
      for (let s = 0; s < MAX_PLAYERS_PER_ROOM; s++) {
        const turn = (s * TURN_UNITS) / MAX_PLAYERS_PER_ROOM;
        frameLocalToUnit(
          frame,
          re + ring * cosTurn(turn),
          rn + ring * sinTurn(turn),
          moonRadiusM,
          this.arrival,
          3 * (k * MAX_PLAYERS_PER_ROOM + s),
        );
      }
    });
  }

  /** Index of `outpost.<id>`, or -1. */
  indexOf(id: string): number {
    return this.indexById.get(id) ?? -1;
  }

  /** Squared unit chord from a moon-centred point to outpost `k`'s pad centre. */
  padChordSq(k: number, x: number, y: number, z: number): number {
    return chordSqTo(x, y, z, this.pad, 3 * k);
  }

  /** Squared unit chord from a moon-centred point to outpost `k`'s Relay Pad. */
  relayChordSq(k: number, x: number, y: number, z: number): number {
    return chordSqTo(x, y, z, this.relayPad, 3 * k);
  }

  /** Nearest outpost of `mask` (bit k = outpost k) to a moon-centred point; ties go to the lower index. -1 if none. */
  nearestIn(mask: number, x: number, y: number, z: number): number {
    let best = -1;
    let bestD = Number.POSITIVE_INFINITY;
    for (let k = 0; k < this.count; k++) {
      if (((mask >>> k) & 1) === 0) continue;
      const d = this.padChordSq(k, x, y, z);
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    }
    return best;
  }
}
