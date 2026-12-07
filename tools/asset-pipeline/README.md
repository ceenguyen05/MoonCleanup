# @moon-cleanup/asset-pipeline

**Path:** `tools/asset-pipeline`
## Purpose

Turns source art in `assets/` into game-ready web assets in `apps/client/public/assets/`: glTF 2.0 with
**meshopt** compression and **KTX2** textures (UASTC for normals/hero, ETC1S for bulk) through glTF-Transform 4.5.1, Opus/WebM
(+ AAC fallback) audio, and a **budget checker** that fails on oversize files (mirrors the 10 MB per-file CI rule in
`.github/workflows/asset-validation.yml`) and per-tier totals. Only compressed derivatives are committed; raw/source art stays outside
git with a manifest.

## Contents

`src/gltf/` (optimize/compress scripts), `src/textures/` (KTX2 encode orchestration), `src/budgets/` (budget definitions + checker),
`src/build.ts` and `src/check.ts` entries. Output file names must be **content-hashed** (`name.<8+ hex>.ext`; they are served `immutable` for one year by
`vercel.json`) and every build writes a short-TTL **`manifest.json`** mapping logical names to the hashed files (it is the only unhashed file allowed in `apps/client/public/assets/`). `asset-validation.yml` fails on any shipped file without a hash, and the budget checker reads the manifest.

## Original 3D art

No DCC tool is required. Hard-surface assets (tools, outpost hardware, vehicles) and the modular custodian suit are produced here by **scripted, licence-clean procedural modelling** (bevelled primitives, baked AO, UV/colour-slot masks) feeding glTF-Transform and KTX2. Blockout assets use final proportions, final shader and player-colour slots until production assets replace them. Base meshes from outside need Casey Nguyen's approval of licence and budget. **Headless Blender is the preferred source**: Blender 4.5.10 LTS is installed; the Node-only path is the fallback. The chain is proven on one rock and one outpost module, including a budget-checked, content-hashed output and a 1080p turntable.

## Key contracts consumed

`@moon-cleanup` contracts are not imported here (asset tooling is standalone). It writes a ledger reminder: every asset needs a row in `docs/ASSET_LICENSES.md`.

## External tools (not npm packages; install on the artist machine, never globally)

KTX-Software `ktx` CLI v4.4.2 (KTX2 encoding is delegated to it by gltf-transform - re-verify), optionally basisu v2.50 and FFmpeg
for audio. Verify versions before pinning.

## Commands

```
pnpm --filter @moon-cleanup/asset-pipeline assets:build   # placeholder
pnpm --filter @moon-cleanup/asset-pipeline assets:check   # placeholder
```
