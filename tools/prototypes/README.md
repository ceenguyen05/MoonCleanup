# prototypes/

**Owner:** each subfolder has exactly one owner for the duration of a prototype comparison.
**Purpose:** bounded experiments only when a measured production-approach failure justifies one.

For the riskiest problems — dust simulation, terrain LOD, netcode sync and cleaning visuals — alternative prototypes can be built side by side and benchmarked with the same scene, camera path and hardware tiers. The winner is kept, the decision is recorded, and the winning approach is then rebuilt properly in its real package.

## Layout

```
prototypes/
  <topic>/                 e.g. dust-sim, terrain-lod, netcode-sync, cleaning-visuals
    <approach>/            e.g. stroke-replay, mask-atlas, coarse-scalar
      README.md            hypothesis, how to run, what was measured, results
      ...                  prototype source (throwaway quality is fine; no secrets, no reference assets)
    BENCHMARK.md           written after benchmarking: method, numbers, screenshots, verdict
```

## Rules

1. Prototype code never gets imported by `apps/` or `packages/`. Production code is rebuilt from the winning idea.
   **Prototypes are not workspace packages** (`pnpm-workspace.yaml` does not list `prototypes/*`). A prototype may have its own throwaway `package.json` and lockfile, installed **only inside its own folder** with `pnpm install --ignore-workspace`, and only by `devops` sequentially when the lead requests the justified experiment. Prototype agents never run installs. Prototypes consume production code read-only by **relative import of the source barrels** (for example `../../../../packages/world/src/index.ts`) and run with their own `tsx` / `vitest` / `vite`.
2. Each approach folder has exactly one owner; competitors do not read or edit each other's folders until the
   benchmark is published.
3. Use the same benchmark harness, scene, seed and camera path for every approach.
4. Build output and `node_modules` under `prototypes/` are git-ignored.
5. After the decision: record the decision and the essential numbers, then delete the losing approach
   folders (or the whole topic folder). To keep the history, commit it on a `proto/<topic>` branch first.
6. All hard rules still apply here: no git commands, no secrets, original names only, no reference-game assets.
