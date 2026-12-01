import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Plugin } from "vite";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";

const require = createRequire(import.meta.url);

/** Package the same codec and worker program used by the installed Three loader.
 * A same-origin script response can carry its own CSP; a blob inherits the page policy.
 */
export function basisWorkerAsset() {
  const constants = ["EngineFormat", "EngineType", "TranscoderFormat", "BasisFormat"] as const;
  // Three exposes these factories on the installed loader but omits the statics from its declarations.
  const factory = KTX2Loader as unknown as Record<(typeof constants)[number], Readonly<Record<string, number>>> & {
    BasisWorker: () => void;
  };
  const codec = readFileSync(require.resolve("three/examples/jsm/libs/basis/basis_transcoder.js"), "utf8");
  const body = [
    ...constants.map((key) => `const _${key} = ${JSON.stringify(factory[key])};`),
    codec,
    `(${factory.BasisWorker.toString()})();`,
  ].join("\n");
  const digest = createHash("sha256").update(body).digest("hex").slice(0, 16);
  const fileName = `workers/basis/${digest}.js`;
  return { fileName, body };
}

export function basisWorker(): Plugin {
  const { body, fileName } = basisWorkerAsset();
  return {
    name: "basis-worker",
    config: () => ({ define: { __MC_BASIS_WORKER_URL__: JSON.stringify("/" + fileName) } }),
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== "/" + fileName) return next();
        res.setHeader("Content-Type", "text/javascript");
        res.end(body);
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName, source: body });
    },
  };
}
