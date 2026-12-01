// Machine / power status card (M2-W7 wiring): a small plain-DOM card for the machine or power piece nearest the camera,
// the same pattern as the Roost / Nest card (app/robot-card.ts). `]` toggles it; while it is open: `[` switches the machine
// on / off, `'` pours the equipped Dust Cell into the nearest machine that takes dust (`machine_feed`), `\` starts a Remote
// Assay uplink (`remote_assay`); the buttons do the same with the mouse. Values come from the Solo host's production
// read-outs (10 Hz); the text is rewritten at 5 Hz only while the card is open. Commands go through the room host as
// intents the worker applies to the sim; a refusal returns as the synthetic `production.refused` event (a notice, see
// app/production-wiring.ts). Strings: ui/strings.ts `STRINGS.production`.

import {
  RequestIdSchema,
  type ControlIntent,
  type RoomHost,
  type RoomHostService,
  type UiStore,
  type Unsubscribe,
} from "@moon-cleanup/shared";
import {
  PROD_ASSAY_ACTIVE,
  PROD_ASSAY_AVAILABLE,
  PROD_ASSAY_COOLDOWN_S,
  PROD_ASSAY_PROGRESS,
  PROD_FLAGS,
  PROD_GRID,
  PROD_HAVE_KW,
  PROD_ID,
  PROD_INPUT_FILL01,
  PROD_KIND,
  PROD_KIND_IDS,
  PROD_KW,
  PROD_MINUTES,
  PROD_NEED_KW,
  PROD_OUTPUT_G,
  PROD_OUT_MAT,
  PROD_PROGRESS,
  PROD_RADIUS,
  PROD_ROLE,
  PROD_ROLE_IDS,
  PROD_STACK,
  PROD_STATUS,
  PROD_STATUS_IDS,
  PROD_STATUS_MAT,
  PROD_STORED_KWH,
  PROD_CAP_KWH,
  PROD_STRUCT_STRIDE,
  PROD_SUM_DEMAND_KW,
  PROD_SUM_MACHINES,
  PROD_SUM_MACHINE_CAP,
  PROD_SUM_PRODUCTION_KW,
} from "../sim-host/messages";
import { gradeRows, type ProgressionReadout } from "../ui/progression/progression-model";
import { STRINGS, formatString } from "../ui/strings";
import type { NearMachine } from "./production-presenter";
import { productionReadoutsOf } from "./readouts-of";

export const MACHINE_CARD_KEY = "BracketRight";
const KEY_TOGGLE_POWER = "BracketLeft";
const KEY_FEED = "Quote";
const KEY_ASSAY = "Backslash";
/** Card reach: the nearest machine / power piece must be this close to the camera (m). */
export const MACHINE_CARD_REACH_M = 30;
const POLL_MS = 200;

export interface MachineCardOptions {
  readonly win: Pick<Window, "addEventListener" | "removeEventListener" | "setInterval" | "clearInterval">;
  readonly doc: Document;
  readonly parent: HTMLElement;
  readonly store: Pick<UiStore, "getState" | "dispatch">;
  readonly roomHost: RoomHostService;
  /** The presenter's nearest structure (read at refresh time; null until it exists). */
  readonly near: () => NearMachine | null;
  readonly newRequestId: () => string;
}

