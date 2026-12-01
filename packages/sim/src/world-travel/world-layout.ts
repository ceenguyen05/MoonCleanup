// Whole-Moon outpost layout for the room defaults (M2-W1-T02): sell points (Assay Counters, Receiving Gates) of all 4
// outposts and the compass outpost list, from game-data `WORLD_CONTENT.outposts`. Home outpost first, so the first
// Receiving Gate (Railshot origin) and compass index 0 stay at the home outpost as in the M1 Boreal stand-in.

import type { WorldContent } from "@moon-cleanup/game-data";
import type { SellPoint } from "../economy/selling";
import { frameLocalToUnit, frameOfLatLon } from "./geo";

/** Outposts in room order: home first, then outposts.json order. */
function homeFirst(content: WorldContent): WorldContent["outposts"] {
  const home = content.outposts.filter((o) => o.home);
  return [...home, ...content.outposts.filter((o) => !o.home)];
}

/** Assay Counters and Receiving Gates of every outpost, as unit directions. */
export function worldSellPoints(content: WorldContent, moonRadiusM: number): SellPoint[] {
  const out: SellPoint[] = [];
  const frame = new Float64Array(9);
  const p = new Float64Array(3);
  for (const o of homeFirst(content)) {
    frameOfLatLon(o.latDeg, o.lonDeg, frame);
    for (const s of o.services) {
      if (s.kind !== "assay_counter" && s.kind !== "receiving_gate") continue;
      frameLocalToUnit(frame, s.eastM, s.northM, moonRadiusM, p, 0);
      out.push({ kind: s.kind, x: p[0]!, y: p[1]!, z: p[2]! });
    }
  }
  return out;
}

/** Compass id of an outpost: `outpost.boreal` -> `Boreal`. */
export function compassIdOf(outpostId: string): string {
  const bare = outpostId.startsWith("outpost.") ? outpostId.slice("outpost.".length) : outpostId;
  return bare.length > 0 ? bare[0]!.toUpperCase() + bare.slice(1) : bare;
}

/** Compass outposts (pad-centre unit directions), home first. */
export function worldCompassOutposts(
  content: WorldContent,
): { readonly id: string; readonly x: number; readonly y: number; readonly z: number }[] {
  const frame = new Float64Array(9);
  return homeFirst(content).map((o) => {
    frameOfLatLon(o.latDeg, o.lonDeg, frame);
    return { id: compassIdOf(o.id), x: frame[0]!, y: frame[1]!, z: frame[2]! };
  });
}
