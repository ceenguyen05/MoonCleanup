/* eslint-disable no-undef -- runs inside the browser page context (injected scripts) */
// Stall hunt (profiling 2026-11-19): CDP Tracing (gpu/devtools.timeline/v8/cc/viz) around walk + V + sweep + V.
//   MC_BASE=http://127.0.0.1:5242/ node stall-trace.mjs --warmup 1 --trace 1 --out /tmp/t/trace.json
/* global window, requestAnimationFrame */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { OFFSCREEN_CHROME_ARGS } from "./offscreen-chrome-args.mjs";
const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = process.env.MC_BASE ?? "http://127.0.0.1:5231/";
const warmup = Number(arg("warmup", "1"));
const doTrace = arg("trace", "0") === "1";
const out = arg("out", "/tmp/t/trace.json");
const query = arg("query", "");
const browser = await chromium.launch({
  channel: "chrome",
  headless: false,
  args: [
    ...OFFSCREEN_CHROME_ARGS,
    "--enable-unsafe-webgpu",
    "--enable-features=Vulkan,WebGPU",
    "--ignore-gpu-blocklist",
    "--force_high_performance_gpu",
  ],
});
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
await page.addInitScript("globalThis.__name = globalThis.__name || function (f) { return f; };");
await page.addInitScript(() => {
  const h = { list: [], prev: performance.now(), marks: [] };
  window.__g = h;
  const tick = (t) => {
    const d = t - h.prev;
    h.prev = t;
    if (d > 100) h.list.push([Math.round(t), Math.round(d)]);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
await page.addInitScript(() => {
  window.__mut = [];
  const mo = new MutationObserver((l) => {
    let n = 0,
      d = "";
    for (const m of l) {
      n += m.addedNodes.length;
      if (!d && m.addedNodes.length) d = (m.addedNodes[0].className || m.addedNodes[0].nodeName) + "";
    }
    if (n > 0) window.__mut.push([Math.round(performance.now()), n, String(d).slice(0, 60)]);
  });
  document.addEventListener("DOMContentLoaded", () => mo.observe(document.body, { childList: true, subtree: true }));
});
await page.addInitScript({ path: fileURLToPath(new URL("./gpu-calls-probe.js", import.meta.url)) });
const cdp = await page.context().newCDPSession(page);
await page.goto(`${BASE}?perf=1${query ? "&" + query : ""}`, { waitUntil: "commit", timeout: 180000 });
await page.waitForFunction(() => window.__mcReady === true, null, { timeout: 240000 });
await page.waitForTimeout(Number(arg("prewait", "0")) * 1000);
const events = [];
if (doTrace) {
  cdp.on("Tracing.dataCollected", (d) => events.push(...d.value));
  await cdp.send("Tracing.start", {
    categories:
      "webgpu,dawn,disabled-by-default-webgpu,disabled-by-default-dawn,gpu,disabled-by-default-gpu.service,devtools.timeline,v8,cc,viz,disabled-by-default-devtools.timeline,blink.user_timing",
    transferMode: "ReportEvents",
  });
}
if (arg("prof", "0") === "1") {
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 300 });
  await cdp.send("Profiler.start");
}
const mark = (n) =>
  page.evaluate((n) => {
    window.__g.marks.push([n, Math.round(performance.now())]);
    performance.mark("MC_" + n);
  }, n);
if (arg("enter", "1") === "1") await page.keyboard.press("Enter").catch(() => {});
if (arg("click", "1") === "1") await page.mouse.click(960, 540).catch(() => {});
await mark("start");
await page.waitForTimeout(warmup * 1000);
await mark("walk");
await page.keyboard.down("w");
await page.waitForTimeout(Number(arg("vat", "3")) * 1000);
await mark("V1");
await page.keyboard.press("v");
await page.waitForTimeout(3000);
await mark("sweep");
await page.mouse.down();
await page.mouse.move(1160, 540, { steps: 20 });
await page.waitForTimeout(1500);
await page.mouse.up();
await mark("V2");
await page.keyboard.press("v");
await page.waitForTimeout(3000);
await page.keyboard.up("w");
if (doTrace) {
  const done = new Promise((r) => cdp.once("Tracing.tracingComplete", r));
  await cdp.send("Tracing.end");
  await done;
  writeFileSync(out, JSON.stringify(events));
}
if (arg("prof", "0") === "1") {
  const { profile } = await cdp.send("Profiler.stop");
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const lab = (n) =>
    (n.callFrame.functionName || "(anon)") +
    " " +
    (n.callFrame.url.split("/").pop()?.split("?")[0] ?? "") +
    ":" +
    (n.callFrame.lineNumber + 1);
  let t = 0,
    start = -1,
    busy = 0,
    idle = 0,
    mem = [];
  const bursts = [];
  const flush = () => {
    if (start >= 0 && busy > 150000) bursts.push({ start, busy, mem });
    start = -1;
    busy = 0;
    idle = 0;
    mem = [];
  };
  for (let i = 0; i < profile.samples.length; i++) {
    const us = profile.timeDeltas[i] ?? 0;
    t += us;
    const nn = byId.get(profile.samples[i]);
    if (nn.callFrame.functionName === "(idle)") {
      idle += us;
      if (idle > 4000) flush();
      continue;
    }
    idle = 0;
    if (start < 0) start = t;
    busy += us;
    mem.push([profile.samples[i], us]);
  }
  flush();
  for (const b of bursts) {
    const inc = new Map();
    for (const [id, us] of b.mem) {
      const seen = new Set();
      for (let c = id; c !== undefined; c = parent.get(c)) {
        const l = lab(byId.get(c));
        if (seen.has(l)) continue;
        seen.add(l);
        inc.set(l, (inc.get(l) ?? 0) + us);
      }
    }
    console.log("BURST at+" + Math.round(b.start / 1000) + "ms busy=" + Math.round(b.busy / 1000));
    for (const [l, us] of [...inc.entries()].sort((a, b2) => b2[1] - a[1]).slice(0, 24))
      console.log("   ", Math.round(us / 1000), l);
  }
}
const g = await page.evaluate(() => window.__g);
if (arg("calls", "0") === "1") {
  const calls = await page.evaluate(() => window.__gpuCalls);
  const t0 = g.marks[0][1];
  for (const c of calls)
    if (c[0] > t0 - 200 && c[0] < t0 + 2000 && (c[1] > 5 || /Texture|Buffer|Pipeline|Shader/.test(c[2])))
      console.log("CALL", c[0] - t0, c[1], c[2], c[3]);
  const tot = {};
  for (const c of calls)
    if (c[0] > t0 - 200 && c[0] < t0 + 2000) {
      tot[c[2]] = tot[c[2]] || [0, 0];
      tot[c[2]][0]++;
      tot[c[2]][1] += c[1];
    }
  console.log("TOT", JSON.stringify(tot));
}
const o = g.marks.map(([n, t]) => `${n}@${t}`).join(" ");
console.log("marks", o);
console.log("mut", JSON.stringify(await page.evaluate(() => window.__mut)));
console.log("gaps>100", JSON.stringify(g.list));
const gaps250 = g.list.filter(([t, d]) => t > g.marks[0][1] && d > 250).length;
console.log("GAPS>250 after start:", gaps250);
await browser.close();