function isEditable(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return t.isContentEditable === true || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

const S = STRINGS.production;
const G = STRINGS.progression;

export function installMachineCard(o: MachineCardOptions): Unsubscribe {
  let host: RoomHost | null = null;
  let open = false;
  /** Reason shown on the card after a blocked Grade press (cleared when the card closes). */
  let notice = "";
  const offChange = o.roomHost.onChange((h) => {
    host = h;
  });
  host = o.roomHost.current;

  /** Offset of the structure the card shows in the current read-out, or -1. */
  const current = (): number => {
    const f = productionReadoutsOf(host)?.prodStructs;
    const near = o.near();
    if (f === undefined || near === null || near.structureId === 0 || near.distM > MACHINE_CARD_REACH_M) return -1;
    for (let k = 0; k + PROD_STRUCT_STRIDE <= f.length; k += PROD_STRUCT_STRIDE)
      if (f[k + PROD_ID] === near.structureId) return k;
    return -1;
  };
  const send = (intent: Record<string, unknown>): void => {
    const h = host;
    if (h === null || h.state !== "running") return;
    h.sendIntent({ requestId: RequestIdSchema.parse(o.newRequestId()), ...intent } as unknown as ControlIntent);
  };
  const togglePower = (): void => {
    const f = productionReadoutsOf(host)?.prodStructs;
    const k = current();
    if (f === undefined || k < 0) return;
    const role = PROD_ROLE_IDS[f[k + PROD_ROLE]!];
    if (role !== "machine") return;
    send({ kind: "machine_set", structureId: f[k + PROD_ID]!, enabled: (f[k + PROD_FLAGS]! & 1) === 0 });
  };
  /** The Brightside Program read-out of the Solo host (null online, or while the Program is off). */
  const programOf = (): ProgressionReadout | null => {
    const r = (host as unknown as { readouts?: { progression?: ProgressionReadout | null } } | null)?.readouts
      ?.progression;
    return r != null && r.enabled && r.detailed ? r : null;
  };
  /** Grade row of the shown machine, with whether the buy is blocked and why. */
  const gradeOf = (
    structureId: number,
  ): { row: ReturnType<typeof gradeRows>[number]; blocked: boolean; why: string } | null => {
    const prog = programOf();
    if (prog === null) return null;
    const row = gradeRows(prog).find((x) => x.target === structureId);
    if (row === undefined) return null;
    const wallet = o.store.getState().wallet;
    const maxed = row.costLm === null;
    const poor = row.costLm !== null && wallet.lm - wallet.pendingSpendLm < row.costLm;
    const why = maxed ? G.rejects.max_level : row.locked ? G.rejects.review_not_reached : G.rejects.not_enough_lumens;
    return { row, blocked: maxed || row.locked || poor, why };
  };
  const gradeUp = (): void => {
    const f = productionReadoutsOf(host)?.prodStructs;
    const k = current();
    if (f === undefined || k < 0 || PROD_ROLE_IDS[f[k + PROD_ROLE]!] !== "machine") return;
    const g = gradeOf(f[k + PROD_ID]!);
    if (g === null) return;
    if (g.blocked) {
      notice = g.why;
      return;
    }
    notice = "";
    send({ kind: "grade_buy", structureId: f[k + PROD_ID]! });
  };
  const feed = (): void => send({ kind: "machine_feed" });
  const assay = (): void => send({ kind: "remote_assay" });

  // ---- DOM ----
  const root = o.doc.createElement("div");
  root.setAttribute("data-machine-card", "");
  root.style.cssText = [
    "position:fixed",
    "left:16px",
    "bottom:96px",
    "z-index:20",
    "min-width:260px",
    "padding:10px 12px",
    "background:rgba(14,18,26,0.88)",
    "color:#e8eef7",
    "font:12px/1.45 system-ui,sans-serif",
    "border:1px solid rgba(160,190,230,0.45)",
    "border-radius:6px",
    "display:none",
    "pointer-events:auto",
  ].join(";");
  const title = o.doc.createElement("div");
  title.style.cssText = "font-weight:600;font-size:13px;margin-bottom:4px";
  const body = o.doc.createElement("div");
  body.style.whiteSpace = "pre-line";
  const buttons = o.doc.createElement("div");
  buttons.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;margin-top:8px";
  const mkButton = (onClick: () => void): HTMLButtonElement => {
    const b = o.doc.createElement("button");
    b.type = "button";
    b.style.cssText = "font:inherit;padding:3px 8px;cursor:pointer";
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
      refresh();
    });
    buttons.appendChild(b);
    return b;
  };
  const bPower = mkButton(togglePower);
  const bFeed = mkButton(feed);
  const bAssay = mkButton(assay);
  const bGrade = mkButton(gradeUp);
  bGrade.setAttribute("data-testid", "machine-grade");
  bFeed.textContent = S.feed;
  root.append(title, body, buttons);
  o.parent.appendChild(root);

  const num = (v: number): number => Math.round(v * 10) / 10;

  const refresh = (): void => {
    root.style.display = open ? "block" : "none";
    if (!open) return;
    const r = productionReadoutsOf(host);
    const f = r?.prodStructs;
    const sum = r?.prodSummary;
    const mats = r?.prodMaterials;
    bPower.style.display = bFeed.style.display = bAssay.style.display = bGrade.style.display = "none";
    const k = current();
    if (f === undefined || k < 0) {
      title.textContent = S.hint;
      body.textContent = S.none;
      return;
    }
    const kind = PROD_KIND_IDS[f[k + PROD_KIND]!] ?? "power_pole";
    const role = PROD_ROLE_IDS[f[k + PROD_ROLE]!] ?? "machine";
    const material = (i: number): string => {
      const id = i >= 0 ? (mats?.[i] ?? "") : "";
      return (S.materials as Readonly<Record<string, string>>)[id] ?? id.replace(/^material\./, "").replace(/_/g, " ");
    };
    title.textContent = formatString(S.title, { name: (S.names as Readonly<Record<string, string>>)[kind] ?? kind });
    const lines: string[] = [];
    const statusId = PROD_STATUS_IDS[f[k + PROD_STATUS]!] ?? "ok";
    const text = formatString((S.status as Readonly<Record<string, string>>)[statusId] ?? statusId, {
      need: num(f[k + PROD_NEED_KW]!),
      have: num(f[k + PROD_HAVE_KW]!),
      min: Math.max(1, Math.round(f[k + PROD_MINUTES]!)),
      material: material(f[k + PROD_STATUS_MAT]!),
    });
    lines.push(formatString(S.state, { text }));
    if (role === "machine") {
      lines.push(
        formatString(S.power, { kw: num(f[k + PROD_KW]!), role: S.powerDraw }),
        formatString(S.input, { pct: Math.round(f[k + PROD_INPUT_FILL01]! * 100) }),
        formatString(S.output, {
          kg: Math.round(f[k + PROD_OUTPUT_G]! / 100) / 10,
          material: material(f[k + PROD_OUT_MAT]!),
        }),
      );
      const prog = f[k + PROD_PROGRESS]!;
      if (prog > 0) lines.push(formatString(S.progress, { pct: Math.round(prog * 100) }));
      if (kind === "tile_sinterer") lines.push(formatString(S.stack, { n: f[k + PROD_STACK]! }));
      bPower.textContent = (f[k + PROD_FLAGS]! & 1) !== 0 ? S.offLabel : S.on;
      bPower.style.display = bFeed.style.display = "";
      const g = gradeOf(f[k + PROD_ID]!);
      if (g !== null) {
        const top = g.row.maxLevel + 1;
        lines.push(
          g.row.costLm === null
            ? formatString(G.grades.cardLineMax, { n: g.row.level + 1 })
            : formatString(G.grades.cardLine, { n: g.row.level + 1, max: top }),
        );
        const name = (S.names as Readonly<Record<string, string>>)[kind] ?? kind;
        bGrade.textContent = G.grades.action;
        bGrade.style.display = "";
        bGrade.setAttribute("aria-disabled", String(g.blocked));
        bGrade.setAttribute(
          "aria-label",
          g.blocked
            ? formatString(G.grades.blockedLabel, { name, reason: g.why })
            : formatString(G.grades.actionLabel, { name, n: g.row.level + 2, cost: g.row.costLm ?? 0 }),
        );
        if (g.row.costLm !== null) bGrade.title = formatString(G.cost, { n: g.row.costLm });
        bGrade.style.opacity = g.blocked ? "0.6" : "1";
      }
    } else if (role === "assay") {
      const a = r?.prodAssay;
      if (a !== undefined && a.length > 0) {
        if (a[PROD_ASSAY_ACTIVE] === 1)
          lines.push(formatString(S.assayRunning, { pct: Math.round(a[PROD_ASSAY_PROGRESS]! * 100) }));
        else if (a[PROD_ASSAY_COOLDOWN_S]! > 0)
          lines.push(formatString(S.assayCooldown, { s: a[PROD_ASSAY_COOLDOWN_S]! }));
        bAssay.textContent = S.assay;
        bAssay.style.display = a[PROD_ASSAY_AVAILABLE] === 1 ? "" : "none";
      }
    } else {
      lines.push(formatString(S.radius, { m: Math.round(f[k + PROD_RADIUS]!) }));
      if (role === "source") lines.push(formatString(S.power, { kw: num(f[k + PROD_KW]!), role: S.powerOut }));
      if (f[k + PROD_CAP_KWH]! > 0)
        lines.push(formatString(S.stored, { kwh: num(f[k + PROD_STORED_KWH]!), cap: num(f[k + PROD_CAP_KWH]!) }));
    }
    if (f[k + PROD_GRID]! >= 0 && sum !== undefined && sum.length > 0) {
      lines.push(
        formatString(S.grid, { production: num(sum[PROD_SUM_PRODUCTION_KW]!), demand: num(sum[PROD_SUM_DEMAND_KW]!) }),
      );
    }
    if (sum !== undefined && sum.length > 0)
      lines.push(formatString(S.machines, { used: sum[PROD_SUM_MACHINES]!, cap: sum[PROD_SUM_MACHINE_CAP]! }));
    if (notice !== "") lines.push(notice);
    body.textContent = lines.join("\n");
  };

  const onKey = (e: KeyboardEvent): void => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    if (isEditable(e.target)) return;
    const { open: menu, modal } = o.store.getState().menus;
    if (menu !== null || modal !== null) return;
    if (e.code === MACHINE_CARD_KEY) {
      open = !open;
      notice = "";
      refresh();
      return;
    }
    if (!open) return;
    switch (e.code) {
      case KEY_TOGGLE_POWER:
        togglePower();
        break;
      case KEY_FEED:
        feed();
        break;
      case KEY_ASSAY:
        assay();
        break;
      default:
        return;
    }
    refresh();
  };
  o.win.addEventListener("keydown", onKey);
  const timer = o.win.setInterval(refresh, POLL_MS);
  return () => {
    o.win.removeEventListener("keydown", onKey);
    o.win.clearInterval(timer);
    offChange();
    root.remove();
  };
}
