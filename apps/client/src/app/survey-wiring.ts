// App wiring of the Survey Punch List feed: polls the current room host's `readouts.survey` at ~2 Hz while the Survey panel is
// open and hands changed feeds to `uiModule.setSurveyReadout`.
//
// - Solo: `HostReadouts.survey` is the worker's change-keyed feed (sim-host/survey-readout.ts); reading it is a field read.
// - Online: `OnlineReadouts.survey` builds the same rows from the dust mirror ledger and the predicted avatar on each read,
//   which is why the poll idles while the panel is closed (no per-frame cost, no cost at all outside the panel).
//
// Hosts without a `survey` read-out (neither of the above) leave the panel on its empty state.
//
// Survey Globe (M4-10): while the Globe view is on screen the same 2 Hz timer also runs the change-keyed
// `SurveyGlobeBuilder` (sim-host/survey-readout.ts) over `globeSource()` and hands changed feeds to `setGlobeReadout`.
// Closed panel or the Punch List view: the builder is never called (zero cost).

import type { RoomHost, RoomHostService, Unsubscribe } from "@moon-cleanup/shared";
import { EMPTY_SURVEY_READOUT, type SurveyReadout } from "../ui/survey/survey-model";
import type { GlobeReadout } from "../ui/survey/globe-model";
import { SurveyGlobeBuilder, type SurveyGlobeSource } from "../sim-host/survey-readout";

/** Poll rate while the panel is open. */
export const SURVEY_POLL_HZ = 2;

export interface SurveyWiringOptions {
  readonly roomHost: RoomHostService;
  /** `UiModule.setSurveyReadout`. */
  readonly setSurveyReadout: (readout: SurveyReadout) => void;
  /** True while the Survey panel is open (the feed is only polled then). */
  readonly isOpen: () => boolean;
  /** Survey Globe source for the current host, or null while unknown (no grid / game-data yet). */
  readonly globeSource?: () => SurveyGlobeSource | null;
  /** `surveyStore.setGlobeReadout`. */
  readonly setGlobeReadout?: (readout: GlobeReadout) => void;
  /** True while the Globe view is on screen (the Globe is only built then). */
  readonly globeVisible?: () => boolean;
  /** Test seam: timer functions (default: the global ones). */
  readonly setInterval?: (fn: () => void, ms: number) => unknown;
  readonly clearInterval?: (handle: unknown) => void;
}

interface SurveyReadoutsView {
  readonly survey?: SurveyReadout | undefined;
}

function viewOf(host: RoomHost | null): SurveyReadoutsView | null {
  if (host === null || !("readouts" in host)) return null;
  const r = (host as unknown as { readouts: unknown }).readouts;
  return typeof r === "object" && r !== null && "survey" in r ? (r as SurveyReadoutsView) : null;
}

export function installSurveyWiring(o: SurveyWiringOptions): Unsubscribe {
  const setTimer = o.setInterval ?? ((fn, ms) => globalThis.setInterval(fn, ms));
  const clearTimer = o.clearInterval ?? ((h) => globalThis.clearInterval(h as ReturnType<typeof setInterval>));
  let view: SurveyReadoutsView | null = null;
  let last: SurveyReadout | undefined = undefined;
  const globe = new SurveyGlobeBuilder();

  const pumpGlobe = (): void => {
    if (o.globeSource === undefined || o.setGlobeReadout === undefined || o.globeVisible?.() !== true) return;
    const src = o.globeSource();
    if (src === null) return;
    const next = globe.build(src);
    if (next !== null) o.setGlobeReadout(next);
  };

  const pump = (): void => {
    pumpGlobe();
    if (view === null || !o.isOpen()) return;
    const next = view.survey;
    if (next === undefined || next === last) return;
    last = next;
    o.setSurveyReadout(next);
  };

  const bind = (host: RoomHost | null): void => {
    const next = viewOf(host);
    if (next === view) return;
    view = next;
    // A new host (Clock Out, handoff) starts from an empty Punch List until its first feed.
    last = undefined;
    globe.reset();
    o.setSurveyReadout(EMPTY_SURVEY_READOUT);
    pump();
  };
  bind(o.roomHost.current);
  const offChange = o.roomHost.onChange(bind);
  const timer = setTimer(pump, 1000 / SURVEY_POLL_HZ);

  return () => {
    offChange();
    clearTimer(timer);
  };
}
