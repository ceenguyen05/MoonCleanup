// `?passtime=1` (diagnostic only, profiling 2026-11-20): GPU milliseconds per render pass from three's own
// WebGPU timestamp queries. three resolves one begin/end pair per `renderer.render` call (scene pass, shadow cascades,
// post quads, RTT nodes) keyed `r:<call index>:<render context id>:f<frame>`; this labels each key from the inspector's
// `beginRender(uid, scene, camera, renderTarget)` and, after every timestamp resolve (the GPU timing pump asks for one
// every 16 frames), adds the durations per label. `window.__mcPassTimes(reset?)` returns the per-frame mean per label.
// Not for production: it wraps two renderer members on the instance and allocates per resolve. A missing member (three
// upgrade, WebGL2 backend) makes it a no-op.

import type { WebGPURenderer } from "three/webgpu";

export interface PassTimeRow {
  readonly label: string;
  /** Mean GPU ms per frame for this pass (sum over the frames it was seen in / frames resolved). */
  readonly ms: number;
  /** Mean draw-call index position (order in the frame). */
  readonly order: number;
}

interface SceneLike {
  name: string;
  type: string;
  visible: boolean;
  children: SceneLike[];
  traverse(cb: (node: unknown) => void): void;
}

interface LabelledTarget {
  name?: string;
  width?: number;
  height?: number;
  texture?: { name?: string };
}

function labelOf(
  scene: { name?: string; type?: string } | null,
  camera: { type?: string } | null,
  rt: unknown,
): string {
  const target = rt as LabelledTarget | null;
  const where =
    target === null || target === undefined
      ? "canvas"
      : `${target.texture?.name || target.name || "rt"}@${target.width ?? "?"}x${target.height ?? "?"}`;
  return `${scene?.name || scene?.type || "?"}|${camera?.type ?? "?"}|${where}`;
}

/** Installs the per-pass timer on `renderer` and the `__mcPassTimes` hook on `target`. */
export function installPassTiming(renderer: WebGPURenderer, target: Record<string, unknown>): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = renderer as any;
  const inspector = r.inspector as { beginRender?: (...a: unknown[]) => void } | undefined;
  if (inspector === undefined || typeof inspector.beginRender !== "function") return;
  const labels = new Map<string, string>();
  let mainScene: SceneLike | null = null;
  const originalBegin = inspector.beginRender.bind(inspector);
  inspector.beginRender = (uid: unknown, scene: unknown, camera: unknown, rt: unknown) => {
    if (mainScene === null && (scene as SceneLike | null)?.name === "mc:scene") mainScene = scene as SceneLike;
    if (typeof uid === "string") {
      const key = uid.replace(/:f\d+$/, "");
      if (!labels.has(key)) labels.set(key, labelOf(scene as never, camera as never, rt));
    }
    originalBegin(uid, scene, camera, rt);
  };
  const sums = new Map<string, { ms: number; order: number; n: number }>();
  let frames = 0;
  const originalResolve = r.resolveTimestampsAsync?.bind(r) as ((type: string) => Promise<unknown>) | undefined;
  if (typeof originalResolve !== "function") return;
  r.resolveTimestampsAsync = async (type: string) => {
    const result = await originalResolve(type);
    if (type !== "render") return result;
    const pool = r.backend?.timestampQueryPool?.render as { timestamps?: Map<string, number> } | undefined;
    const stamps = pool?.timestamps;
    if (stamps === undefined || stamps.size === 0) return result;
    const seen = new Set<string>();
    for (const [uid, ms] of stamps) {
      const m = /^(.*):f(\d+)$/.exec(uid);
      if (m === null) continue;
      seen.add(m[2] as string);
      const key = m[1] as string;
      const label = labels.get(key) ?? key;
      const order = Number(key.split(":")[1] ?? 0);
      const row = sums.get(label) ?? { ms: 0, order: 0, n: 0 };
      row.ms += ms;
      row.order += order;
      row.n += 1;
      sums.set(label, row);
    }
    frames += seen.size;
    return result;
  };
  // Per-layer A/B: `__mcSceneTree(depth)` lists named objects (path, visible, own triangles below), `__mcHide(path, on)`
  // hides one by its path ("a/b").
  const walk = (o: SceneLike, path: string, depth: number, out: { path: string; visible: boolean; tris: number }[]) => {
    for (const c of o.children) {
      const p = `${path}${path === "" ? "" : "/"}${c.name || c.type}`;
      let tris = 0;
      c.traverse((n) => {
        const g = (
          n as { geometry?: { index?: { count: number } | null; attributes?: { position?: { count: number } } } }
        ).geometry;
        const inst = (n as { count?: number; isInstancedMesh?: boolean }).isInstancedMesh
          ? ((n as { count?: number }).count ?? 1)
          : ((g as { instanceCount?: number } | undefined)?.instanceCount ?? 1);
        if (g !== undefined)
          tris += ((g.index?.count ?? g.attributes?.position?.count ?? 0) / 3) * (Number.isFinite(inst) ? inst : 1);
      });
      out.push({ path: p, visible: c.visible, tris: Math.round(tris) });
      if (depth > 1) walk(c, p, depth - 1, out);
    }
  };
  target.__mcSceneTree = (depth = 2) => {
    const out: { path: string; visible: boolean; tris: number }[] = [];
    if (mainScene !== null) walk(mainScene, "", depth, out);
    return out;
  };
  // Diagnostic A/B scripts (per-child costs, shadow / material toggles) reach the main scene directly.
  target.__mcScene = () => mainScene;
  target.__mcHide = (path: string, hidden = true): boolean => {
    let node: SceneLike | undefined = mainScene ?? undefined;
    for (const part of path.split("/")) node = node?.children.find((c) => (c.name || c.type) === part);
    if (node === undefined) return false;
    node.visible = !hidden;
    return true;
  };
  target.__mcPassTimes = (reset?: boolean): { frames: number; rows: PassTimeRow[]; totalMs: number } => {
    const rows: PassTimeRow[] = [];
    let total = 0;
    for (const [label, row] of sums) {
      const ms = frames > 0 ? row.ms / frames : 0;
      total += ms;
      rows.push({ label, ms: Math.round(ms * 1000) / 1000, order: Math.round((row.order / row.n) * 10) / 10 });
    }
    rows.sort((a, b) => a.order - b.order);
    const out = { frames, rows, totalMs: Math.round(total * 1000) / 1000 };
    if (reset === true) {
      sums.clear();
      frames = 0;
    }
    return out;
  };
}
