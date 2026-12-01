// Guards against NaN / undefined constants in the terrain and dust shader graphs (dev bug 2026-11-20: `MOTTLE.coarse.albedo
// * fC`, a JS number times a TSL node, is NaN and was emitted as `NaN.0`, so the terrain and shadow pipelines failed to
// compile and `?ground=terrain` drew black). Two checks:
//   1. every numeric constant the graphs read is finite;
//   2. no JS arithmetic operator (`*`, `/`, `+`, `-`) touches an identifier declared as a TSL node (`const x: TslNode`):
//      TSL needs `.mul()` / `.div()` / `.add()` / `.sub()`; the JS operators coerce the node to NaN without an error.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as regolith from "./regolith-constants";
import * as terrain from "./terrain-regolith-constants";
import { GRAFFITI_READABILITY } from "./graffiti-readability";

function nonFinite(value: unknown, path: string, out: string[]): void {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) out.push(path);
  } else if (value === undefined) {
    out.push(path);
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => nonFinite(v, `${path}[${i}]`, out));
  } else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) nonFinite(v, `${path}.${k}`, out);
  }
}

const SHADER_SOURCES = [
  "./terrain-regolith.ts",
  "./regolith-material.ts",
  "./graffiti-readability.ts",
  "../dust/terrain-dust.ts",
  "../dust/replay-pass.ts",
  "../dust/flat-lookup.ts",
  "../dust/plot-outlines.ts",
] as const;

/** Lines where a JS arithmetic operator touches a `TslNode`-typed identifier of the same file. */
export function nodeArithmetic(source: string): string[] {
  const names = new Set<string>();
  for (const m of source.matchAll(/\b(?:const|let)\s+([A-Za-z_]\w*)\s*:\s*TslNode\b/g)) names.add(m[1]!);
  // Names that are also plain numbers somewhere in the file (another scope) are skipped.
  for (const m of source.matchAll(/\b([A-Za-z_]\w*)\s*:\s*number\b/g)) names.delete(m[1]!);
  for (const m of source.matchAll(/\b(?:const|let)\s+([A-Za-z_]\w*)\s*=/g)) names.delete(m[1]!);
  const hits: string[] = [];
  source.split("\n").forEach((line, i) => {
    const t = line.trim();
    if (t.startsWith("*") || t.startsWith("/*") || t.startsWith("//")) return;
    const code = line.replace(/\/\/.*$/, "").replace(/"[^"]*"|'[^']*'|`[^`]*`/g, '""');
    for (const name of names) {
      // The identifier itself (not a property `x.name`, not a call or member access), next to a binary operator.
      const id = `(?<![.\\w])${name}\\b(?!\\s*[.:(\\[])`;
      const re = new RegExp(`(?:[*/+]|[^-]-)\\s*${id}|${id}\\s*[*/+-](?![=>])`);
      if (re.test(code)) hits.push(`${i + 1}: ${line.trim()} (${name})`);
    }
  });
  return hits;
}

describe("terrain / dust shader constants", () => {
  it("every numeric constant fed to the shader graphs is finite and defined", () => {
    const bad: string[] = [];
    nonFinite(regolith, "regolith", bad);
    nonFinite(terrain, "terrain", bad);
    nonFinite(GRAFFITI_READABILITY, "graffiti", bad);
    expect(bad).toEqual([]);
  });

  it("never applies a JS arithmetic operator to a TSL node (it would emit NaN)", () => {
    const hits: string[] = [];
    for (const rel of SHADER_SOURCES) {
      const src = readFileSync(new URL(rel, import.meta.url), "utf8");
      for (const h of nodeArithmetic(src)) hits.push(`${rel}:${h}`);
    }
    expect(hits).toEqual([]);
  });

  it("catches the 2026-11-20 pattern (number * node)", () => {
    const src =
      "const fC: TslNode = float(1);\nconst t = x.mul(MOTTLE.coarse.albedo * fC);\nconst ok = x.mul(fC.mul(2));";
    expect(nodeArithmetic(src)).toHaveLength(1);
  });
});
