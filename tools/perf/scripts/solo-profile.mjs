// Solo game frame profile (profiling, 2026-11-19). Off-screen headed Chrome (real GPU, no popup), the default
// Solo launch with `?perf=1`, a fixed warm-up then a fixed window: rAF intervals (avg/p95/p99/max, hitches > 33 ms /
// > 50 ms), the debug module's `__mcStats()` (per-step CPU ms, draws, tris, pipelines after warm-up), and optionally a
// CDP CPU sampling profile of the main thread (top self-time functions).
//   MC_BASE=http://127.0.0.1:5231/ node solo-profile.mjs --query "backend=webgpu" --seconds 15 --warmup 8 --profile 1 --walk 1 --out f.json
/* global window, requestAnimationFrame */
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { OFFSCREEN_CHROME_ARGS } from "./offscreen-chrome-args.mjs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = process.env.MC_BASE ?? "http://127.0.0.1:5231/";
const query = arg("query", "");
const seconds = Number(arg("seconds", "15"));
const warmup = Number(arg("warmup", "8"));
const doProfile = arg("profile", "0") === "1";
const walk = arg("walk", "0") === "1";
// `--press v`: a key tapped at the window's midpoint (e.g. the third-person toggle).
const press = arg("press", "");
const out = arg("out", "solo-profile.json");
// `--passes 1`: adds `passtime=1` to the URL and prints the per-pass GPU ms (`__mcPassTimes`) of the measured window.
const passes = arg("passes", "0") === "1";
const width = Number(arg("w", "1920"));
const height = Number(arg("h", "1080"));

