// Which shelf the Requisitions Desk shows: a hall counter opens it on its own goods, the Shift menu on everything.
// UI-local and transient: closing the Desk clears it.

import { useSyncExternalStore } from "react";
import type { UiDeskItem } from "@moon-cleanup/shared";

export type DeskFocus = "tool" | "gear";

let focus: DeskFocus | null = null;
const listeners = new Set<() => void>();

export function setDeskFocus(next: DeskFocus | null): void {
  if (next === focus) return;
  focus = next;
  for (const l of [...listeners]) l();
}

export const getDeskFocus = (): DeskFocus | null => focus;

/** The Desk rows of `shelf` (all rows without one). */
export function shelfItems(items: readonly UiDeskItem[], shelf: DeskFocus | null): readonly UiDeskItem[] {
  return shelf === null ? items : items.filter((item) => item.category === shelf);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useDeskFocus(): DeskFocus | null {
  return useSyncExternalStore(subscribe, getDeskFocus, getDeskFocus);
}
