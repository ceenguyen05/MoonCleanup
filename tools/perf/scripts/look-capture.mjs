// Look captures (profiling, 2026-11-19): off-screen headed Chrome against the Vite DEV server (the capture
// hooks `window.__mcCapture`, app/dev-capture-hooks.ts, exist only there; `?perf=1` is required).
//   MC_BASE=http://127.0.0.1:5231/ node look-capture.mjs --out <dir> [--radius 4]
// 1-2. Fully cleaned disc next to untouched dust (cleanDisc spiral with the real input state), noon and low sun, camera
//      looking down at the edge.
// 3-4. The Trundle: parked beside the player (after the Motor Pool + Trundle purchase and a summon), then mounted and
//      driven forward ~3 s in third person.
/* global window */
import { chromium } from "@playwright/test";
import { OFFSCREEN_CHROME_ARGS } from "./offscreen-chrome-args.mjs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = process.env.MC_BASE ?? "http://127.0.0.1:5231/";
const out = arg("out", ".");
const radius = Number(arg("radius", "4"));
const only = arg("only", "");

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

async function session(query, run) {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.addInitScript("globalThis.__name = globalThis.__name || function (f) { return f; };");
  page.on("pageerror", (e) => console.log("[pageerror]", String(e).slice(0, 300)));
  await page.goto(`${BASE}?perf=1&${query}`, { waitUntil: "commit", timeout: 180000 });
  await page.waitForFunction(() => window.__mcReady === true, null, { timeout: 240000 });
  // Clock In: Enter / click, then wait for the Solo host + the capture hooks (they install after the sim chunk loads).
  await page.keyboard.press("Enter").catch(() => {});
  await page.mouse.click(960, 540).catch(() => {});
  await page.waitForFunction(() => window.__mcCapture !== undefined, null, { timeout: 120000 });
  await page.evaluate(() => window.__mcCapture.ready);
  await page.evaluate(() => window.__mcPerfHud?.(false)); // keep the F3 HUD out of the shots
  await page.waitForTimeout(1500);
  try {
    await run(page);
  } finally {
    const log = await page.evaluate(() =>
      window.__mcCapture
        ?.log()
        .slice(-25)
        .map((e) => `${e.t} ${e.what}`),
    );
    console.log("[look-capture] log tail:\n  " + (log ?? []).join("\n  "));
    await context.close();
  }
}
const snap = async (page, file) => {
  await page.screenshot({ path: `${out}/${file}` });
  console.log("[look-capture] wrote", file);
};

for (const [name, tod] of [
  ["clean-noon", 900],
  // Sun elevation = 40 sin(pi tod / 1800) (BOREAL_SUN_PATH, 60-minute day): tod 900 = 40 deg, tod 182 = 12.5 deg (low
  // sun; tod 120 was 8.3 deg). `--lowtod <s>` overrides.
  ["clean-lowsun", Number(arg("lowtod", "182"))],
]) {
  if (only && !only.includes("clean")) continue;
  await session(`lm=50000&tod=${tod}&todrate=0`, async (page) => {
    const r = await page.evaluate((rad) => window.__mcCapture.cleanDisc(rad), radius);
    console.log("[look-capture]", name, JSON.stringify(r));
    // Face along the edge, looking down at it.
    await page.evaluate(() => window.__mcCapture.look(0, -0.45));
    await page.waitForTimeout(2500);
    await snap(page, `${name}.png`);
    await page.evaluate(() => window.__mcCapture.look(Math.PI / 2, -0.25));
    await page.waitForTimeout(1500);
    await snap(page, `${name}-wide.png`);
  });
}

if (!only || only.includes("trundle")) {
  await session("lm=50000&tod=600&todrate=0", async (page) => {
    const r1 = await page.evaluate(() => window.__mcCapture.grantAndSummonTrundle(false));
    console.log("[look-capture] summon", JSON.stringify(r1));
    await page.waitForTimeout(2500);
    await snap(page, "trundle-parked.png");
    await page.evaluate(() => window.__mcCapture.look(Math.PI, -0.2));
    await page.waitForTimeout(1500);
    await snap(page, "trundle-parked-behind.png");
    if (!r1.ok) return;
    await page.keyboard.press("v"); // third person
    const r2 = await page.evaluate(() => window.__mcCapture.grantAndSummonTrundle(true));
    console.log("[look-capture] mount", JSON.stringify(r2));
    await page.waitForTimeout(1200);
    const drive = page.evaluate(() => window.__mcCapture.drive(3.5));
    await page.waitForTimeout(2400);
    await snap(page, "trundle-driving.png");
    await drive;
    await page.waitForTimeout(500);
    await snap(page, "trundle-stopped.png");
  });
}
await browser.close();
