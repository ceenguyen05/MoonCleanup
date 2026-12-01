// Intents the Brightside Program UI raises. The UI never changes sim state: each call goes to the app, which sends it
// through RoomHost.sendIntent (`flight_plan_buy`, `refit_buy`, `grade_buy`, `work_front_tag`, `formation_set`,
// `remote_assay_pour`, `free_issue_claim`, `docket_accept`, `cert_buy`, `cert_equip`, `benefit_buy`, `monument_build`, `convoy_record`, `convoy_run`; see
// `app/progression-wiring.ts`). The defaults do nothing. `createProgressionPortHandle` is the late-bound delegate the UI
// module hands to the tree before the app has installed the real port.

import { createContext, useContext } from "react";
import type { FormationId } from "@moon-cleanup/shared";

export interface ProgressionIntentPort {
  readonly flightPlanBuy: (flightId: string) => void;
  readonly refitBuy: (vehicleId: number) => void;
  readonly gradeBuy: (structureId: number) => void;
  /** Flare Beacon index 0..11, or null to clear your tag. */
  readonly workFrontTag: (beaconIndex: number | null) => void;
  readonly formationSet: (formation: FormationId) => void;
  readonly remoteAssayPour: () => void;
  readonly freeIssueClaim: (issueId: string) => void;
  readonly docketAccept: (docketId: number) => void;
  readonly certBuy: (certId: string) => void;
  readonly certEquip: (certId: string, equip: boolean) => void;
  readonly benefitBuy: (benefitId: string) => void;
  /** Build the next Brightside Monument tier. */
  readonly monumentBuild: () => void;
  /** Carryall Convoy route recording for the Carryall you drive (`convoy_record`, vehicleId -1). */
  readonly convoyRecord: (action: "start" | "finish" | "clear") => void;
  /** Start / stop the nearest Carryall with a route shuttling it (`convoy_run`, vehicleId -1). */
  readonly convoyRun: (run: boolean) => void;
}

const noop = (): void => undefined;

export const NO_PROGRESSION_INTENTS: ProgressionIntentPort = {
  flightPlanBuy: noop,
  refitBuy: noop,
  gradeBuy: noop,
  workFrontTag: noop,
  formationSet: noop,
  remoteAssayPour: noop,
  freeIssueClaim: noop,
  docketAccept: noop,
  certBuy: noop,
  certEquip: noop,
  benefitBuy: noop,
  monumentBuild: noop,
  convoyRecord: noop,
  convoyRun: noop,
};

export const UiProgressionIntentsContext = createContext<ProgressionIntentPort>(NO_PROGRESSION_INTENTS);

export function useProgressionIntents(): ProgressionIntentPort {
  return useContext(UiProgressionIntentsContext);
}

export interface ProgressionPortHandle {
  readonly port: ProgressionIntentPort;
  /** Binds the real implementation (null unbinds). Calls before binding do nothing. */
  bind(impl: ProgressionIntentPort | null): void;
}

export function createProgressionPortHandle(): ProgressionPortHandle {
  let impl: ProgressionIntentPort | null = null;
  return {
    port: {
      flightPlanBuy: (id) => impl?.flightPlanBuy(id),
      refitBuy: (id) => impl?.refitBuy(id),
      gradeBuy: (id) => impl?.gradeBuy(id),
      workFrontTag: (i) => impl?.workFrontTag(i),
      formationSet: (f) => impl?.formationSet(f),
      remoteAssayPour: () => impl?.remoteAssayPour(),
      freeIssueClaim: (id) => impl?.freeIssueClaim(id),
      docketAccept: (id) => impl?.docketAccept(id),
      certBuy: (id) => impl?.certBuy(id),
      certEquip: (id, equip) => impl?.certEquip(id, equip),
      benefitBuy: (id) => impl?.benefitBuy(id),
      monumentBuild: () => impl?.monumentBuild(),
      convoyRecord: (a) => impl?.convoyRecord(a),
      convoyRun: (r) => impl?.convoyRun(r),
    },
    bind: (next) => {
      impl = next;
    },
  };
}
