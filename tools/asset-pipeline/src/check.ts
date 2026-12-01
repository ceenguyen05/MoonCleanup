// assets:check - budget checker CLI. Exit 0 = every asset in the manifest is inside its budget;
// exit 1 = at least one error. Usage: tsx src/check.ts [--dir <dir with manifest.json>]; default: every folder under apps/client/public/assets.
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { checkDirectory, formatResult } from "./budgets/check.js";
import { REPO_ROOT } from "./paths.js";

/** Production asset root (ADR-0013): every subfolder holding a manifest.json is checked by default. */
const PUBLIC_ASSETS = resolve(REPO_ROOT, "apps", "client", "public", "assets");

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  let explicit: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const next = argv[i + 1];
    if (argv[i] === "--dir" && next !== undefined) {
      explicit = resolve(next);
      i += 1;
    } else {
      throw new Error(`unknown argument: ${String(argv[i])}`);
    }
  }
  const directories =
    explicit !== null
      ? [explicit]
      : readdirSync(PUBLIC_ASSETS, { withFileTypes: true })
          .filter((e) => e.isDirectory() && existsSync(join(PUBLIC_ASSETS, e.name, "manifest.json")))
          .map((e) => join(PUBLIC_ASSETS, e.name));
  let ok = true;
  for (const directory of directories) {
    const result = await checkDirectory(directory);
    console.log(formatResult(directory, result));
    ok = ok && result.ok;
  }
  return ok ? 0 : 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  },
);
