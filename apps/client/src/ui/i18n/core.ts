// Runtime localisation core (React-free, no import of ../strings: strings.ts registers its English tree here).
// See ./README.md for the approach. Everything here is UI-layer only; the sim never sees a locale.

export type LocaleId = string;

export interface LocaleInfo {
  readonly id: LocaleId;
  /** Endonym shown in the picker (never translated). */
  readonly label: string;
  /** Text direction for `<html dir>`. */
  readonly dir: "ltr" | "rtl";
  /** BCP-47 tag for `<html lang>`. */
  readonly htmlLang: string;
  /** English and the pseudo-locale ship inside the bundle; every other locale is a JSON table loaded on demand. */
  readonly builtin: boolean;
  /** Layout-test locales are hidden from the picker unless enabled (`?locale=pseudo` or a dev build). */
  readonly testOnly: boolean;
}

export const DEFAULT_LOCALE: LocaleId = "en";
export const PSEUDO_LOCALE: LocaleId = "pseudo";
const STORAGE_KEY = "mc.locale";
const LOCALE_ID_PATTERN = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

/** Flat table shipped as `public/locales/<id>.json`: dotted STRINGS key to translated text (see `flattenTree`). */
export type LocaleTable = Readonly<Record<string, string>>;

// ---- registry ---------------------------------------------------------------------------------------------------

const registry = new Map<LocaleId, LocaleInfo>();
registry.set(DEFAULT_LOCALE, {
  id: DEFAULT_LOCALE,
  label: "English",
  dir: "ltr",
  htmlLang: "en",
  builtin: true,
  testOnly: false,
});
registry.set(PSEUDO_LOCALE, {
  id: PSEUDO_LOCALE,
  label: "Pseudo-locale (layout test)",
  dir: "ltr",
  htmlLang: "en-XA",
  builtin: true,
  testOnly: true,
});

let testLocalesEnabled = false;

/** Registers a table locale (from `public/locales/manifest.json` or a test). Ignores bad ids and built-ins. */
export function registerLocale(info: Partial<LocaleInfo> & { readonly id: LocaleId; readonly label: string }): boolean {
  if (!LOCALE_ID_PATTERN.test(info.id) || registry.get(info.id)?.builtin === true) return false;
  registry.set(info.id, {
    id: info.id,
    label: info.label,
    dir: info.dir ?? "ltr",
    htmlLang: info.htmlLang ?? info.id,
    builtin: false,
    testOnly: info.testOnly ?? false,
  });
  emit();
  return true;
}

export function getLocaleInfo(id: LocaleId): LocaleInfo | undefined {
  return registry.get(id);
}

/** Locales to offer in the picker. Test-only locales appear when enabled or currently selected. */
export function listLocales(): readonly LocaleInfo[] {
  return [...registry.values()].filter((info) => !info.testOnly || testLocalesEnabled || info.id === current);
}

// ---- tree helpers -----------------------------------------------------------------------------------------------

type PlainObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is PlainObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Maps every string leaf (arrays use their index as a path segment) and clones the containers. */
function mapTree(node: unknown, key: string, leaf: (key: string, text: string) => string): unknown {
  if (typeof node === "string") return leaf(key, node);
  if (Array.isArray(node)) {
    return node.map((child: unknown, index) => mapTree(child, key === "" ? String(index) : `${key}.${index}`, leaf));
  }
  if (isPlainObject(node)) {
    const out: PlainObject = {};
    for (const name of Object.keys(node)) out[name] = mapTree(node[name], key === "" ? name : `${key}.${name}`, leaf);
    return out;
  }
  return node;
}

/** Dotted-key to text for every string leaf. Keys that themselves contain dots (`tool.desk_duster`) are fine: the key is
 * built forwards, so lookups never have to guess where the segments split. */
export function flattenTree(root: unknown): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  mapTree(root, "", (key, text) => {
    out.set(key, text);
    return text;
  });
  return out;
}

// ---- pseudo-locale ----------------------------------------------------------------------------------------------

