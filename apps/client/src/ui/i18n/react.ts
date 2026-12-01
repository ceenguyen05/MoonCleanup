import { useSyncExternalStore } from "react";
import { getLocale, listLocales, subscribeLocale, type LocaleId, type LocaleInfo } from "./core";

/** Current locale id; re-renders the caller when the language changes. */
export function useLocale(): LocaleId {
  return useSyncExternalStore(subscribeLocale, getLocale, getLocale);
}

let listCache: { readonly key: string; readonly list: readonly LocaleInfo[] } = { key: "", list: [] };

function snapshotLocales(): readonly LocaleInfo[] {
  const list = listLocales();
  const key = `${getLocale()}|${list.map((info) => info.id).join(",")}`;
  if (key !== listCache.key) listCache = { key, list };
  return listCache.list;
}

/** Locales offered in the picker (stable reference until the set changes). */
export function useLocaleList(): readonly LocaleInfo[] {
  return useSyncExternalStore(subscribeLocale, snapshotLocales, snapshotLocales);
}
