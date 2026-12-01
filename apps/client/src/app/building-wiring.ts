// Assembly Gun controller of the composition root (M2-W8): while the Assembly Gun is the equipped tool it keeps the build
// selection (category, piece, thickness, finish, rotation, snap), sends the ghost `build_preview` request (the worker answers
// in the 10 Hz read-out), places on a primary-fire press (`build_place_at`), reclaims the aimed piece (Delete), feeds the
// Parts Catalog palette (`ui.setBuildReadout`, at most ~15 Hz) and the ghost / beam of the presenter, and turns refusals
// and refunds into notices. The sim stays authoritative: nothing here changes state except through intents.
//
// Keys (conflict-checked against every other handler): PageUp / PageDown rotate by 15 degrees, = cycles snap, Tab toggles
// palette browsing, Delete reclaims the piece under the aim, / picks the aimed piece up to Reposition it (click drops it,
// / again cancels), Backspace recolours the aimed piece with the selected finish, Shift+Delete twice (Incident Report) reverts
// every piece this player built. Click = place, the palette's exit button holsters (selects holster slot 0 = the first
// cleaning tool; `select_tool` slots are 0-based). Rotation steps are in the aimed plot's own frame (step 0 = plot
// north; the sim returns the snapped heading and the ghost draws that). Online play has no building read-outs yet: the
// controller stays inactive there.

import {
  INPUT_BUTTON_MASK,
  RequestIdSchema,
  type ControlIntent,
  type RoomHost,
  type RoomHostService,
  type RoomSimEvent,
  type UiStore,
  type Unsubscribe,
} from "@moon-cleanup/shared";
import type { GameData } from "@moon-cleanup/game-data";
import type { BuildIntentPort } from "../ui/building/building-intents";
import {
  deriveBuildCatalogue,
  splitPieceId,
  type BuildCategory,
  type BuildCategoryId,
  type BuildInvalidReason,
  type BuildPlacement,
  type BuildReadout,
  type BuildSnapMode,
  type CataloguePieceRow,
} from "../ui/building/building-model";
import {
  BLD_ID,
  BLD_PIECE,
  BLD_PRE_CODE,
  BLD_PRE_FLAGS,
  BLD_PRE_FX,
  BLD_PRE_FY,
  BLD_PRE_FZ,
  BLD_PRE_LEN,
  BLD_PRE_PRICE,
  BLD_PRE_SETTLE_S,
  BLD_PRE_X,
  BLD_PRE_Y,
  BLD_PRE_Z,
  BLD_PX,
  BLD_PY,
  BLD_PZ,
  BLD_STRUCT_STRIDE,
  BUILD_PLACE_AT_KIND,
  BUILD_PREVIEW_KIND,
  BUILD_RECLAIM_AIM_M,
  BUILD_RECLAIM_AT_KIND,
  BUILD_SHIFT_AT_KIND,
  previewRejectCode,
} from "../sim-host/building-readout";
import type { BuildingPresenter, GhostRequest } from "./building-presenter";
import { buildingReadoutsOf } from "./readouts-of";

const ASSEMBLY_GUN_ID = "tool.assembly_gun";
// Key choice: every letter, [ ] \ (machine card), ; , . (robot card), ' (machine card), - (ping), Enter (chat), ` (holster
// next), Tab (reserved) and the arrows / Shift / Ctrl / Space (movement) are taken elsewhere, so building uses the rest.
export const BUILD_ROTATE_LEFT_KEY = "PageDown";
export const BUILD_ROTATE_RIGHT_KEY = "PageUp";
export const BUILD_SNAP_KEY = "Equal";
export const BUILD_BROWSE_KEY = "Tab";
export const BUILD_RECLAIM_KEY = "Delete";
/** Pick the aimed piece up / put it down (Reposition). */
export const BUILD_MOVE_KEY = "Slash";
/** Recolour the aimed piece with the selected finish. */
export const BUILD_RECOLOUR_KEY = "Backspace";
/** Incident Report confirm window (Shift+Delete twice). */
const REVERT_CONFIRM_MS = 3000;
/** Roster slot of the local player in Solo. */
const SELF_SLOT = 0;
const ROT_STEPS = 24;
const UI_FEED_MS = 66;
const PREVIEW_MIN_MS = 80;
const PREVIEW_MOVE_M = 0.05;
/** Tool slot the holster button returns to (the first tool). */
const HOLSTER_SLOT = 0;
const SNAP_ORDER: readonly BuildSnapMode[] = ["grid", "half", "free"];

