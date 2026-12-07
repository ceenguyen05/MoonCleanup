# Clean The Moon!

**Sweep the Moon. Build an outpost. Automate everything.**

[![CI](https://github.com/ceenguyen05/mooncleanup/actions/workflows/ci.yml/badge.svg)](https://github.com/ceenguyen05/mooncleanup/actions/workflows/ci.yml)
![Platform](https://img.shields.io/badge/platform-desktop%20browser-1f6feb)
![Players](https://img.shields.io/badge/players-1--6%20co--op-8957e5)
![License](https://img.shields.io/badge/license-all%20rights%20reserved-lightgrey)

Clean The Moon! is a 3D browser game about cleaning the lunar surface. Bound across real lunar terrain in low gravity,
sweep up regolith and debris, sell what you collect for Lumens, and reinvest it in better tools, suits, vehicles and
robots. Grow a small outpost into an automated operation that keeps working while you explore new worksites. Play
solo, or invite up to five friends into a co-op room.

## Highlights

- **Dust that remembers.** Every sweep leaves a mark on a persistent dust field that stays put across sessions and
  is shared in co-op.
- **Low-gravity movement.** Lope, jump and drift with a suit that feels like the Moon, in first or third person.
- **Progression that compounds.** Tools, suit gear, vehicles, robots, production lines, a shift docket and several
  worksites to unlock.
- **Modern rendering.** WebGPU with a WebGL2 fallback, stylized PBR lighting, quality presets and dynamic resolution.
- **Play anywhere you have a browser.** No install. Progress saves locally first and syncs to the cloud when online.

## Play

Open the game in an up-to-date desktop browser (Chrome or Edge recommended for WebGPU). Move with **WASD**, jump with
**Space**, sweep with the **left mouse button** and interact with **E**. Gamepads are supported.

Full controls, saves and accessibility options: [Player guide](docs/player/README.md) · [FAQ](docs/player/FAQ.md)

## Run locally

Requires **Node 26** (see `.nvmrc`) and **pnpm 11** (`corepack enable`).

```sh
pnpm install --frozen-lockfile
cp apps/client/.env.example apps/client/.env.local
cp apps/server/.env.example apps/server/.env    # set JWT_SECRET and REFRESH_TOKEN_PEPPER to two different random values
pnpm dev
```

Then open <http://localhost:5173>. Solo play needs only the client. The co-op server runs on `:2567` and uses an
in-memory store by default, so no database is required.

| Command         | Purpose                                              |
| --------------- | ---------------------------------------------------- |
| `pnpm dev`      | Client and server in watch mode                      |
| `pnpm verify`   | Format check, lint, typecheck, tests and build       |
| `pnpm test:e2e` | Playwright browser tests                             |
| `pnpm build`    | Production builds                                    |

## Under the hood

TypeScript · three.js (WebGPU, TSL) · React · Vite · Colyseus · PostgreSQL (Drizzle) · pnpm + Turborepo

A deterministic simulation runs in a Web Worker for solo play and on an authoritative server for co-op, so both modes
share the same rules. The client is hosted on Vercel, and the game server runs on Render with Neon Postgres.

| Path                       | Contents                                                       |
| -------------------------- | -------------------------------------------------------------- |
| `apps/client`              | The browser game: rendering, UI, audio, input, solo sim host   |
| `apps/server`              | Co-op rooms and the REST API (accounts, saves, contracts)      |
| `packages/`                | Simulation, terrain and dust, shared contracts, game data, DB  |
| `tools/`                   | Asset and terrain pipelines, balance, bots, perf and capture   |
| `docs/`                    | Player guide, architecture, hosting and asset licenses         |

More detail: [System overview](docs/architecture/system-overview.md) · [Security](docs/architecture/security.md) ·
[Hosting](docs/HOSTING_GUIDE.md)

## Feedback

Found a bug or have an idea? Open an [issue](https://github.com/ceenguyen05/mooncleanup/issues). The templates ask
for your browser, GPU and steps to reproduce, which helps a lot.

## License

Copyright © 2026 Casey Nguyen. All rights reserved. The source is public to read, not to reuse; see [LICENSE](LICENSE).
Third-party assets and their licenses are listed in [docs/ASSET_LICENSES.md](docs/ASSET_LICENSES.md) and
[docs/CREDITS.md](docs/CREDITS.md).