const ACCENTS: Readonly<Record<string, string>> = {
  a: "á",
  b: "ƀ",
  c: "ç",
  d: "ð",
  e: "é",
  f: "ƒ",
  g: "ĝ",
  h: "ĥ",
  i: "í",
  j: "ĵ",
  k: "ķ",
  l: "ļ",
  m: "ɱ",
  n: "ñ",
  o: "ö",
  p: "þ",
  q: "ǫ",
  r: "ŕ",
  s: "š",
  t: "ţ",
  u: "ü",
  v: "ṽ",
  w: "ŵ",
  x: "ẋ",
  y: "ý",
  z: "ž",
  A: "Á",
  B: "Ɓ",
  C: "Ç",
  D: "Ð",
  E: "É",
  F: "Ƒ",
  G: "Ĝ",
  H: "Ĥ",
  I: "Í",
  J: "Ĵ",
  K: "Ķ",
  L: "Ĺ",
  M: "Ṁ",
  N: "Ñ",
  O: "Ö",
  P: "Þ",
  Q: "Ǫ",
  R: "Ŕ",
  S: "Š",
  T: "Ţ",
  U: "Ü",
  V: "Ṽ",
  W: "Ŵ",
  X: "Ẋ",
  Y: "Ý",
  Z: "Ž",
};
const VOWELS = "aeiouAEIOU";
const PSEUDO_GROWTH = 0.4;

/**
 * Accented, lengthened (+40 % letters, by doubling vowels so word breaks stay realistic), bracketed text for layout
 * testing. `{placeholders}` are untouched; strings with no letters (glyphs, bare numbers) are left alone.
 */
export function pseudoLocalize(text: string): string {
  const parts = text.split(/(\{\w+\})/);
  let letters = 0;
  for (const part of parts) if (!part.startsWith("{")) letters += part.replace(/[^A-Za-z]/g, "").length;
  if (letters === 0) return text;
  let extra = Math.max(1, Math.ceil(letters * PSEUDO_GROWTH));
  let body = "";
  for (const part of parts) {
    if (part.startsWith("{") && part.endsWith("}")) {
      body += part;
      continue;
    }
    for (const ch of part) {
      const accented = ACCENTS[ch] ?? ch;
      body += accented;
      if (extra > 0 && VOWELS.includes(ch)) {
        body += accented.toLowerCase();
        extra -= 1;
      }
    }
  }
  if (extra > 0) body += "~".repeat(extra);
  return `[${body}]`;
}

// ---- trees per locale -------------------------------------------------------------------------------------------

let english: unknown = {};
let englishFlat: ReadonlyMap<string, string> = new Map();
const tables = new Map<LocaleId, LocaleTable>();
const trees = new Map<LocaleId, unknown>();
const flats = new Map<LocaleId, ReadonlyMap<string, string>>();

/** Called once by strings.ts with the English source of truth. */
export function registerEnglishTree(tree: unknown): void {
  english = tree;
  englishFlat = flattenTree(tree);
  trees.clear();
  flats.clear();
}

function treeFor(id: LocaleId): unknown {
  if (id === DEFAULT_LOCALE) return english;
  const cached = trees.get(id);
  if (cached !== undefined) return cached;
  let built: unknown;
  if (id === PSEUDO_LOCALE) {
    built = mapTree(english, "", (_key, text) => pseudoLocalize(text));
  } else {
    const table = tables.get(id);
    built =
      table === undefined
        ? english
        : mapTree(english, "", (key, text) => {
            const hit = Object.hasOwn(table, key) ? table[key] : undefined;
            return typeof hit === "string" && hit !== "" ? hit : text; // missing key: English
          });
  }
  trees.set(id, built);
  return built;
}

function flatFor(id: LocaleId): ReadonlyMap<string, string> {
  if (id === DEFAULT_LOCALE) return englishFlat;
  const cached = flats.get(id);
  if (cached !== undefined) return cached;
  const flat = flattenTree(treeFor(id));
  flats.set(id, flat);
  return flat;
}

/** Interpolates `{name}` placeholders (same contract as `formatString` in strings.ts). */
export function interpolate(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match));
}

