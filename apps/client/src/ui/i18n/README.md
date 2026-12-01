# UI localisation

`../strings.ts` stays the English source of truth (`EN_STRINGS`). `STRINGS` is now a live view of the current locale
built by `createLocalizedStrings` (a path-based Proxy), so existing call sites, including module-level
`const S = STRINGS.menus.settings`, keep working and follow locale changes. `formatString` is unchanged.

- **Lookup:** `t("menus.settings.title", params?)` resolves a dotted key (current locale, then English, then the key).
  Keys that contain dots themselves (`tools.tool.desk_duster`) are fine: keys are built forwards when the tree is flattened.
- **Tables:** `public/locales/<id>.json` is a flat `{ "dotted.key": "text" }` map (or `{ "strings": {...} }`). Loaded lazily
  on `setLocale(id)`; missing or unknown keys fall back to English. `public/locales/manifest.json` lists `{ id, label, dir? }`
  entries for the picker. `englishKeys()` gives the translators' checklist. Tables need human review (no MT shipping text).
- **Pseudo-locale:** `?locale=pseudo` (or any dev build, via the Settings picker). Accents every letter, adds about 40 %
  length by doubling vowels, brackets the text, keeps `{placeholders}`. Test-only, hidden from the picker in production.
- **Switching:** `setLocale()` updates `<html lang/dir>`, remembers the choice (`localStorage mc.locale`; `?locale=` wins and
  is not saved) and `UiRoot` remounts its tree keyed by locale id so every component re-reads its strings.
- **Rules:** do not copy a string or array out of `STRINGS` into a module-level constant (it will not follow the locale);
  hold the subtree (`const S = STRINGS.x`) or read at render time. Set-once exports such as `WAKING_DOT_TIPS` stay English.