const browser = await chromium.launch({
  channel: "chrome",
  headless: false,
  args: [
    ...OFFSCREEN_CHROME_ARGS,
    "--enable-unsafe-webgpu",
    "--enable-features=Vulkan,WebGPU",
    "--ignore-gpu-blocklist",
    "--force_high_performance_gpu",
    "--enable-precise-memory-info",
  ],
});
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
await page.addInitScript("globalThis.__name = globalThis.__name || function (f) { return f; };");
const warn = [];
const pipetrace = [];
const tStart = Date.now();
page.on("console", (m) => {
  const text = m.text();
  // `?pipetrace=1` lines (render module): every pipeline created, with ms since navigation.
  if (text.startsWith("[pipetrace]") || text.includes("pipelines ready") || text.includes("after warm-up")) {
    if (pipetrace.length < 400) pipetrace.push(`${Date.now() - tStart} ${text.slice(0, 300)}`);
    return;
  }
  if ((m.type() === "warning" || m.type() === "error") && warn.length < 40) warn.push(text.slice(0, 240));
});
page.on("pageerror", (e) => warn.length < 40 && warn.push("pageerror: " + String(e).slice(0, 240)));
const cdp = await page.context().newCDPSession(page);
const tNav = Date.now();
const sep = query === "" ? "" : "&";
// Boot hitch log from the very first frame: every rAF interval > 50 ms with its time since navigation. Installed as an
// init script (an evaluate right after `goto` can land in the pre-navigation context).
await page.addInitScript(() => {
  const h = { list: [], prev: performance.now() };
  window.__bootHitches = h;
  const tick = (t) => {
    const d = t - h.prev;
    h.prev = t;
    if (d > 50 && h.list.length < 200) h.list.push([Math.round(t), Math.round(d)]);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
await page.goto(`${BASE}?perf=1${passes ? "&passtime=1" : ""}${sep}${query}`, { waitUntil: "commit", timeout: 180000 });
await page.waitForFunction(() => window.__mcReady === true, null, { timeout: 240000 });
const readyMs = Date.now() - tNav;
// Clock In / any start button: press Enter and click the canvas so the game takes focus.
await page.keyboard.press("Enter").catch(() => {});
await page.mouse.click(width / 2, height / 2).catch(() => {});
await page.waitForTimeout(warmup * 1000);
if (walk) await page.keyboard.down("w");
await page.evaluate(() => {
  window.__mcStatsReset?.();
  window.__mcPassTimes?.(true);
  const s = { d: [], prev: performance.now() };
  window.__win = s;
  const tick = (t) => {
    s.d.push(t - s.prev);
    s.prev = t;
    if (!s.stop) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
const heap0 = (await cdp.send("Runtime.getHeapUsage")).usedSize;
if (doProfile) {
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  await cdp.send("Profiler.start");
}
const half = (seconds * 1000) / 2;
await page.waitForTimeout(half);
if (press !== "") await page.keyboard.press(press);
if (walk) {
  await page.keyboard.up("w");
  await page.keyboard.down("d");
  await page.mouse.move(width / 2 + 200, height / 2, { steps: 20 });
}
await page.waitForTimeout(half);
if (walk) await page.keyboard.up("d");
let top = null;
if (doProfile) {
  const { profile } = await cdp.send("Profiler.stop");
  const self = new Map();
  const dt = profile.timeDeltas;
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const hits = new Map();
  for (let i = 0; i < profile.samples.length; i++)
    hits.set(profile.samples[i], (hits.get(profile.samples[i]) ?? 0) + (dt[i] ?? 0));
  let total = 0;
  for (const [id, us] of hits) {
    const n = byId.get(id);
    const cf = n.callFrame;
    const file = cf.url.split("/").pop()?.split("?")[0] ?? "";
    const key = `${cf.functionName || "(anon)"} ${file}:${cf.lineNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + us);
    total += us;
  }
  top = [...self.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 45)
    .map(([k, us]) => [k, +(us / 1000).toFixed(1), +((100 * us) / total).toFixed(1)]);
  // Busy bursts: runs of non-idle samples (gaps < 4 ms of idle allowed) longer than 200 ms, with the top self-time
  // functions inside each and the top "app" frames on their stacks (first non-three, non-native ancestor).
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const label = (n) =>
    `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.split("/").pop()?.split("?")[0] ?? ""}:${n.callFrame.lineNumber + 1}`;
  const appFrame = (id) => {
    for (let cur = id; cur !== undefined; cur = parent.get(cur)) {
      const u = byId.get(cur).callFrame.url;
      if (u.includes("/src/") && !u.includes("node_modules")) return label(byId.get(cur));
    }
    return "(none)";
  };
  const bursts = [];
  let start = -1;
  let busy = 0;
  let idleRun = 0;
  let t = 0;
  let members = [];
  const flush = () => {
    if (start >= 0 && busy > 200_000) {
      const selfMap = new Map();
      const appMap = new Map();
      for (const [id, us] of members) {
        const k = label(byId.get(id));
        selfMap.set(k, (selfMap.get(k) ?? 0) + us);
        const a = appFrame(id);
        appMap.set(a, (appMap.get(a) ?? 0) + us);
      }
      const fmt = (m) =>
        [...m.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          .map(([k, us]) => `${(us / 1000).toFixed(0)}ms ${k}`);
      bursts.push({
        atMs: Math.round(start / 1000),
        busyMs: Math.round(busy / 1000),
        self: fmt(selfMap),
        app: fmt(appMap),
      });
    }
    start = -1;
    busy = 0;
    idleRun = 0;
    members = [];
  };
  for (let i = 0; i < profile.samples.length; i++) {
    const us = dt[i] ?? 0;
    t += us;
    const fn = byId.get(profile.samples[i]).callFrame.functionName;
    if (fn === "(idle)") {
      idleRun += us;
      if (idleRun > 4000) flush();
      continue;
    }
    idleRun = 0;
    if (start < 0) start = t;
    busy += us;
    members.push([profile.samples[i], us]);
  }
  flush();
  top.bursts = bursts;
}
const heap1 = (await cdp.send("Runtime.getHeapUsage")).usedSize;
const res = await page.evaluate(() => {
  window.__win.stop = true;
  const d = window.__win.d.slice(1).sort((a, b) => a - b);
  const q = (p) => d[Math.min(d.length - 1, Math.floor(p * d.length))];
  const sum = d.reduce((a, b) => a + b, 0);
  return {
    frames: d.length,
    avg: sum / d.length,
    p50: q(0.5),
    p95: q(0.95),
    p99: q(0.99),
    max: d[d.length - 1],
    over33: d.filter((x) => x > 33.4).length,
    over50: d.filter((x) => x > 50).length,
    bootHitches: window.__bootHitches.list,
    stats: window.__mcStats?.() ?? null,
    passTimes: window.__mcPassTimes?.() ?? null,
    scatter: window.__mcScatter?.info?.() ?? null,
    info: window.__mcInfo?.() ?? null,
  };
});
const gpuInfo = await page.evaluate(async () => {
  const a = await navigator.gpu?.requestAdapter();
  return {
    ua: navigator.userAgent,
    gpu: a ? `${a.info?.vendor} ${a.info?.architecture} ${a.info?.description ?? ""}` : "none",
  };
});
const report = {
  query,
  seconds,
  warmup,
  walk,
  readyMs,
  gpuInfo,
  heapDeltaBytes: heap1 - heap0,
  ...res,
  top,
  bursts: top?.bursts ?? null,
  warnings: warn,
  pipetrace,
};
writeFileSync(out, JSON.stringify(report, null, 1));
const shot = arg("shot", "");
if (shot !== "") await page.screenshot({ path: shot });
await browser.close();
const st = res.stats;
const cpu = st
  ? Object.entries(st.cpuMs)
      .map(([k, v]) => `${k}=${v.mean?.toFixed?.(2) ?? JSON.stringify(v)}`)
      .join(" ")
  : "";
console.log(
  `[solo-profile] ${query || "(default)"} ready=${readyMs}ms frames=${res.frames} avg=${res.avg.toFixed(2)} p95=${res.p95.toFixed(1)} p99=${res.p99.toFixed(1)} max=${res.max.toFixed(0)} >33=${res.over33} >50=${res.over50} heapDelta=${((heap1 - heap0) / 1048576).toFixed(1)}MB`,
);
if (st)
  console.log(
    `  backend=${st.env.backend} tier=${st.env.tier} preset=${st.env.preset} scale=${st.env.renderScale} canvas=${st.env.canvasCssPx} draws=${st.render.drawCalls} tris=${st.render.triangles} pipesAfterWarm=${st.render.pipelinesAfterWarmup} gpu=${st.gpu.measured ? st.gpu.renderMs.p95?.toFixed?.(2) : "n/a"} cpuTotal=${JSON.stringify(st.cpuTotalMs)}\n  ${cpu}`,
  );
if (res.scatter) console.log("  scatter:", JSON.stringify(res.scatter));
if (res.passTimes) {
  console.log(`  passes (GPU ms/frame over ${res.passTimes.frames} frames, total ${res.passTimes.totalMs}):`);
  for (const p of res.passTimes.rows) console.log(`    ${p.ms.toFixed(3).padStart(7)}  #${p.order}  ${p.label}`);
}
if (top) for (const t of top.slice(0, 30)) console.log("   ", t[1], "ms", t[2] + "%", t[0]);
if (top?.bursts) for (const b of top.bursts) console.log("  BURST", JSON.stringify(b));
console.log("  boot hitches:", JSON.stringify(res.bootHitches.slice(0, 40)));
console.log("  warnings:", warn.slice(0, 10).join(" | "));
for (const l of pipetrace) console.log("  ", l);
