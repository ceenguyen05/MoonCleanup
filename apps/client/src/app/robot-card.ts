// Roost / Nest Equipment Card (M2-W4/W5 wiring): a small plain-DOM card for the Roost or Nest nearest the camera. Y toggles
// it; while it is open: O ground / release, "." Re-site here, "," toggle Uplink, ";" upgrade to Plover (the buttons do the
// same with the mouse). Values come from the Solo host's robot read-outs (10 Hz) and the card text is rewritten at 5 Hz
// only while open. Commands go through the room host as `robot_command` intents the worker applies to the sim
// (sim-host/worker-core.ts); a refusal returns as the synthetic `robot.refused` event and is shown as a notice.
// Strings: ui/strings.ts `STRINGS.robots`. Keys already taken elsewhere: see motorpool-ui.ts / vehicle-wiring.ts.

import {
  RequestIdSchema,
  type ControlIntent,
  type RoomHost,
  type RoomHostService,
  type RoomSimEvent,
  type UiStore,
  type Unsubscribe,
} from "@moon-cleanup/shared";
import {
  NEST_BALES,
  NEST_CAP,
  NEST_FLAGS,
  NEST_GROUP_FILL,
  NEST_STRIDE,
  ROBOT_CAPS_ALBATROSS,
  ROBOT_CAPS_ALBATROSS_CAP,
  ROBOT_CAPS_NESTS,
  ROBOT_CAPS_NESTS_NEEDED,
  ROBOT_CAPS_ROOSTS,
  ROBOT_CAPS_ROOST_CAP,
  ROOST_BIN,
  ROOST_BIN_CAP,
  ROOST_FLAGS,
  ROOST_KIND,
  ROOST_PATCH_DONE,
  ROOST_PATCH_PLOTS,
  ROOST_RESITE_S,
  ROOST_STATE,
  ROOST_STORE,
  ROOST_STORE_CAP,
  ROOST_STRIDE,
  ROOST_UPGRADE_LM,
} from "../sim-host/messages";
import { STRINGS, formatString } from "../ui/strings";
import type { RobotPresenter } from "./robot-presenter";
import { robotReadoutsOf } from "./readouts-of";

export const ROBOT_CARD_KEY = "KeyY";
/** Card reach: the nearest Roost / Nest must be this close to the camera (m). */
export const ROBOT_CARD_REACH_M = 40;
const POLL_MS = 200;
const KIND_IDS = ["robot.sandpiper", "robot.plover", "robot.albatross"] as const;

export interface RobotCardOptions {
  readonly win: Pick<Window, "addEventListener" | "removeEventListener" | "setInterval" | "clearInterval">;
  readonly doc: Document;
  readonly parent: HTMLElement;
  readonly store: Pick<UiStore, "getState" | "dispatch">;
  readonly roomHost: RoomHostService;
  readonly presenter: RobotPresenter;
  readonly newRequestId: () => string;
}