/** Looks a dotted key up in the current locale, falling back to English, then to the key itself. */
export function translate(key: string, values?: Readonly<Record<string, string | number>>): string {
  const text = flatFor(current).get(key) ?? englishFlat.get(key) ?? key;
  return values === undefined ? text : interpolate(text, values);
}

/** True when the key exists in the English source tree. */
export function hasKey(key: string): boolean {
  return englishFlat.has(key);
}

/** Keys of the English tree (translators' checklist; `scripts`/tests can diff a table against this). */
export function englishKeys(): readonly string[] {
  return [...englishFlat.keys()];
}

// ---- locale-aware STRINGS proxy ---------------------------------------------------------------------------------

const proxies = new Map<string, object>();

function resolveNode(path: readonly string[]): unknown {
  let node = treeFor(current);
  for (const segment of path) {
    if (!isPlainObject(node)) return undefined;
    node = node[segment];
  }
  return node;
}

function proxyAt(path: readonly string[]): object {
  const id = path.join("\u0000");
  const cached = proxies.get(id);
  if (cached !== undefined) return cached;
  const handler: ProxyHandler<object> = {
    get(_target, prop) {
      if (typeof prop === "symbol") return undefined;
      const node = resolveNode(path);
      if (!isPlainObject(node) || !Object.hasOwn(node, prop)) return undefined;
      const value = node[prop];
      return isPlainObject(value) ? proxyAt([...path, prop]) : value;
    },
    has(_target, prop) {
      const node = resolveNode(path);
      return isPlainObject(node) && typeof prop === "string" && Object.hasOwn(node, prop);
    },
    ownKeys() {
      const node = resolveNode(path);
      return isPlainObject(node) ? Object.keys(node) : [];
    },
    getOwnPropertyDescriptor(_target, prop) {
      const node = resolveNode(path);
      if (typeof prop !== "string" || !isPlainObject(node) || !Object.hasOwn(node, prop)) return undefined;
      const value = node[prop];
      return {
        value: isPlainObject(value) ? proxyAt([...path, prop]) : value,
        enumerable: true,
        configurable: true,
        writable: false,
      };
    },
    set: () => false,
    defineProperty: () => false,
    deleteProperty: () => false,
  };
  const proxy = new Proxy({}, handler);
  proxies.set(id, proxy);
  return proxy;
}

/**
 * Wraps the English tree in a live view of the current locale. Property reads resolve at access time, so call sites
 * (including module-level `const S = STRINGS.menus.settings`) keep working and follow locale changes. Arrays and leaf
 * strings are returned as plain values of the current locale (do not cache them across a locale switch).
 */
export function createLocalizedStrings<T extends object>(englishTree: T): T {
  registerEnglishTree(englishTree);
  return proxyAt([]) as T;
}

// ---- current locale store ---------------------------------------------------------------------------------------

let current: LocaleId = DEFAULT_LOCALE;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

export function getLocale(): LocaleId {
  return current;
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function applyDocument(id: LocaleId): void {
  if (typeof document === "undefined") return;
  const info = registry.get(id);
  document.documentElement.lang = info?.htmlLang ?? id;
  document.documentElement.dir = info?.dir ?? "ltr";
}

function readStorage(): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStorage(id: LocaleId): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (id === DEFAULT_LOCALE) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Private mode or quota: the locale just is not remembered.
  }
}

// ---- table loading ----------------------------------------------------------------------------------------------

export type LocaleFetcher = (url: string) => Promise<{ readonly ok: boolean; json(): Promise<unknown> }>;
let fetcher: LocaleFetcher | undefined;

/** Test hook: replace `fetch` for table and manifest loading. */
export function setLocaleFetcher(next: LocaleFetcher | undefined): void {
  fetcher = next;
}

function localeUrl(file: string): string {
  const base = typeof import.meta !== "undefined" ? (import.meta.env?.BASE_URL ?? "/") : "/";
  return `${base.endsWith("/") ? base : `${base}/`}locales/${file}`;
}

