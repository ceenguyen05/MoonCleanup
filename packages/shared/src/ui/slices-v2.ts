// @contract ui/slices-v2 v2-draft (M2-W0-T02, additive)
// @consumers apps/client/src/ui (build menu, robots, machines, power, logistics, chat, votes, roles, travel, meta),
//   apps/client/src/{gameplay,net,sim-host} (writers), apps/client/src/app (store + reducer)
//
// v1.0 UI slices. Kept OUT of UiState for now: the client reducer switches over every `<slice>.set`, so merging
// them is done together with the reducer cases in M2-W0-T04 (add, migrate, remove). Until then a writer can hold
// `UiStateV2Slices` next to the store. Units follow ui/slices (integer `lm`, kg, 0..100 percentages).

import type { PlayerId, StructureId } from "../ids";
import type { ContractRole } from "../sim/shift-state";
import type { MachineState, StructureCategory } from "../sim/components-v2";
import type { BuildRejectReason, OutpostId, QuickChatPhraseId } from "../sim/intents-v2";

export const UI_BUILD_MODES = ["off", "place", "shift", "reclaim"] as const;
export type UiBuildMode = (typeof UI_BUILD_MODES)[number];

export interface UiBuildState {
  readonly mode: UiBuildMode;
  readonly tab: string | null;
  readonly pieceId: string | null;
  readonly finish: number;
  readonly rotStep: number;
  readonly ghostValid: boolean;
  readonly lastReject: BuildRejectReason | null;
  readonly structureCount: number;
  readonly structureCap: number;
}

export interface UiRoostEntry {
  readonly structureId: StructureId;
  readonly unitKindId: string;
  readonly state: string;
  readonly storeKg: number;
  readonly storeCapKg: number;
  readonly uplink: boolean;
}
export interface UiRobotsState {
  readonly roosts: readonly UiRoostEntry[];
  readonly roostsUsed: number;
  readonly roostsCap: number;
  readonly albatrossUsed: number;
  readonly albatrossCap: number;
  readonly selected: StructureId | null;
}

export interface UiMachineEntry {
  readonly structureId: StructureId;
  readonly pieceId: string;
  readonly state: MachineState;
  readonly progressPct: number;
  readonly powerPct: number;
  readonly enabled: boolean;
}
export interface UiMachinesState {
  readonly machines: readonly UiMachineEntry[];
  readonly selected: StructureId | null;
}

export interface UiPowerState {
  readonly productionKw: number;
  readonly demandKw: number;
  readonly storedKwh: number;
  readonly storageCapKwh: number;
  readonly satisfactionPct: number;
  readonly overlay: boolean;
}

export interface UiLogisticsState {
  readonly railItemsInFlight: number;
  /** Per rail item kind [puck, stack, bale]: items riding now / kg delivered this session. */
  readonly inFlightByKind?: readonly number[];
  readonly deliveredKgByKind?: readonly number[];
  readonly deliveredKgSession: number;
  readonly railshotKg: number;
  readonly railshotNextAtKg: number;
}

export interface UiChatLine {
  readonly id: number;
  readonly slot: number;
  readonly displayName: string;
  readonly phraseId: QuickChatPhraseId;
  readonly atMs: number;
}
export const UI_CHAT_HISTORY_MAX = 20;
export interface UiChatState {
  readonly lines: readonly UiChatLine[];
  readonly wheelOpen: boolean;
}

export interface UiActiveVote {
  readonly targetPlayerId: PlayerId;
  readonly targetName: string;
  readonly yes: number;
  readonly needed: number;
  readonly endsAtMs: number;
  readonly myVote: boolean | null;
}
export interface UiVoteState {
  readonly active: UiActiveVote | null;
}

export interface UiRolesState {
  readonly myRole: ContractRole;
  readonly tempCanBuild: boolean;
  readonly tempCanSpendShared: boolean;
  readonly tempCanDriveShared: boolean;
}

export interface UiTravelState {
  readonly visited: readonly OutpostId[];
  readonly atRelayPad: boolean;
  readonly teleportFeeLm: number;
  readonly globeOpen: boolean;
}

export interface UiMetaState {
  readonly contractFulfilled: boolean;
  readonly lockerItems: readonly string[];
  readonly structureCategories: readonly StructureCategory[];
  /** M2-W11 (additive, optional so existing writers keep compiling; absent = default). */
  readonly lockerEquipped?: string | null;
  /** Ending timeline phase for the Contract Fulfilled UI ("none" when idle; sim/meta-ending `EndingViewPhase`). */
  readonly endingPhase?: "none" | "pullback" | "salute" | "letter" | "credits" | "card";
  /** The first-view lock is off (hold B / Esc to skip works). */
  readonly endingSkippable?: boolean;
  readonly showcaseOpen?: boolean;
  readonly tenureLevel?: number;
  readonly tenureXp?: number;
  readonly commendations?: number;
}

export interface UiStateV2Slices {
  readonly build: UiBuildState;
  readonly robots: UiRobotsState;
  readonly machines: UiMachinesState;
  readonly power: UiPowerState;
  readonly logistics: UiLogisticsState;
  readonly chat: UiChatState;
  readonly vote: UiVoteState;
  readonly roles: UiRolesState;
  readonly travel: UiTravelState;
  readonly meta: UiMetaState;
}
export type UiV2SliceName = keyof UiStateV2Slices;
export const UI_V2_SLICE_NAMES = [
  "build",
  "robots",
  "machines",
  "power",
  "logistics",
  "chat",
  "vote",
  "roles",
  "travel",
  "meta",
] as const satisfies readonly UiV2SliceName[];

export type UiV2SetAction = {
  [K in UiV2SliceName]: { readonly type: `${K}.set`; readonly patch: Partial<UiStateV2Slices[K]> };
}[UiV2SliceName];

export const INITIAL_UI_V2_SLICES = {
  build: {
    mode: "off",
    tab: null,
    pieceId: null,
    finish: 0,
    rotStep: 0,
    ghostValid: false,
    lastReject: null,
    structureCount: 0,
    structureCap: 0,
  },
  robots: { roosts: [], roostsUsed: 0, roostsCap: 3, albatrossUsed: 0, albatrossCap: 0, selected: null },
  machines: { machines: [], selected: null },
  power: { productionKw: 0, demandKw: 0, storedKwh: 0, storageCapKwh: 0, satisfactionPct: 100, overlay: false },
  logistics: { railItemsInFlight: 0, deliveredKgSession: 0, railshotKg: 0, railshotNextAtKg: 2000 },
  chat: { lines: [], wheelOpen: false },
  vote: { active: null },
  roles: { myRole: "holder", tempCanBuild: false, tempCanSpendShared: false, tempCanDriveShared: false },
  travel: { visited: [], atRelayPad: false, teleportFeeLm: 0, globeOpen: false },
  meta: { contractFulfilled: false, lockerItems: [], structureCategories: [] },
} as const satisfies UiStateV2Slices;
