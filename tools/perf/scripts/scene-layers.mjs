// Scene-pass cost per layer (profiling 2026-11-20): one off-screen Chrome page with `?perf=1&passtime=1`, a
// warm-up, then for each named object of the scene (depth `--depth`) hide it, measure the per-pass GPU ms for `--window`
// seconds, show it again. Prints the scene-pass ms with everything shown, and the saving per hidden object.
//   MC_BASE=http://127.0.0.1:5231/ node scene-layers.mjs --query "scale=0.75" --depth 2 --window 3 --warmup 12
/* global window */
import { chromium } from "@playwright/test";
import { OFFSCREEN_CHROME_ARGS } from "./offscreen-chrome-args.mjs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = process.env.MC_BASE ?? "http://127.0.0.1:5231/";
const query = arg("query", "scale=0.75");
const depth = Number(arg("depth", "2"));
const win = Number(arg("window", "3")) * 1000;
const warmup = Number(arg("warmup", "12")) * 1000;
const minTris = Number(arg("mintris", "500"));
const browser = await chromium.launch({
  channel: "chrome",
  headless: false,
  args: [
    ...OFFSCREEN_CHROME_ARGS,
    "--enable-unsafe-webgpu",
    "--enable-features=Vulkan,WebGPU",
    "--ignore-gpu-blocklist",
  ],
});
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
await page.addInitScript("globalThis.__name = globalThis.__name || function (f) { return f; };");
await page.goto(`${BASE}?perf=1&passtime=1&${query}`, { waitUntil: "commit", timeout: 180000 });
await page.waitForFunction(() => window.__mcReady === true, null, { timeout: 240000 });
await page.keyboard.press("Enter").catch(() => {});
await page.mouse.click(960, 540).catch(() => {});
await page.waitForTimeout(warmup);
const measure = async () => {
  await page.evaluate(() => window.__mcPassTimes(true));
  await page.waitForTimeout(win);
  return page.evaluate(() => window.__mcPassTimes());
};
const scenePass = (pt) => pt.rows.filter((r) => r.label.startsWith("mc:scene|")).reduce((a, r) => a + r.ms, 0);
// `--prefix mc:world/mc:look-dust`: only objects under that path (deeper bisects of one layer).
const prefix = arg("prefix", "");
const tree = (await page.evaluate((d) => window.__mcSceneTree(d), depth)).filter(
  (n) => n.visible && n.tris >= minTris && n.path.startsWith(prefix),
);
const base = await measure();
console.log(`[scene-layers] ${query} all shown: scene ${scenePass(base).toFixed(2)} ms, total ${base.totalMs} ms`);
for (const r of base.rows) console.log(`    ${r.ms.toFixed(3).padStart(7)}  ${r.label}`);
for (const n of tree) {
  await page.evaluate((p) => window.__mcHide(p, true), n.path);
  const pt = await measure();
  await page.evaluate((p) => window.__mcHide(p, false), n.path);
  const ref = await measure();
  const d = (scenePass(ref) + scenePass(base)) / 2 - scenePass(pt);
  console.log(
    `  ${d.toFixed(2).padStart(6)} ms scene  ${(ref.totalMs - pt.totalMs).toFixed(2).padStart(6)} ms total  ${String(n.tris).padStart(7)} tris  ${n.path}`,
  );
}
await browser.close();
