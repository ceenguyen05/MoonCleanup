// App wiring of the Beacon Run UI (M3-W1-T04): binds the late-bound intent port to RoomHost.sendIntent
// (`beacon_run_start` with the optional `course`, `beacon_run_cancel`), feeds the Beacon Run store from the room host's
// `beacon_run.*` / `meta.refused` events (Solo worker and online hosts alike: both deliver sim events through `onEvent`), and
// runs the next-gate arrow feed (<= HUD_WRITE_HZ, only while a run is active; idle otherwise, no per-frame cost).
//
// Solo: the worker routes META_ENDING_INTENT_KINDS (includes both kinds) into the sim. Online: the meta intent family
// (`ONLINE_INTENT_ROUTES`) carries them; timing is server-side so the HUD timer is cosmetic until `beacon_run.finished`.

import {
  RequestIdSchema,
  type MetaEndingIntent,
  type RoomHost,
  type RoomHostService,
  type RoomSimEvent,
  type Unsubscribe,
} from "@moon-cleanup/shared";
import { applyBeaconRunEvent } from "../ui/beacon-run/beacon-run-events";
import type { BeaconRunPortHandle } from "../ui/beacon-run/beacon-run-intents";
import type { BeaconRunStore } from "../ui/beacon-run/beacon-run-store";
import { HUD_WRITE_HZ } from "./hud-rate";

interface Dir {
  x: number;
  y: number;
  z: number;
}

export interface BeaconRunArrowSource {
  /** Unit direction of Flare Beacon `index` into `out`; false when not placed or no read-out exists. */
  readonly beaconDir: (index: number, out: Dir) => boolean;
  /** Avatar position (any scale) into `out`; false before the first pose. */
  readonly samplePos: (out: Dir) => boolean;
  /** (unit position, unit direction) -> compass bearing degrees (0 = north, clockwise) or null. */
  readonly bearing: (p: Readonly<Dir>, d: Readonly<Dir>) => number | null;
  /** Current look heading in compass degrees (the compass strip's heading). */
  readonly headingDeg: () => number;
}

export interface BeaconRunWiringOptions {
  readonly roomHost: RoomHostService;
  readonly store: BeaconRunStore;
  readonly port: BeaconRunPortHandle;
  readonly newRequestId: () => string;
  /** The local player's slot (0 in Solo). */
  readonly ownSlot: () => number;
  /** Next-gate arrow inputs; absent = no arrow (the HUD still shows the next beacon number). */
  readonly arrow?: BeaconRunArrowSource;
}

export function installBeaconRunWiring(o: BeaconRunWiringOptions): Unsubscribe {
  const { store } = o;
  let host: RoomHost | null = null;
  let offEvent: Unsubscribe | null = null;

  const send = (intent: Record<string, unknown>): void => {
    const h = host;
    if (h === null || h.state !== "running") return;
    h.sendIntent({ ...intent, requestId: RequestIdSchema.parse(o.newRequestId()) } as unknown as MetaEndingIntent);
  };
  o.port.bind({
    start: (mode, fromBeacon, toBeacon) =>
      send({ kind: "beacon_run_start", fromBeacon, toBeacon, ...(mode === "leg" ? {} : { course: mode }) }),
    cancel: () => send({ kind: "beacon_run_cancel" }),
  });

  const onEvent = (event: RoomSimEvent): void => {
    store.setLocalSlot(o.ownSlot());
    applyBeaconRunEvent(store, event);
  };
  const bind = (next: RoomHost | null): void => {
    if (next === host) return;
    offEvent?.();
    offEvent = null;
    host = next;
    store.setLocalSlot(o.ownSlot());
    if (next !== null) {
      store.setSimHz(next.simTickHz);
      offEvent = next.onEvent(onEvent);
    }
  };
  bind(o.roomHost.current);
  const offChange = o.roomHost.onChange((h) => {
    // A new host (Clock Out, handoff) ends any run of the old one.
    if (store.getState().active !== null) store.runCancelled("disconnected");
    bind(h);
  });

  // ---- Next-gate arrow ----
  let timer: ReturnType<typeof setInterval> | null = null;
  const pos: Dir = { x: 0, y: 1, z: 0 };
  const dir: Dir = { x: 0, y: 1, z: 0 };
  const pump = (): void => {
    const arrow = o.arrow;
    const run = store.getState().active;
    if (arrow === undefined || run === null) return;
    const beacon = run.gates[run.nextGate];
    if (beacon === undefined || !arrow.beaconDir(beacon, dir) || !arrow.samplePos(pos)) {
      store.setArrow(null, 0);
      return;
    }
    const len = Math.hypot(pos.x, pos.y, pos.z) || 1;
    const unit = { x: pos.x / len, y: pos.y / len, z: pos.z / len };
    const deg = arrow.bearing(unit, dir);
    store.setArrow(deg, deg === null ? 0 : arrow.headingDeg());
  };
  const sync = (): void => {
    const running = store.getState().active !== null;
    if (running && timer === null && o.arrow !== undefined) {
      timer = setInterval(pump, 1000 / HUD_WRITE_HZ);
      pump();
    } else if (!running && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
  const offStore = store.subscribe(sync);
  sync();

  return () => {
    offStore();
    if (timer !== null) clearInterval(timer);
    offChange();
    offEvent?.();
    o.port.bind(null);
  };
}
