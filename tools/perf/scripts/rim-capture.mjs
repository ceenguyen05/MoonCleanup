// Rim captures (gameplay-systems, 2026-11-20 real sim relief): walk up and over the Old Basin's east rim, then drive the
// Trundle over it. Prints the sim height of the feet along the way (|feet| - R) so a capture proves the climb.
//   MC_BASE=http://127.0.0.1:5232/ node rim-capture.mjs --out <dir>
/* global window */
import { chromium } from "@playwright/test";
import { OFFSCREEN_CHROME_ARGS } from "./offscreen-chrome-args.mjs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = process.env.MC_BASE ?? "http://127.0.0.1:5232/";
const out = arg("out", ".");
const only = arg("only", "");
// Old Basin: centre (-210, 36) m from Boreal, radius 30 m, crest 2.4 m. Start on the east apron, head west.
const START = [Number(arg("east", "-150")), Number(arg("north", "36"))];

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
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.addInitScript("globalThis.__name = globalThis.__name || function (f) { return f; };");
  page.on("pageerror", (e) => console.log("[pageerror]", String(e).slice(0, 300)));
  await page.goto(`${BASE}?perf=1&${query}`, { waitUntil: "commit", timeout: 180000 });
  await page.waitForFunction(() => window.__mcReady === true, null, { timeout: 240000 });
  await page.keyboard.press("Enter").catch(() => {});
  await page.mouse.click(800, 450).catch(() => {});
  await page.waitForFunction(() => window.__mcCapture !== undefined, null, { timeout: 120000 });
  await page.evaluate(() => window.__mcCapture.ready);
  await page.evaluate(() => window.__mcPerfHud?.(false));
  await page.waitForTimeout(1500);
  try {
    await run(page);
  } finally {
    const log = await page.evaluate(() =>
      window.__mcCapture
        ?.log()
        .slice(-12)
        .map((e) => `${e.t} ${e.what}`),
    );
    console.log("[rim-capture] log tail:\n  " + (log ?? []).join("\n  "));
    await context.close();
  }
}
const snap = async (page, file) => {
  await page.screenshot({ path: `${out}/${file}` });
  console.log("[rim-capture] wrote", file);
};
const pos = (page) =>
  page.evaluate(() => {
    const p = window.__mcCapture.localPos();
    const f = window.__mcCapture.status().feet;
    return { e: +p.eastM.toFixed(1), n: +p.northM.toFixed(1), h: +(Math.hypot(f[0], f[1], f[2]) - 2000).toFixed(2) };
  });

/** Teleports to START and turns to face west (yaw found by a probe step). */
async function goStart(page) {
  await page.evaluate(([e, n]) => window.__mcCapture.teleportLocal(e, n), START);
  await page.waitForTimeout(1200);
  // Yaw 0 = the sim frame's north, clockwise: west is about -pi/2. Probe and correct by the observed heading.
  let yaw = -Math.PI / 2;
  for (let i = 0; i < 2; i++) {
    await page.evaluate((y) => window.__mcCapture.faceYaw(y, -0.15), yaw);
    const a = await pos(page);
    await page.keyboard.down("KeyW");
    await page.waitForTimeout(500);
    await page.keyboard.up("KeyW");
    await page.waitForTimeout(400);
    const b = await pos(page);
    const heading = Math.atan2(b.e - a.e, b.n - a.n); // 0 = north, +pi/2 = east (outpost frame)
    yaw += -Math.PI / 2 - heading;
  }
  await page.evaluate(([e, n]) => window.__mcCapture.teleportLocal(e, n), START);
  await page.waitForTimeout(1200);
  await page.evaluate((y) => window.__mcCapture.faceYaw(y, -0.12), yaw);
  return yaw;
}

if (!only || only.includes("walk")) {
  await session("tod=500&todrate=0", async (page) => {
    await page.keyboard.press("v"); // third person
    const yaw = await goStart(page);
    await page.waitForTimeout(1500);
    console.log("[rim-capture] start", JSON.stringify(await pos(page)), "yaw", yaw.toFixed(3));
    await snap(page, "rim-walk-0-apron.png");
    await page.keyboard.down("KeyW");
    const trace = [];
    for (let i = 0; i < 40; i++) {
      await page.waitForTimeout(250);
      const p = await pos(page);
      trace.push(p);
      if (i === 15) await snap(page, "rim-walk-1-climb.png");
      if (i === 24) await snap(page, "rim-walk-2-crest.png");
    }
    await page.keyboard.up("KeyW");
    await page.waitForTimeout(800);
    await snap(page, "rim-walk-3-inside.png");
    // Look back up at the inner wall.
    await page.evaluate((y) => window.__mcCapture.faceYaw(y + Math.PI, -0.05), yaw);
    await page.waitForTimeout(1500);
    await snap(page, "rim-walk-4-inner-wall.png");
    console.log("[rim-capture] walk trace (e, n, h):", trace.map((p) => `${p.e},${p.n},${p.h}`).join(" | "));
  });
}

if (!only || only.includes("drive")) {
  await session("lm=50000&tod=500&todrate=0", async (page) => {
    await page.keyboard.press("v");
    const yaw = await goStart(page);
    const r = await page.evaluate(() => window.__mcCapture.grantAndSummonTrundle(true));
    console.log("[rim-capture] summon+mount", JSON.stringify(r));
    await page.waitForTimeout(1500);
    await page.evaluate((y) => window.__mcCapture.faceYaw(y, -0.15), yaw);
    await page.waitForTimeout(800);
    console.log("[rim-capture] drive start", JSON.stringify(await pos(page)));
    await snap(page, "rim-drive-0-start.png");
    const drive = page.evaluate(() => window.__mcCapture.drive(9));
    const trace = [];
    for (let i = 0; i < 34; i++) {
      await page.waitForTimeout(250);
      trace.push(await pos(page));
      if (i === 10) await snap(page, "rim-drive-1-climb.png");
      if (i === 18) await snap(page, "rim-drive-2-crest.png");
      if (i === 28) await snap(page, "rim-drive-3-inside.png");
    }
    await drive;
    console.log("[rim-capture] drive trace (e, n, h):", trace.map((p) => `${p.e},${p.n},${p.h}`).join(" | "));
  });
}
await browser.close();