function isEditable(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  return t.isContentEditable === true || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

const S = STRINGS.robots;

export function installRobotCard(o: RobotCardOptions): Unsubscribe {
  let host: RoomHost | null = null;
  let offEvent: Unsubscribe | null = null;
  let open = false;
  const notice = (textId: string, params: Record<string, string | number>, mergeKey: string): void => {
    o.store.dispatch({
      type: "notices.push",
      notice: { priority: "ambient", textId, params, mergeKey, actionId: null },
    });
  };
  const onEvent = (event: RoomSimEvent): void => {
    if ((event.name as string) !== "robot.refused") return;
    const p = event.payload as unknown as Readonly<Record<string, unknown>>;
    const code = String(p["code"]);
    const reasons = S.reasons as Readonly<Record<string, string>>;
    notice("notice.robot_refused", { reason: reasons[code] ?? code }, "robot.refused");
  };
  const bind = (next: RoomHost | null): void => {
    if (next === host) return;
    offEvent?.();
    offEvent = null;
    host = next;
    if (next !== null) offEvent = next.onEvent(onEvent);
  };
  bind(o.roomHost.current);
  const offChange = o.roomHost.onChange((h) => bind(h));

  const send = (command: string, extra: Record<string, unknown> = {}): void => {
    const h = host;
    const near = o.presenter.near;
    if (h === null || h.state !== "running" || near.kind === null) return;
    h.sendIntent({
      kind: "robot_command",
      requestId: RequestIdSchema.parse(o.newRequestId()),
      structureId: near.structureId,
      command,
      ...extra,
    } as unknown as ControlIntent);
  };
  const ground = (): void => {
    const r = robotReadoutsOf(host)?.roosts;
    const near = o.presenter.near;
    if (r === undefined || near.kind !== "roost") return;
    const grounded = (r[near.index * ROOST_STRIDE + ROOST_FLAGS]! & 2) !== 0;
    send(grounded ? "unground" : "ground");
  };
  const resite = (): void => send("resite", { here: true });
  const uplink = (): void => send("toggle_uplink");
  const upgrade = (): void => {
    if (o.presenter.near.kind === "roost") send("upgrade_unit", { unitId: "robot.plover" });
  };

  // ---- DOM ----
  const root = o.doc.createElement("div");
  root.setAttribute("data-robot-card", "");
  root.style.cssText = [
    "position:fixed",
    "right:16px",
    "bottom:max(160px,22vh)", // clears the bottom-right tool card at every window size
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
    });
    buttons.appendChild(b);
    return b;
  };
  const bGround = mkButton(ground);
  const bResite = mkButton(resite);
  const bUplink = mkButton(uplink);
  const bUpgrade = mkButton(upgrade);
  bResite.textContent = S.resite;
  bUplink.textContent = S.uplinkToggle;
  root.append(title, body, buttons);
  o.parent.appendChild(root);

  const refresh = (): void => {
    root.style.display = open ? "block" : "none";
    if (!open) return;
    const r = robotReadoutsOf(host);
    const near = o.presenter.near;
    const caps = r?.robotCaps;
    const capsLine =
      caps !== undefined && caps.length > 0
        ? formatString(S.caps, {
            used: caps[ROBOT_CAPS_ROOSTS]!,
            cap: caps[ROBOT_CAPS_ROOST_CAP]!,
            albatross: caps[ROBOT_CAPS_ALBATROSS]!,
            albatrossCap: caps[ROBOT_CAPS_ALBATROSS_CAP]!,
            nests: caps[ROBOT_CAPS_NESTS]!,
            needed: caps[ROBOT_CAPS_NESTS_NEEDED]!,
          })
        : "";
    const kg = (g: number): number => Math.round(g / 100) / 10;
    const onOff = (b: boolean): string => (b ? S.on : S.off);
    bGround.style.display = bResite.style.display = bUplink.style.display = bUpgrade.style.display = "none";
    if (r === null || near.kind === null || near.distM > ROBOT_CARD_REACH_M) {
      title.textContent = S.hint;
      body.textContent = [S.none, capsLine].filter((l) => l !== "").join("\n");
      return;
    }
    if (near.kind === "roost") {
      const f = r.roosts;
      if (f === undefined) return;
      const b = near.index * ROOST_STRIDE;
      const kindId = KIND_IDS[f[b + ROOST_KIND]!] ?? "robot.sandpiper";
      const flags = f[b + ROOST_FLAGS]!;
      const grounded = (flags & 2) !== 0;
      const resiteS = f[b + ROOST_RESITE_S]!;
      const lines = [
        formatString(S.state, { state: S.states[f[b + ROOST_STATE]!] ?? "" }),
        formatString(S.store, { grams: kg(f[b + ROOST_STORE]!), cap: kg(f[b + ROOST_STORE_CAP]!) }),
        formatString(S.crop, { grams: kg(f[b + ROOST_BIN]!), cap: kg(f[b + ROOST_BIN_CAP]!) }),
        formatString(S.patch, { done: f[b + ROOST_PATCH_DONE]!, plots: f[b + ROOST_PATCH_PLOTS]! }),
        formatString(S.uplink, { on: onOff((flags & 1) !== 0) }),
      ];
      if (resiteS > 0) lines.push(formatString(S.resiting, { s: Math.ceil(resiteS) }));
      lines.push(capsLine);
      title.textContent = formatString(S.roostTitle, {
        kind: (S.kinds as Readonly<Record<string, string>>)[kindId] ?? kindId,
      });
      body.textContent = lines.filter((l) => l !== "").join("\n");
      bGround.textContent = grounded ? S.unground : S.ground;
      const upLm = f[b + ROOST_UPGRADE_LM]!;
      bUpgrade.textContent = formatString(S.upgrade, { price: upLm });
      bGround.style.display = bResite.style.display = bUplink.style.display = "";
      bUpgrade.style.display = upLm > 0 ? "" : "none";
    } else {
      const f = r.nests;
      if (f === undefined) return;
      const b = near.index * NEST_STRIDE;
      const flags = f[b + NEST_FLAGS]!;
      const lines = [
        formatString(S.bales, {
          bales: f[b + NEST_BALES]!,
          cap: f[b + NEST_CAP]!,
          fill: Math.round(f[b + NEST_GROUP_FILL]! * 100),
        }),
        formatString(S.uplink, { on: onOff((flags & 2) !== 0) }),
      ];
      if ((flags & 1) !== 0) lines.push(S.chute);
      lines.push(capsLine);
      title.textContent = S.nestTitle;
      body.textContent = lines.filter((l) => l !== "").join("\n");
      bUplink.style.display = "";
    }
  };

  const onKey = (e: KeyboardEvent): void => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    if (isEditable(e.target)) return;
    const { open: menu, modal } = o.store.getState().menus;
    if (menu !== null || modal !== null) return;
    if (e.code === ROBOT_CARD_KEY) {
      open = !open;
      refresh();
      return;
    }
    if (!open) return;
    switch (e.code) {
      case "KeyO":
        ground();
        break;
      case "Period":
        resite();
        break;
      case "Comma":
        uplink();
        break;
      case "Semicolon":
        upgrade();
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
    offEvent?.();
    offEvent = null;
    root.remove();
  };
}
