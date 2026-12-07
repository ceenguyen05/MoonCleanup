// Vite plugin (M0-W3-T06, from the M0-W3-T07 follow-up): serves the baked terrain of `<repo>/assets/terrain` at
// `/assets/terrain/` in dev and preview, and copies it into the build as `assets/terrain/*`. Only the manifest and the
// content-hashed payloads it lists are exposed (never `raw/`, `cache/` or `fixtures/`; the raw LOLA tile must not
// reach `dist`). Casey Nguyen approved shipping all listed terrain files (256 and 1024 cubes, horizon map) in `dist`.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Connect, Plugin } from "vite";

const URL_PREFIX = "/assets/terrain/";
const DEFERRED_PREFIX = "/assets/deferred/terrain/";
const PAYLOAD = /^(height-cube-(256|1024)|horizon-map)\.[0-9a-f]+\.bin$/;

interface TerrainManifest {
  readonly outputs?: Readonly<Record<string, { readonly file?: string }>>;
}

/** File names under `assets/terrain` that may be served: `manifest.json` plus the payloads the manifest lists. */
export function listTerrainFiles(dir: string): string[] {
  const manifestPath = join(dir, "manifest.json");
  if (!existsSync(manifestPath)) return [];
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as TerrainManifest;
  const names = Object.values(manifest.outputs ?? {}).flatMap((output) =>
    output.file !== undefined && PAYLOAD.test(output.file) ? [output.file] : [],
  );
  return ["manifest.json", ...names];
}

export function terrainAssets(repoRoot: string): Plugin {
  const dir = resolve(repoRoot, "assets/terrain");
  // Only the optional horizon map streams once terrain is ready. Both loaders
  // resolve its location from the published manifest; the bake stays portable.
  const deferred = (name: string) => name.startsWith("horizon-map.");
  const content = (name: string): Buffer | string => {
    if (name !== "manifest.json") return readFileSync(join(dir, name));
    const manifest = JSON.parse(readFileSync(join(dir, name), "utf8")) as {
      outputs: Record<string, { file?: string }>;
    };
    const horizon = manifest.outputs["horizon-map"];
    if (horizon?.file && PAYLOAD.test(horizon.file) && deferred(horizon.file)) {
      horizon.file = `../deferred/terrain/${horizon.file}`;
    }
    return JSON.stringify(manifest);
  };
  const serve = (middlewares: Connect.Server): void => {
    middlewares.use((req, res, next) => {
      const url = (req.url ?? "").split("?")[0] ?? "";
      const prefix = url.startsWith(DEFERRED_PREFIX) ? DEFERRED_PREFIX : URL_PREFIX;
      if (!url.startsWith(prefix)) return next();
      const name = url.slice(prefix.length);
      if ((prefix === DEFERRED_PREFIX && !deferred(name)) || !listTerrainFiles(dir).includes(name)) return next();
      res.setHeader("Content-Type", name.endsWith(".json") ? "application/json" : "application/octet-stream");
      res.setHeader("Cache-Control", name.endsWith(".bin") ? "public, max-age=31536000, immutable" : "no-cache");
      res.end(content(name));
    });
  };
  return {
    name: "mc-terrain-assets",
    configureServer(server) {
      serve(server.middlewares);
    },
    configurePreviewServer(server) {
      serve(server.middlewares);
    },
    generateBundle() {
      for (const name of listTerrainFiles(dir)) {
        const prefix = deferred(name) ? DEFERRED_PREFIX : URL_PREFIX;
        this.emitFile({ type: "asset", fileName: prefix.slice(1) + name, source: content(name) });
      }
    },
  };
}