const REJECT_TEXT: Readonly<Record<string, BuildInvalidReason>> = {
  collision: "overlap",
  out_of_range: "out_of_reach",
};

/** Static catalogue facts the controller and presenter need (built once from game-data). */
export interface BuildingCatalogue {
  readonly rows: readonly CataloguePieceRow[];
  readonly names: Readonly<Record<string, string>>;
  /** Structures-tab piece ids in sim code order (read-out `BLD_PIECE`). */
  readonly pieceIds: readonly string[];
  readonly finishIds: readonly string[];
  /** Index of the Assembly Gun in the tool table (-1: not present). */
  readonly gunToolCode: number;
}

export function createBuildingCatalogue(data: GameData, names: Readonly<Record<string, string>>): BuildingCatalogue {
  const bp = data["build-pieces"];
  const structures = bp.pieces.filter((p) => p.tab === "structures");
  return {
    rows: structures.map((p) => ({ id: p.id, priceLm: p.priceLm, finishes: p.finishes })),
    names,
    pieceIds: structures.map((p) => p.id),
    finishIds: bp.finishes.map((f) => f.id),
    gunToolCode: data.tools.tools.findIndex((t) => t.id === ASSEMBLY_GUN_ID),
  };
}

/** The slice of the gameplay module the controller reads. */
export interface BuildingGameplayView {
  readonly rig: { readonly aim: Float64Array };
  readonly input: { heldButtons(): number };
}

/** The slice of the UI module the controller drives (`UiModule` satisfies it). */
export interface BuildingUiTarget {
  setBuildReadout(readout: BuildReadout): void;
  toggleBuildBrowsing(): void;
}

/** Late-bound port: boot creates it before the UiModule exists; calls before `bind` do nothing. */
export interface BuildingHandle {
  readonly port: BuildIntentPort;
  bind(impl: BuildIntentPort | null): void;
}

export function createBuildingHandle(): BuildingHandle {
  let impl: BuildIntentPort | null = null;
  return {
    port: {
      selectCategory: (c) => impl?.selectCategory(c),
      selectShape: (s) => impl?.selectShape(s),
      selectPiece: (p) => impl?.selectPiece(p),
      selectFinish: (f) => impl?.selectFinish(f),
      rotate: (d) => impl?.rotate(d),
      cycleSnap: () => impl?.cycleSnap(),
      exit: () => impl?.exit(),
    },
    bind: (next) => {
      impl = next;
    },
  };
}

export interface BuildingWiringOptions {
  readonly win: Pick<Window, "addEventListener" | "removeEventListener">;
  readonly ui: BuildingUiTarget;
  readonly store: Pick<UiStore, "getState" | "dispatch">;
  readonly roomHost: RoomHostService;
  readonly gameplay: BuildingGameplayView;
  readonly presenter: BuildingPresenter;
  readonly catalogue: BuildingCatalogue;
  readonly handle: BuildingHandle;
  readonly newRequestId: () => string;
}

