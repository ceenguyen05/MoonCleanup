// Equipment Tuning glue (M4-20): feeds the Equipment panel store from the room host's shift state (solo and online hosts
// both publish `onShiftState`): `upgrade_tree.*` / `fitting.*` from `sharedUpgrades`, owned tools (own `toolsOwned` bit
// mask, catalogue order) and owned vehicles (own `vehicleIds`). Prices come from the sim's `quotePriceLm` when a quote
// source is attached (`setQuote`, fed alongside the menu writer); purchases ride the existing purchase port (a repeat
// purchase of an owned fitting is the sim's free fit / unfit). Quotes are polled only while the panel is open.

import { EQUIPMENT_TREES, FITTING_PREFIX, TREE_NODE_PREFIX, treeOwnerShort } from "@moon-cleanup/game-data";
import type { RoomHost, RoomHostService, ShiftStateView, Unsubscribe } from "@moon-cleanup/shared";
import type { EquipmentIntentPort } from "../ui/equipment/equipment-intents";
import type { EquipmentStore } from "../ui/equipment/equipment-store";

export const EQUIPMENT_QUOTE_POLL_MS = 250;

export interface EquipmentHandle {
  readonly port: EquipmentIntentPort;
  bind(impl: EquipmentIntentPort | null): void;
}

/** Late-bound port: boot creates it before the UiModule exists. Calls before binding do nothing. */
export function createEquipmentHandle(): EquipmentHandle {
  let impl: EquipmentIntentPort | null = null;
  return {
    port: { purchase: (itemId, priceLm) => impl?.purchase(itemId, priceLm) },
    bind: (next) => {
      impl = next;
    },
  };
}

export interface EquipmentWiringOptions {
  readonly win: Pick<Window, "setInterval" | "clearInterval">;
  readonly store: EquipmentStore;
  readonly roomHost: RoomHostService;
  readonly handle: EquipmentHandle;
  /** `PurchasePort.purchase`. */
  readonly purchase: (itemId: string, priceLm?: number) => string | null;
  readonly mySlot: () => number;
}

export interface EquipmentWiring {
  /** Tool ids in catalogue order (bit k of `toolsOwned`). */
  setToolIds(ids: readonly string[]): void;
  /** The sim's quote for the own actor (`MoonRoomSim.quotePriceLm`); `null` = list prices. */
  setQuote(quote: ((itemId: string) => number) | null): void;
  dispose: Unsubscribe;
}

const TREE_IDS: readonly string[] = (() => {
  const ids: string[] = [];
  for (const o of EQUIPMENT_TREES.owners) {
    const tpl = EQUIPMENT_TREES.templates[o.template];
    const short = treeOwnerShort(o.ownerId);
    for (const n of tpl?.nodes ?? []) ids.push(`${TREE_NODE_PREFIX}${short}.${n.key}`);
    for (const f of tpl?.fittings ?? []) ids.push(`${FITTING_PREFIX}${short}.${f.key}`);
  }
  return ids;
})();

export function installEquipmentWiring(o: EquipmentWiringOptions): EquipmentWiring {
  let host: RoomHost | null = null;
  let off: Unsubscribe | null = null;
  let shift: ShiftStateView | null = null;
  let toolIds: readonly string[] = [];
  let quote: ((itemId: string) => number) | null = null;
  let sig = "";

  const publish = (): void => {
    const s = shift;
    if (s === null) return;
    const owned: Record<string, number> = {};
    for (const [k, v] of Object.entries(s.sharedUpgrades)) {
      if (k.startsWith(TREE_NODE_PREFIX) || k.startsWith(FITTING_PREFIX)) owned[k] = v;
    }
    const me = s.players.find((p) => p.slot === o.mySlot());
    const ownerOwned: Record<string, boolean> = {};
    toolIds.forEach((id, k) => {
      if (((me?.toolsOwned ?? 0) & (1 << k)) !== 0) ownerOwned[id] = true;
    });
    for (const v of me?.vehicleIds ?? []) ownerOwned[v] = true;
    const quotes: Record<string, number> = {};
    if (quote !== null && o.store.getState().open) {
      for (const id of TREE_IDS) {
        const q = quote(id);
        if (q > 0) quotes[id] = q;
      }
    }
    const next = JSON.stringify([owned, ownerOwned, quotes]);
    if (next === sig) return;
    sig = next;
    o.store.setEquipmentReadout({ owned, ownerOwned, quotes });
  };

  const bind = (h: RoomHost | null): void => {
    if (h === host) return;
    off?.();
    off = null;
    host = h;
    shift = null;
    sig = "";
    if (h !== null) {
      off = h.onShiftState((s) => {
        shift = s;
        publish();
      });
    }
  };
  bind(o.roomHost.current);
  const offChange = o.roomHost.onChange(bind);

  o.handle.bind({ purchase: (itemId, priceLm) => void o.purchase(itemId, priceLm) });
  const timer = o.win.setInterval(() => {
    if (o.store.getState().open) publish();
  }, EQUIPMENT_QUOTE_POLL_MS);

  return {
    setToolIds(ids) {
      toolIds = ids;
      sig = "";
      publish();
    },
    setQuote(q) {
      quote = q;
      sig = "";
      publish();
    },
    dispose() {
      o.win.clearInterval(timer);
      offChange();
      off?.();
      o.handle.bind(null);
    },
  };
}
