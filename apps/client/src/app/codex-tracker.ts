// Field Milestones and Codex tracker (M4-22, composition-root glue). Derives milestones and codex entries on the client from
// the local player's room events (the sim is untouched) and from the Holster slice (tools drawn count as filed). Events are
// rare and discrete: nothing runs per frame, so there is no solo frame cost. Progress persists in localStorage under its own
// key (the room save has no optional client field; no PROTOCOL_VERSION / SAVE_FORMAT_VERSION bump).

import { displayName } from "@moon-cleanup/game-data";
import type { RoomHost, RoomHostService, RoomSimEvent, UiStore, Unsubscribe } from "@moon-cleanup/shared";
import {
  CODEX_STORAGE_KEY,
  EMPTY_PROGRESS,
  applyEvent,
  parseProgress,
  see,
  serializeProgress,
  type CodexProgress,
  type Step,
} from "../ui/codex/codex-model";
import {
  ACHIEVEMENT_STORAGE_KEY,
  emptyTally,
  feedAchievementEvent,
  newlyReached,
  parseTally,
  serializeTally,
  type AchievementRule,
  type AchievementTally,
} from "./achievement-rules";
import { CODEX_STRINGS, formatCx } from "../ui/codex/codex-strings";
import type { CodexStore } from "../ui/codex/codex-store";

export interface CodexTrackerOptions {
  readonly store: Pick<UiStore, "getState"> & Partial<Pick<UiStore, "subscribe">>;
  readonly codex: CodexStore;
  readonly storage: Pick<Storage, "getItem" | "setItem"> | null;
  readonly wallMs?: () => number;
  readonly report?: (source: string, error: unknown) => void;
  /** Unlocks an achievement in the UI (`quiet` = restored from a past session: no DOT line). */
  readonly grantAchievement?: (achievementId: string, quiet: boolean) => void;
}

/** Home outpost and the standard-issue tool are filed quietly at the start (no toast for what you already have). */
const QUIET_IDS: ReadonlySet<string> = new Set(["tool.desk_duster", "outpost.boreal"]);

export class CodexTracker {
  private host: RoomHost | null = null;
  private offHost: Unsubscribe | null = null;
  private progress: CodexProgress;
  private readonly offStore: Unsubscribe | null;
  private holsterRef: unknown = null;
  private achRules: readonly AchievementRule[] = [];
  private tally: AchievementTally = emptyTally();
  private achSavedMs = 0;
  private readonly onEventFn = (event: RoomSimEvent): void => this.onEvent(event);

  constructor(private readonly options: CodexTrackerOptions) {
    let text: string | null = null;
    try {
      text = options.storage?.getItem(CODEX_STORAGE_KEY) ?? null;
    } catch (error) {
      options.report?.("codex load", error);
    }
    this.progress = text === null ? EMPTY_PROGRESS : parseProgress(text);
    let achText: string | null = null;
    try {
      achText = options.storage?.getItem(ACHIEVEMENT_STORAGE_KEY) ?? null;
    } catch (error) {
      options.report?.("achievement load", error);
    }
    this.tally = parseTally(achText);
    options.codex.setProgress(this.progress);
    this.offStore = options.store.subscribe?.(() => this.onStore()) ?? null;
  }

  follow(service: RoomHostService): Unsubscribe {
    this.bind(service.current);
    return service.onChange((host) => this.bind(host));
  }

  bind(host: RoomHost | null): void {
    if (host === this.host) return;
    this.offHost?.();
    this.offHost = null;
    this.host = host;
    if (host !== null) this.offHost = host.onEvent(this.onEventFn);
  }

  dispose(): void {
    this.offStore?.();
    this.bind(null);
  }

  get current(): CodexProgress {
    return this.progress;
  }

  private mySlot(): number {
    return this.host?.kind === "local" ? 0 : this.options.store.getState().shift.mySlot;
  }

  private now(): number {
    return (this.options.wallMs ?? Date.now)();
  }

  /**
   * Starts deriving the achievements the sim does not emit (game-data rules). Previously unlocked ones are re-granted
   * quietly (the UI list is per session); new ones are granted loudly through `options.grantAchievement`.
   */
  setAchievementRules(rules: readonly AchievementRule[]): void {
    this.achRules = rules;
    for (const id of this.tally.unlocked) this.options.grantAchievement?.(id, true);
  }

  private onEvent(event: RoomSimEvent): void {
    this.commit(applyEvent(this.progress, event, this.mySlot(), this.now()));
    if (this.achRules.length === 0) return;
    const changed = feedAchievementEvent(this.tally, event, this.mySlot());
    const reached = changed ? newlyReached(this.tally, this.achRules) : [];
    for (const id of reached) this.options.grantAchievement?.(id, false);
    const nowMs = this.now();
    if (reached.length > 0 || (changed && nowMs - this.achSavedMs > 5000)) {
      this.achSavedMs = nowMs;
      try {
        this.options.storage?.setItem(ACHIEVEMENT_STORAGE_KEY, serializeTally(this.tally));
      } catch (error) {
        this.options.report?.("achievement save", error);
      }
    }
  }

  /** Tools drawn from the Holster are filed (the starter tool arrives this way). */
  private onStore(): void {
    const holster = this.options.store.getState().holster;
    if (holster === this.holsterRef) return;
    this.holsterRef = holster;
    const unlocked: string[] = [];
    const discovered: string[] = [];
    let progress = this.progress;
    for (const slot of holster.slots) {
      if (slot.toolId === null || !slot.owned) continue;
      const next = see(progress, slot.toolId, this.now());
      if (next.progress === progress) continue;
      progress = next.progress;
      unlocked.push(...next.unlocked);
      discovered.push(...next.discovered);
    }
    if (progress !== this.progress) this.commit({ progress, unlocked, discovered });
  }

  private commit(step: Step): void {
    if (step.progress === this.progress) return;
    this.progress = step.progress;
    this.options.codex.setProgress(step.progress);
    try {
      this.options.storage?.setItem(CODEX_STORAGE_KEY, serializeProgress(step.progress));
    } catch (error) {
      this.options.report?.("codex save", error);
    }
    for (const id of step.unlocked) {
      const row = CODEX_STRINGS.milestones[id];
      if (row !== undefined)
        this.options.codex.notify(formatCx(CODEX_STRINGS.toastReached, { name: row[0] }), "ok", true);
    }
    if (step.unlocked.length === 0) {
      for (const id of step.discovered) {
        if (QUIET_IDS.has(id)) continue;
        this.options.codex.notify(formatCx(CODEX_STRINGS.toastFiled, { name: displayName(id) }), "info");
      }
    }
  }
}
