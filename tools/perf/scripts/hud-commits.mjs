/* eslint-disable no-undef -- runs inside the browser page context (injected scripts) */
// HUD commit counter (production build). Installs a minimal React DevTools hook before load so react-dom's production
// build reports every root commit, plus a MutationObserver on the HUD root. Reports commits/s and DOM mutations/s over a
// fixed window while walking (`--walk 1`). Usage:
//   MC_BASE=http://127.0.0.1:5241/ node hud-commits.mjs --seconds 15 --warmup 8 --walk 1 --out hud.json
/* global window, document */
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { OFFSCREEN_CHROME_ARGS } from "./offscreen-chrome-args.mjs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = process.env.MC_BASE ?? "http://127.0.0.1:5241/";
const seconds = Number(arg("seconds", "15"));
const warmup = Number(arg("warmup", "8"));
const walk = arg("walk", "0") === "1";
const query = arg("query", "");
const press = arg("press", "");
const out = arg("out", "hud-commits.json");

const browser = await chromium.launch({ channel: "chrome", headless: false, args: [...OFFSCREEN_CHROME_ARGS] });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
await page.addInitScript(() => {
  globalThis.__name = globalThis.__name || ((f) => f);
  const c = { prev: new Set(), names: {}, commits: 0, muts: 0, mutHud: 0 };
  window.__hudc = c;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onCommitFiberRoot: (_id, root) => {
      c.commits++;
      // A fiber that bailed out keeps its object (and stale flags); a re-rendered one is a new object. Count only fibers
      // that were not in the previous commit's tree.
      const cur = new Set();
      const stack = [root.current];
      while (stack.length) {
        const f = stack.pop();
        cur.add(f);
        if (f.child) stack.push(f.child);
        if (f.sibling) stack.push(f.sibling);
        if ((f.flags & 1) !== 0 && !c.prev.has(f) && typeof f.type === "function") {
          const n = f.type.displayName || f.type.name || "anon";
          c.names[n] = (c.names[n] || 0) + 1;
        }
      }
      c.prev = cur;
    },
    onCommitFiberUnmount: () => {},
    onPostCommitFiberRoot: () => {},
    checkDCE: () => {},
  };
  const start = () => {
    const mo = new MutationObserver((list) => {
      for (const m of list) {
        c.muts++;
        if (
          m.target.closest?.("[data-testid=hud-compass]") ||
          m.target.parentElement?.closest?.("[data-testid=hud-compass]")
        )
          c.mutHud++;
      }
    });
    mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  };
  if (document.documentElement) start();
  else document.addEventListener("DOMContentLoaded", start);
});
await page.goto(`${BASE}?perf=1${query === "" ? "" : "&" + query}`, { waitUntil: "commit", timeout: 180000 });
await page.waitForFunction(() => window.__mcReady === true, null, { timeout: 240000 });
await page.keyboard.press("Enter").catch(() => {});
await page.mouse.click(960, 540).catch(() => {});
await page.waitForTimeout(warmup * 1000);
if (walk) await page.keyboard.down("w");
const a = await page.evaluate(() => JSON.parse(JSON.stringify({ ...window.__hudc, prev: undefined })));
const buckets = [];
let prev = a.commits;
for (let i = 0; i < seconds; i++) {
  if (press !== "" && i === Math.floor(seconds / 2)) await page.keyboard.press(press).catch(() => {});
  await page.waitForTimeout(1000);
  const now = await page.evaluate(() => window.__hudc.commits);
  buckets.push(now - prev);
  prev = now;
}
const b = await page.evaluate(() => JSON.parse(JSON.stringify({ ...window.__hudc, prev: undefined })));
for (const k of Object.keys(b.names)) b.names[k] -= a.names[k] ?? 0;
const res = {
  seconds,
  walk,
  commitsPerS: (b.commits - a.commits) / seconds,
  domMutationsPerS: (b.muts - a.muts) / seconds,
  compassMutationsPerS: (b.mutHud - a.mutHud) / seconds,
  commitsPerSecondBuckets: buckets,
  rendersByComponent: Object.fromEntries(
    Object.entries(b.names)
      .sort((x, y) => y[1] - x[1])
      .slice(0, 25),
  ),
  chrome: browser.version(),
};
writeFileSync(out, JSON.stringify(res, null, 2));
console.log(JSON.stringify(res));
await browser.close();