function isEditable(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return t.isContentEditable === true || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

export class BuildingController {
  private host: RoomHost | null = null;
  private offShift: Unsubscribe | null = null;
  private offEvents: Unsubscribe | null = null;
  private equipped = -1;
  private active = false;
  private readonly categories: readonly BuildCategory[];
  private category: BuildCategoryId = "decks";
  private shape: string | null = null;
  private pieceId: string | null = null;
  private finishId: string | null = null;
  private rot = 0;
  private snap: BuildSnapMode = "grid";
  private placement: BuildPlacement = { state: "none", reason: null, costLm: 0 };
  private uiDirty = true;
  private uiClock = 0;
  private lastUi: BuildReadout | null = null;
  // Preview traffic.
  private seq = 0;
  private previewDirty = true;
  private lastPreviewMs = Number.NEGATIVE_INFINITY;
  private readonly sentAim = new Float64Array(3);
  private hasSentAim = false;
  private lastPreview: readonly number[] | undefined = undefined;
  private previewUsable = false;
  private previewValid = false;
  private fireHeld = false;
  /** Reposition: structure id being moved (-1 none) and its catalogue piece id. */
  private moving = -1;
  private movingPieceId: string | null = null;
  private settleS = 0;
  private revertArmedUntil = Number.NEGATIVE_INFINITY;
  private readonly ghost: GhostRequest = { pieceId: null, valid: false, x: 0, y: 0, z: 0, fx: 0, fy: 0, fz: 1 };
  private nowMs = 0;

  constructor(private readonly o: BuildingWiringOptions) {
    this.categories = deriveBuildCatalogue(o.catalogue.rows, o.catalogue.names);
    this.selectCategory("decks");
  }

  readonly port: BuildIntentPort = {
    selectCategory: (c) => this.selectCategory(c),
    selectShape: (s) => this.selectShape(s),
    selectPiece: (p) => this.selectPiece(p),
    selectFinish: (f) => {
      this.finishId = f;
      this.touch();
    },
    rotate: (d) => this.rotateBy(d),
    cycleSnap: () => this.cycleSnap(),
    exit: () => this.holster(),
  };

  // ---- Selection -----------------------------------------------------------------------------------------------------

  private shapesOf(id: BuildCategoryId): BuildCategory["shapes"] {
    return this.categories.find((c) => c.id === id)?.shapes ?? [];
  }

  private selectCategory(id: BuildCategoryId): void {
    this.category = id;
    const first = this.shapesOf(id)[0];
    if (first !== undefined) this.selectShape(first.shape);
    else {
      this.shape = null;
      this.pieceId = null;
      this.touch();
    }
  }

  private selectShape(shape: string): void {
    const s = this.shapesOf(this.category).find((x) => x.shape === shape);
    if (s === undefined) return;
    const thickness = this.pieceId === null ? null : splitPieceId(this.pieceId).thicknessM;
    const keep = thickness === null ? undefined : s.variants.find((v) => v.thicknessM === thickness);
    const variant = keep ?? s.variants[0];
    this.shape = s.shape;
    this.pieceId = variant?.pieceId ?? null;
    if (this.finishId === null || !s.finishes.includes(this.finishId)) this.finishId = s.finishes[0] ?? null;
    this.touch();
  }

  private selectPiece(pieceId: string): void {
    const s = this.shapesOf(this.category).find((x) => x.variants.some((v) => v.pieceId === pieceId));
    if (s === undefined) return;
    this.shape = s.shape;
    this.pieceId = pieceId;
    this.touch();
  }

  private rotateBy(direction: 1 | -1): void {
    this.rot = (this.rot + direction + ROT_STEPS) % ROT_STEPS;
    this.touch();
  }

  private cycleSnap(): void {
    this.snap = SNAP_ORDER[(SNAP_ORDER.indexOf(this.snap) + 1) % SNAP_ORDER.length] ?? "grid";
    this.touch();
  }

  private holster(): void {
    this.send({ kind: "select_tool", slot: HOLSTER_SLOT });
  }

  /** The piece the ghost / preview shows: the one being repositioned, else the palette selection. */
  private activePieceId(): string | null {
    return this.moving >= 0 ? this.movingPieceId : this.pieceId;
  }

  /** Nearest placed piece (id and piece code) within reach of the aim, from the structure read-out; id -1 when none. */
  private pickedId = -1;
  private pickedPiece = -1;
  private pickAt(aim: Float64Array): boolean {
    this.pickedId = -1;
    const f = buildingReadoutsOf(this.host)?.bldStructs;
    if (f === undefined) return false;
    let bestD = BUILD_RECLAIM_AIM_M;
    for (let o = 0; o + BLD_STRUCT_STRIDE <= f.length; o += BLD_STRUCT_STRIDE) {
      const d = Math.hypot(f[o + BLD_PX]! - aim[0]!, f[o + BLD_PY]! - aim[1]!, f[o + BLD_PZ]! - aim[2]!);
      if (d <= bestD) {
        bestD = d;
        this.pickedId = f[o + BLD_ID]!;
        this.pickedPiece = f[o + BLD_PIECE]!;
      }
    }
    return this.pickedId >= 0;
  }

  /** A selection changed: new preview and a new palette readout. */
  private touch(): void {
    this.previewDirty = true;
    this.uiDirty = true;
    // Re-read the current preview array on the next frame (the worker only re-posts a preview that changed).
    this.lastPreview = undefined;
  }

  // ---- Host ----------------------------------------------------------------------------------------------------------

  bindHost(next: RoomHost | null): void {
    if (next === this.host) return;
    this.offShift?.();
    this.offEvents?.();
    this.offShift = null;
    this.offEvents = null;
    this.host = next;
    this.equipped = -1;
    this.setActive(false);
    if (next === null) return;
    if (next.kind === "local")
      this.offShift = next.onShiftState((state) => {
        const me = state.players.find((p) => p.slot === 0);
        this.equipped = me === undefined ? -1 : me.equippedTool;
      });
    else
      // Online: the own equipped tool comes from the session (own Schema PlayerInfo), refreshed on every state patch.
      this.offShift = next.onShiftState(() => {
        this.equipped = (next as unknown as { readonly ownEquippedTool?: number }).ownEquippedTool ?? -1;
      });
    this.offEvents = next.onEvent((e) => this.onEvent(e));
  }

  private send(intent: Record<string, unknown>): void {
    const h = this.host;
    if (h === null || h.state !== "running") return;
    h.sendIntent(intent as unknown as ControlIntent);
  }

  private requestId(): string {
    return RequestIdSchema.parse(this.o.newRequestId());
  }

  private notice(textId: string, params: Record<string, string | number>, mergeKey: string): void {
    this.o.store.dispatch({
      type: "notices.push",
      notice: { priority: "ambient", textId, params, mergeKey, actionId: null },
    });
  }

  private onEvent(event: RoomSimEvent): void {
    const name = event.name as string;
    const p = event.payload as unknown as Readonly<Record<string, unknown>>;
    // A Desk purchase placed in a base building (Solo): the purchase codes cannot say why, the build refusal does. Online
    // the room host already turns own `build.rejected` into `building.refused`; with the gun held the worker does.
    if (
      name === "build.rejected" &&
      !this.active &&
      this.host?.kind === "local" &&
      p["actorSlot"] === SELF_SLOT &&
      p["code"] === "no_build_zone"
    ) {
      this.notice("notice.build_refused", { reason: REASON_TEXT["no_build_zone"]! }, "building.refused");
      return;
    }
    if (name !== "building.refused" && name !== "building.removed") return;
    if (name === "building.refused") {
      const code = String(p["code"]);
      const reason = REJECT_TEXT[code] ?? code;
      const text = (this.reasonText(reason) ?? reason).toString();
      this.notice("notice.build_refused", { reason: text }, "building.refused");
      return;
    }
    const refund = Math.round(Number(p["refundLm"]) || 0);
    if (refund > 0 && p["revert"] !== true) this.notice("notice.build_reclaimed", { lm: refund }, "building.removed");
  }

  private reasonText(code: string): string | null {
    // Strings live in the UI catalogue; the notice carries plain text so no catalogue lookup is needed at the call site.
    return (REASON_TEXT as Readonly<Record<string, string>>)[code] ?? null;
  }

  // ---- Frame ---------------------------------------------------------------------------------------------------------

  private setActive(on: boolean): void {
    if (on === this.active) return;
    this.active = on;
    this.fireHeld = false;
    this.moving = -1;
    this.movingPieceId = null;
    this.o.presenter.setGunHeld(on);
    this.uiDirty = true;
    this.previewDirty = true;
    this.hasSentAim = false;
    this.previewUsable = false;
    this.lastPreview = undefined;
    if (!on) {
      this.ghost.pieceId = null;
      this.o.presenter.setGhost(this.ghost);
      this.send({
        kind: BUILD_PREVIEW_KIND,
        seq: ++this.seq,
        pieceId: "",
        aim: [0, 0, 0],
        rot: 0,
        snap: true,
        quantCm: 0,
      });
      this.o.ui.setBuildReadout({
        active: false,
        categories: this.categories,
        category: this.category,
        shape: this.shape,
        pieceId: this.pieceId,
        finishId: this.finishId,
        yawDeg: this.rot * 15,
        snap: this.snap,
        placement: { state: "none", reason: null, costLm: 0 },
      });
    }
  }

  /** Per frame, after gameplay (aim and input are this frame's). */
  update(dtS: number, timeS: number): void {
    this.nowMs = timeS * 1000;
    const host = this.host;
    const state = this.o.store.getState();
    const ready = state.shift.ready && state.menus.open === null && state.menus.modal === null;
    const gun = this.o.catalogue.gunToolCode;
    this.setActive(host !== null && host.state === "running" && gun >= 0 && this.equipped === gun && ready);
    if (!this.active || this.activePieceId() === null) {
      if (this.active) this.feedUi(dtS);
      return;
    }
    const aim = this.o.gameplay.rig.aim;
    this.maybeSendPreview(aim);
    this.readPreview(host);
    // Primary fire (rising edge): place at the aim the ghost shows.
    const fire = (this.o.gameplay.input.heldButtons() & INPUT_BUTTON_MASK.toolPrimary) !== 0;
    if (fire && !this.fireHeld && this.hasSentAim) {
      if (this.moving >= 0) this.shiftTo();
      else this.place();
    }
    this.fireHeld = fire;
    this.o.presenter.setGhost(this.ghost);
    this.feedUi(dtS);
  }

  private snapQuantCm(): number {
    return this.snap === "grid" ? 100 : 0;
  }

  private maybeSendPreview(aim: Float64Array): void {
    const moved =
      !this.hasSentAim ||
      Math.hypot(aim[0]! - this.sentAim[0]!, aim[1]! - this.sentAim[1]!, aim[2]! - this.sentAim[2]!) > PREVIEW_MOVE_M;
    if (!(moved || this.previewDirty) || this.nowMs - this.lastPreviewMs < PREVIEW_MIN_MS) return;
    this.lastPreviewMs = this.nowMs;
    this.previewDirty = false;
    this.sentAim[0] = aim[0]!;
    this.sentAim[1] = aim[1]!;
    this.sentAim[2] = aim[2]!;
    this.hasSentAim = true;
    this.send({
      kind: BUILD_PREVIEW_KIND,
      seq: ++this.seq,
      pieceId: this.activePieceId(),
      aim: [aim[0], aim[1], aim[2]],
      rot: this.rot,
      snap: this.snap !== "free",
      quantCm: this.snapQuantCm(),
    });
  }

  private readPreview(host: RoomHost | null): void {
    const g = this.ghost;
    const f = buildingReadoutsOf(host)?.bldPreview;
    if (f !== this.lastPreview) {
      this.lastPreview = f;
      if (f !== undefined && f.length >= BLD_PRE_LEN) {
        const valid = (f[BLD_PRE_FLAGS]! & 1) !== 0;
        this.previewUsable = true;
        this.previewValid = valid;
        const code = previewRejectCode(f[BLD_PRE_CODE]!);
        // The sim preview does not ignore the piece being moved, so its own footprint reads as a collision: the
        // authoritative shift decides (and refuses with a notice).
        const moveOk = this.moving >= 0 && code === "collision";
        this.previewValid = valid || moveOk;
        this.settleS = f[BLD_PRE_SETTLE_S] ?? 0;
        const next: BuildPlacement = this.previewValid
          ? { state: "valid", reason: null, costLm: this.moving >= 0 ? 0 : valid ? f[BLD_PRE_PRICE]! : 0 }
          : { state: "invalid", reason: (REJECT_TEXT[code] ?? code) as BuildInvalidReason, costLm: 0 };
        if (
          next.state !== this.placement.state ||
          next.reason !== this.placement.reason ||
          next.costLm !== this.placement.costLm
        ) {
          this.placement = next;
          this.uiDirty = true;
        }
        g.x = f[BLD_PRE_X]!;
        g.y = f[BLD_PRE_Y]!;
        g.z = f[BLD_PRE_Z]!;
        g.fx = f[BLD_PRE_FX]!;
        g.fy = f[BLD_PRE_FY]!;
        g.fz = f[BLD_PRE_FZ]!;
      }
    }
    g.pieceId = this.previewUsable ? this.activePieceId() : null;
    g.valid = this.previewValid;
  }

  private place(): void {
    if (this.pieceId === null) return;
    const finish = this.finishId === null ? 0 : Math.max(0, this.o.catalogue.finishIds.indexOf(this.finishId));
    this.send({
      kind: BUILD_PLACE_AT_KIND,
      requestId: this.requestId(),
      pieceId: this.pieceId,
      aim: [this.sentAim[0], this.sentAim[1], this.sentAim[2]],
      rot: this.rot,
      snap: this.snap !== "free",
      quantCm: this.snapQuantCm(),
      finish,
      tint: 0,
    });
    // The ghost shows the piece's new neighbours on the next preview.
    this.previewDirty = true;
    // Building on dust: the footprint settles (the sim clears it through the ledger); tell the player how long.
    if (this.previewValid && this.settleS >= 0.5)
      this.notice("notice.build_settling", { seconds: Math.round(this.settleS) }, "building.settling");
  }

  /** Reposition: pick the aimed piece up (or cancel the pick). */
  private toggleMove(): void {
    if (this.moving >= 0) {
      this.moving = -1;
      this.movingPieceId = null;
    } else {
      const aim = this.o.gameplay.rig.aim;
      if (!this.pickAt(aim)) return;
      const pid = this.o.catalogue.pieceIds[this.pickedPiece];
      if (pid === undefined) return;
      this.moving = this.pickedId;
      this.movingPieceId = pid;
    }
    this.touch();
  }

  /** Reposition: drop the carried piece at the ghost's pose. */
  private shiftTo(): void {
    if (this.moving < 0) return;
    this.send({
      kind: BUILD_SHIFT_AT_KIND,
      requestId: this.requestId(),
      structureId: this.moving,
      aim: [this.sentAim[0], this.sentAim[1], this.sentAim[2]],
      rot: this.rot,
      snap: this.snap !== "free",
      quantCm: this.snapQuantCm(),
    });
    this.moving = -1;
    this.movingPieceId = null;
    this.touch();
  }

  /** Recolour the aimed piece with the selected finish. */
  private recolour(): void {
    if (!this.active || !this.pickAt(this.o.gameplay.rig.aim)) return;
    const finish = this.finishId === null ? 0 : Math.max(0, this.o.catalogue.finishIds.indexOf(this.finishId));
    this.send({ kind: "build_finish", requestId: this.requestId(), structureId: this.pickedId, finish });
  }

  /** Incident Report: reverts every piece this player built (Shift+Delete, confirmed by a second press). */
  private revertOwn(): void {
    if (this.nowMs > this.revertArmedUntil) {
      this.revertArmedUntil = this.nowMs + REVERT_CONFIRM_MS;
      this.notice("notice.build_revert_confirm", {}, "building.revert");
      return;
    }
    this.revertArmedUntil = Number.NEGATIVE_INFINITY;
    this.send({ kind: "build_revert", requestId: this.requestId(), authorSlot: SELF_SLOT });
  }

  private reclaim(): void {
    if (!this.active || !this.hasSentAim) return;
    this.send({
      kind: BUILD_RECLAIM_AT_KIND,
      requestId: this.requestId(),
      aim: [this.sentAim[0], this.sentAim[1], this.sentAim[2]],
    });
  }

  private feedUi(dtS: number): void {
    this.uiClock += dtS * 1000;
    if (!this.uiDirty || this.uiClock < UI_FEED_MS) return;
    this.uiClock = 0;
    this.uiDirty = false;
    const readout: BuildReadout = {
      active: true,
      categories: this.categories,
      category: this.category,
      shape: this.shape,
      pieceId: this.pieceId,
      finishId: this.finishId,
      yawDeg: this.rot * 15,
      snap: this.snap,
      placement: this.placement,
      keys: {
        place: "Click",
        rotate: "PgDn PgUp",
        snap: "=",
        browse: "Tab",
        holster: "Esc",
        move: "/",
        recolour: "Backspace",
        revert: "Shift+Del",
      },
    };
    this.lastUi = readout;
    this.o.ui.setBuildReadout(readout);
  }

  // ---- Keys ----------------------------------------------------------------------------------------------------------

  readonly onKey = (e: KeyboardEvent): void => {
    if (!this.active || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || isEditable(e.target))
      return;
    // Slash is Firefox quick-find, Backspace history-back, PageUp / PageDown scroll: swallow them while building.
    if (
      e.code === BUILD_MOVE_KEY ||
      e.code === BUILD_RECOLOUR_KEY ||
      e.code === BUILD_ROTATE_LEFT_KEY ||
      e.code === BUILD_ROTATE_RIGHT_KEY ||
      e.code === BUILD_SNAP_KEY
    )
      e.preventDefault();
    switch (e.code) {
      case BUILD_ROTATE_LEFT_KEY:
        this.rotateBy(-1);
        break;
      case BUILD_ROTATE_RIGHT_KEY:
        this.rotateBy(1);
        break;
      case BUILD_SNAP_KEY:
        this.cycleSnap();
        break;
      case BUILD_BROWSE_KEY:
        this.o.ui.toggleBuildBrowsing();
        e.preventDefault();
        break;
      case BUILD_RECLAIM_KEY:
        if (e.shiftKey) this.revertOwn();
        else this.reclaim();
        break;
      case BUILD_MOVE_KEY:
        this.toggleMove();
        break;
      case BUILD_RECOLOUR_KEY:
        this.recolour();
        break;
      default:
    }
  };

  /** Last readout pushed to the palette (tests / debug). */
  get readout(): BuildReadout | null {
    return this.lastUi;
  }

  dispose(): void {
    this.offShift?.();
    this.offEvents?.();
    this.offShift = null;
    this.offEvents = null;
    this.setActive(false);
    this.host = null;
  }
}

/** Plain-text reasons for notices (the palette's own `STRINGS.build.reasons` carry the same wording). */
const REASON_TEXT: Readonly<Record<string, string>> = {
  overlap: "it overlaps another piece",
  out_of_reach: "out of reach",
  no_build_zone: "too close to CleanUp Crew HQ, the Vehicle Yard or a Gate",
  insufficient_funds: "not enough Lumens",
  too_steep: "the ground is too steep",
  cap_reached: "the outpost has no room for more pieces",
  no_gun: "you need the Assembly Gun",
  role_blocked: "your role cannot build that",
  invalid_target: "it does not fit there",
  rate_limited: "slow down a moment",
  not_owner: "that is not yours to change",
  unknown_piece: "that piece is not in the catalogue",
  unknown_structure: "no piece there",
};

export interface BuildingInstall {
  readonly controller: BuildingController;
  /** Per-frame step for `withBuilding`'s `beforePresent`. */
  readonly step: (dt: number, time: number) => void;
  readonly dispose: Unsubscribe;
}

export function installBuildingWiring(o: BuildingWiringOptions): BuildingInstall {
  const controller = new BuildingController(o);
  controller.bindHost(o.roomHost.current);
  const offChange = o.roomHost.onChange((h) => controller.bindHost(h));
  o.handle.bind(controller.port);
  o.win.addEventListener("keydown", controller.onKey as EventListener);
  return {
    controller,
    step: (dt, time) => controller.update(dt, time),
    dispose: () => {
      o.win.removeEventListener("keydown", controller.onKey as EventListener);
      offChange();
      o.handle.bind(null);
      controller.dispose();
    },
  };
}