async function fetchJson(file: string): Promise<unknown> {
  const run: LocaleFetcher | undefined = fetcher ?? (typeof fetch === "function" ? (url) => fetch(url) : undefined);
  if (run === undefined) throw new Error("no fetch available");
  const response = await run(localeUrl(file));
  if (!response.ok) throw new Error(`locale file ${file} not found`);
  return response.json();
}

function parseTable(raw: unknown): LocaleTable | null {
  if (!isPlainObject(raw)) return null;
  // Accept either a bare flat table or `{ "strings": { ... } }`.
  const source = isPlainObject(raw["strings"]) ? raw["strings"] : raw;
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const key of Object.keys(source)) {
    const value = source[key];
    if (typeof value === "string" && englishFlat.has(key)) out[key] = value; // unknown keys are dropped
  }
  return out;
}

/** Fetches `public/locales/manifest.json` (`{ "locales": [{ "id", "label", "dir"? }] }`) and registers the entries. */
export async function loadLocaleManifest(): Promise<void> {
  try {
    const raw = await fetchJson("manifest.json");
    const list = isPlainObject(raw) && Array.isArray(raw["locales"]) ? (raw["locales"] as unknown[]) : [];
    for (const entry of list) {
      if (!isPlainObject(entry) || typeof entry["id"] !== "string" || typeof entry["label"] !== "string") continue;
      registerLocale({
        id: entry["id"],
        label: entry["label"],
        ...(entry["dir"] === "rtl" ? { dir: "rtl" as const } : {}),
        ...(typeof entry["htmlLang"] === "string" ? { htmlLang: entry["htmlLang"] } : {}),
      });
    }
  } catch {
    // No manifest (or a dev-server HTML fallback): English only.
  }
}

/** Loads one table locale's JSON (idempotent). Resolves false when it cannot be fetched or parsed. */
export async function loadLocaleTable(id: LocaleId): Promise<boolean> {
  if (tables.has(id)) return true;
  if (!LOCALE_ID_PATTERN.test(id)) return false;
  try {
    const table = parseTable(await fetchJson(`${id}.json`));
    if (table === null) return false;
    tables.set(id, table);
    trees.delete(id);
    flats.delete(id);
    return true;
  } catch {
    return false;
  }
}

/**
 * Switches the UI language. Built-ins switch synchronously; others load their table first. On failure the current
 * locale is kept and false is returned. `persist` remembers the choice in localStorage.
 */
export async function setLocale(id: LocaleId, persist = true): Promise<boolean> {
  const info = registry.get(id);
  if (info === undefined) return false;
  if (!info.builtin && !(await loadLocaleTable(id))) return false;
  if (id === current) return true;
  current = id;
  applyDocument(id);
  if (persist) writeStorage(id);
  emit();
  return true;
}

/** Resolves the starting locale: `?locale=` wins (and enables test locales), then the remembered choice. */
function initLocale(): void {
  let search = "";
  try {
    search = typeof window !== "undefined" ? window.location.search : "";
  } catch {
    search = "";
  }
  const flag = new URLSearchParams(search).get("locale");
  const dev = typeof import.meta !== "undefined" && import.meta.env?.DEV === true;
  testLocalesEnabled = dev || flag === PSEUDO_LOCALE;
  const wanted = flag ?? readStorage();
  if (wanted === null || wanted === DEFAULT_LOCALE) {
    applyDocument(current);
    return;
  }
  const info = registry.get(wanted);
  if (info?.builtin === true) {
    if (info.testOnly && !testLocalesEnabled) return;
    current = wanted;
    applyDocument(current);
    return;
  }
  // A remembered table locale: register it provisionally, then load; falls back to English if the file is gone.
  if (LOCALE_ID_PATTERN.test(wanted)) {
    registry.set(wanted, { id: wanted, label: wanted, dir: "ltr", htmlLang: wanted, builtin: false, testOnly: false });
    void loadLocaleManifest()
      .then(() => setLocale(wanted, flag === null))
      .then((ok) => {
        if (!ok) {
          registry.delete(wanted);
          emit();
        }
      });
  }
}

initLocale();
