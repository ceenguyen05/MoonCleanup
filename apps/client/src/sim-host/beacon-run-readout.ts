// Beacon Run records read-out of the Solo worker: the local player's best per course and the room's best per course, read from
// the sim's `memberBeaconRunRecords(slot)` / `beaconRunRecords()`. Records only change when a run finishes, so the sim is read at
// most every `RESAMPLE_EVERY` calls (the progression sampler runs at the 10 Hz read-out cadence, so ~2 Hz) and the SAME object is
// returned until the (course, ticks) content changed. Returns undefined while there are no records at all.

import type { MoonRoomSim } from "@moon-cleanup/sim";
import type { BeaconRunReadout, BeaconRunTimeEntry } from "../ui/beacon-run/beacon-run-readout";

const RESAMPLE_EVERY = 5;

export class BeaconRunReadoutSampler {
  private cached: BeaconRunReadout | undefined = undefined;
  private lastKey = "";
  private calls = RESAMPLE_EVERY;

  reset(): void {
    this.cached = undefined;
    this.lastKey = "";
    this.calls = RESAMPLE_EVERY;
  }

  sample(sim: MoonRoomSim, slot: number): BeaconRunReadout | undefined {
    if (++this.calls < RESAMPLE_EVERY) return this.cached;
    this.calls = 0;
    const own: BeaconRunTimeEntry[] = [];
    for (const r of sim.memberBeaconRunRecords(slot).records) own.push([r.courseKey, r.bestTicks]);
    const room: BeaconRunTimeEntry[] = [];
    for (const r of sim.beaconRunRecords()) room.push([r.courseKey, r.bestTicks]);
    if (own.length === 0 && room.length === 0) {
      this.cached = undefined;
      this.lastKey = "";
      return undefined;
    }
    const key = `${own.map((e) => `${e[0]}:${e[1]}`).join(",")}|${room.map((e) => `${e[0]}:${e[1]}`).join(",")}`;
    if (key !== this.lastKey || this.cached === undefined) {
      this.lastKey = key;
      this.cached = { own, room };
    }
    return this.cached;
  }
}
