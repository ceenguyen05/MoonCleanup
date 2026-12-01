// `pnpm --filter @moon-cleanup/db-ops import-check -- <dump dir>`
//
// Validates a dump written by `export` against the zod schemas in dump-spec.ts: manifest, sha256 and row counts, row
// shapes, primary keys, blob sizes, foreign keys. Reads files only; needs no DATABASE_URL and never connects anywhere.
// Exit code 0 = restorable, 1 = problems found, 2 = bad usage.

import { resolve } from "node:path";
import { formatBytes, padLeft, padRight } from "./format.ts";
import { validateDump } from "./import-check.ts";

const dir = process.argv.slice(2).find((a) => !a.startsWith("--"));
if (dir === undefined || process.argv.includes("--help")) {
  console.log("usage: import-check <dump directory>");
  process.exitCode = dir === undefined && !process.argv.includes("--help") ? 2 : 0;
} else {
  const report = await validateDump(resolve(dir));
  if (report.manifest !== undefined) {
    const m = report.manifest;
    console.log(
      `dump of schema ${m.dbSchema}, scope ${m.scope.kind === "all" ? "all" : `contract ${m.scope.contractId}`}, exported ${m.exportedAt}`,
    );
  }
  console.log(`${padRight("table", 30)}${padLeft("rows", 9)}${padLeft("size", 11)}  status`);
  for (const t of report.tables) {
    const size = report.manifest?.tables[t.table]?.bytes ?? 0;
    const status = t.errors.length === 0 && t.suppressed === 0 ? "ok" : `${t.errors.length + t.suppressed} error(s)`;
    console.log(`${padRight(t.table, 30)}${padLeft(String(t.rows), 9)}${padLeft(formatBytes(size), 11)}  ${status}`);
    for (const e of t.errors) console.log(`    ${e}`);
    if (t.suppressed > 0) console.log(`    ... and ${t.suppressed} more`);
  }
  for (const p of report.problems) console.log(`PROBLEM: ${p}`);
  console.log(report.ok ? "RESULT: dump is valid and internally consistent" : "RESULT: dump has problems (see above)");
  process.exitCode = report.ok ? 0 : 1;
}
