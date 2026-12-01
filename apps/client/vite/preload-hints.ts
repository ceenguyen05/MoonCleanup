// Vite plugin: first-load resource hints in index.html (load-path audit 2026-11-19).
//
// The default launch awaits the 1024 terrain height cube (7.9 MB) before the renderer starts, then fetches the custodian
// suit and the Boreal outpost kits, which all need the Basis transcoder (KTX2). Without hints every one of those requests
// starts only after the entry chunk has been downloaded, parsed and run. These tags let the browser start them while it
// is still fetching JavaScript, so the downloads overlap instead of queueing.
//
//  - Terrain cube: `as=fetch` + `crossorigin` is the same request shape as `fetch(url)` in terrain/height-asset.ts (cors,
//    same-origin credentials), so the loader consumes the preloaded response instead of downloading it again.
//  - GLBs and the Basis transcoder: `fetchpriority=low`, so they never compete with the JS entry or the terrain cube.
//    GLTFLoader's FileLoader and the production-asset loader both use the same request shape.
//  - The per-folder manifest.json files are not preloaded: they are fetched with `cache: "no-cache"` on purpose.
//
// A hint whose file is missing is simply skipped (the hashed names come from the asset manifests at build time).

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { HtmlTagDescriptor, Plugin } from "vite";

interface AssetManifest {
  readonly assets?: Readonly<Record<string, { readonly file?: string }>>;
}

interface TerrainManifest {
  readonly outputs?: Readonly<Record<string, { readonly file?: string }>>;
}

/** GLBs the default launch loads right after renderer init: [folder, manifest id]. */
const EARLY_GLBS: readonly (readonly [string, string])[] = [
  ["characters", "custodian_suit"],
  ["outpost", "boreal_hero_kit"],
  ["outpost", "boreal_service_kit"],
  ["outpost", "boreal_railshot"],
];

function readJson<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

function preload(href: string, priority?: "low" | "high"): HtmlTagDescriptor {
  return {
    tag: "link",
    attrs: {
      rel: "preload",
      as: "fetch",
      crossorigin: "anonymous",
      href,
      ...(priority === undefined ? {} : { fetchpriority: priority }),
    },
    injectTo: "head",
  };
}

export function preloadHints(repoRoot: string, publicDir: string): Plugin {
  const terrainDir = resolve(repoRoot, "assets/terrain");
  return {
    name: "mc-preload-hints",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const tags: HtmlTagDescriptor[] = [];

        const terrain = readJson<TerrainManifest>(join(terrainDir, "manifest.json"));
        const cube = terrain?.outputs?.["height-cube-1024"]?.file;
        if (cube !== undefined && /^[\w.-]+\.bin$/.test(cube) && existsSync(join(terrainDir, cube))) {
          tags.push(preload(`/assets/terrain/${cube}`));
        }

        // Production only: the transcoder's hashed names exist in the bundle, not in dev.
        const bundle = ctx.bundle;
        if (bundle !== undefined) {
          for (const name of Object.keys(bundle)) {
            if (/^assets\/basis_transcoder-[\w-]+\.(js|wasm)$/.test(name)) tags.push(preload(`/${name}`, "low"));
          }
        }

        for (const [folder, id] of EARLY_GLBS) {
          const manifest = readJson<AssetManifest>(join(publicDir, "assets", folder, "manifest.json"));
          const file = manifest?.assets?.[id]?.file;
          if (
            file !== undefined &&
            /^[\w.-]+\.glb$/.test(file) &&
            existsSync(join(publicDir, "assets", folder, file))
          ) {
            tags.push(preload(`/assets/${folder}/${file}`, "low"));
          }
        }
        return tags;
      },
    },
  };
}
