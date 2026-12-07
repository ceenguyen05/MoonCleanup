# Production hardening notes

Status: draft. Nothing below has been created or run against Sentry, Render, Neon or Vercel yet: it is a checklist for Casey Nguyen. See [HOSTING_GUIDE.md](../HOSTING_GUIDE.md). Verify provider limits against the providers' current terms before relying on any number here: free-tier terms change.

Secrets rule: nothing in this file or in `tools/db-ops` holds a value. `DATABASE_URL` and the other keys live in the Render/Vercel dashboards and are set in a shell only for the command that needs them.

## 1. Sentry alert rules to create (list only)

Create these in the server project (`ENV_NAME=production`) unless marked client. Event names are the intent; match on the message/tag the code actually emits (check `apps/server/src/ops` and `apps/server/src/persistence` when creating the rule). Route to email only; the free plan has a small alert quota, so prefer few, high-signal rules.

| Rule | Condition | Why it matters |
| --- | --- | --- |
| Save integrity (page) | Any event: checkpoint zero-row guard rollback, "save fails to decode" (room create 4108), "no valid header" | Lost or unreadable progress; data-model 4/4.2, netcode failure table |
| Chunk fallback (warn) | `chunk_fallback` more than 3 in 1 h | Bit rot or torn write: a chunk rolled back one checkpoint |
| DB size (warn / page) | `db_size` warn at 700 MB; page at 800 MB (new Contracts refused, 507 `STORAGE_FULL`) and at 900 MB (emergency compaction) | 1 GB Neon cap; see section 2 and `tools/db-ops` |
| DB unreachable | `/readyz` reports powered-off or error for more than 10 min (Sentry cron or uptime check, not an issue alert) | Neon wake failure or outage; first connect normally needs 1-5 s |
| New issue (server) | First seen, level error | Default regression catch |
| Error spike (server) | More than 20 events in 10 min | Crash loop or bad deploy |
| Unhandled rejection / uncaught exception | Any | Render restarts the process; rooms are lost until resume |
| Auth abuse | `POST /v1/auth/recover` global failure limit hit (100/hour, security 5) | Recovery-code guessing |
| Refresh token reuse | `reuse_detected` more than 10 in 1 h | Stolen token or client bug |
| Economy sanity (warn) | Lumens per minute above 5x the balance curve (security 4) | Cheating or a sim bug |
| Admission refusals | `rooms_refused` increasing for 3 consecutive intervals | Demand above `MAX_ROOMS`/`MAX_CLIENTS`; informs the 4105 path |
| Tick budget | Tick over `TICK_BUDGET_MS` for more than 1 percent of ticks over 5 min | Free CPU saturation; multiplayer will feel laggy |
| Client crash-free sessions (client) | Crash-free sessions below 98 percent over 24 h (release health) | Broken release on a browser/GPU family |
| Client WebGPU init failure (client) | More than 5 percent of sessions fail renderer init | Device coverage; check the WebGL2 fallback path |
| Release regression (both) | Issue first seen in the newest release tag | Rollback decision input |

Housekeeping: `sendDefaultPii: false` and token scrubbing are already required (system-overview 281); confirm no recovery codes or tokens appear in a sample event after the first real session. Keep `SENTRY_TRACES_SAMPLE_RATE=0.01`. Mute alerts for bot and soak runs (hosted bot windows only, max 5 min).

## 2. Usage review checklist (weekly, 10 minutes; daily in launch week)

Record the numbers in a running note (a private note), not in the repository history of secrets.

Render (free web service, one service):

- [ ] Instance hours month-to-date (dashboard, or `/status` and `ops_usage_daily.instance_seconds`). Plan: live play at most 690 h, tests at most 10 h, reserve 50 h of the 750 h workspace allowance. Alert yourself at 600 h.
- [ ] Outbound bandwidth month-to-date against the 5 GB working budget (`ops_usage_daily.bytes_out`, `bot_bytes_out`). One busy 6-player room-hour is about 100 MB, so 50 room-hours per month.
- [ ] Deploys this month (each build costs build minutes) and the last deploy health (build command applies migrations: confirm it printed success).
- [ ] Restarts and OOM events (`NODE_OPTIONS=--max-old-space-size=384`; free memory is 512 MB).
- [ ] Health checks are not keeping the instance awake (verified once; re-check if `render.yaml` health settings change).

Neon (Postgres):

- [ ] Storage: run `pnpm --filter @moon-cleanup/db-ops retention` (dry run, read-only). Check total against 800 MB (refusal) and 700 MB (warn); note save blobs vs the rest, top Contracts by `stored_bytes`, Contracts per `storage_tier`.
- [ ] Compute hours month-to-date against the plan allowance (console). Scale-to-zero after 5 idle minutes keeps this low; a long soak or a keep-alive ping would not.
- [ ] Branch/project count unchanged; no leftover test schemas (`_aN`) in the production database.
- [ ] Last successful backup is within the cadence of section 4.

Vercel (Hobby, static client):

- [ ] Bandwidth (Fast Data Transfer) month-to-date against the 100 GB allowance. The client is large (terrain, textures, audio), so watch cache-hit ratio and the per-visit transfer after each asset change.
- [ ] Build count and failed builds; preview deployments are off or ignored for branches other than `main`.
- [ ] Function/edge usage should be zero (static); anything else means a config drift.

Sentry: events month-to-date against the free quota; if above 70 percent, lower sampling or tighten alert noise.

If any meter is above 80 percent of its allowance before the month ends: stop hosted test windows, disable bots, and tell Casey Nguyen; do not add paid services.

## 3. Uptime policy: OWNER DECISION

Behaviour today: the free Render service sleeps after about 15 minutes without traffic and takes roughly a minute to wake. Neon scales its compute to zero after 5 idle minutes and wakes in 1-5 s; the server retries the first connect with backoff. The client only fires the wake probe on the first title-screen interaction (never for bots or crawlers), shows a waking screen, and solo play does not need the server to start.

| Option | Pros | Cons |
| --- | --- | --- |
| A. No pinger, accept cold start and waking screen (current) | Costs nothing; instance hours stay far under 750; fits the demo-first, solo-first use | First multiplayer visit after idle waits about a minute; a recruiter or friend may bounce |
| B. Keep-alive ping (external cron every 10-14 min) | No cold start while it runs | 24x7 is about 720 h of the 750 h allowance, leaving no room for tests or a second deploy; Neon compute also stays awake if the ping touches the database; may breach the spirit of the free tier; adds an external dependency |
| C. Scheduled warm window only (ping for a fixed window around a demo, started and stopped by Casey Nguyen) | Removes cold start exactly when it matters; costs a few hours | Manual step; easy to forget to stop it |
| D. Warm on intent (client wake probe on title screen, already built) plus a longer waking screen with a "solo now" button | No extra hours; solo never waits | Does not shorten the actual wake |

Status: resolved (Casey Nguyen, 2026-11-13: accept the cold start and waking screen, no pinger). It is listed here as an owner decision so it is confirmed once more before public launch.

Recommendation: keep A plus D now, and use C for scheduled demos (start the window 15 minutes ahead, stop it after). Do not run B permanently. Revisit only if launch-week telemetry (`ops_usage_daily.boots`, bounce rate on the waking screen) shows a real loss of players. Casey Nguyen to confirm: [ ] keep as decided, [ ] change to C for the launch week, [ ] other.

## 4. Backup cadence

Neon Free keeps a short point-in-time history (check the current window in the console; it is hours, not weeks), so it is not a backup. Use the export script:

| When | What | Command |
| --- | --- | --- |
| Weekly | Whole database | `pnpm --filter @moon-cleanup/db-ops export -- --all` |
| Before every migration that is not additive, every save-format bump (release rule: soak against copies) and before `retention --apply` | Whole database | same |
| Before deleting or merging a specific player's Contract on request | That Contract | `... export -- --contract <uuid>` |
| After each export | Validate | `pnpm --filter @moon-cleanup/db-ops import-check -- <dump dir>` (no database needed) |

Run exports with `DATABASE_URL` (direct string) set for that command only, from a shell on Casey Nguyen's machine. The session is read-only and one consistent snapshot; a whole export is the size of the compressed saves inflated by about a third (base64), so well under 1.4 GB even at the cap, usually a few MB. Dumps contain account hashes and player saves: store them outside the repository (`tools/db-ops/out/` is git-ignored but is still on disk), encrypted or in a private location, and never attach them to issues.

Retention of backups: last 4 weekly, plus 1 per month for 3 months, plus the pre-change dumps until the change has been stable for 2 weeks.

Restore (manual, not scripted: a restore into production should be a deliberate act): validate the dump, restore first into a scratch schema (`_a1` style, migrations applied, never `prod`), compare row counts with the manifest, then copy the needed tables or the single Contract in table order (players, profiles, identities, contracts, contract_members, contract_saves, contract_dust_chunks, archives), clear the lease columns, and let the server load it normally. Room save archives can already be restored with `pnpm --filter @moon-cleanup/db run restore-archive`. Do a restore drill into a scratch schema once before launch and quarterly after.

## 5. Retention and compaction (what `retention` does)

Dry run by default (read-only session). `--apply --confirm <schema>` deletes in small batches: expired/revoked refresh tokens, `ops_usage_daily` past 400 days, unseen temp memberships (90 days), `status = deleted` Contracts, and inactive guests (365 days, at most 500 per run, never a guest whose Contract has other members: those need a Holder transfer). Room save archives older than 180 days are only touched with `--include-archives`, because the archive design says they are never deleted automatically. Stage 1 and stage 2 compaction (dropping stroke logs and ledgers from abandoned Contracts) is reported as candidates with an estimated saving, but is performed by the server daily job, which needs the room lease and the chunk codec.

Deleted rows free space for reuse inside Postgres; the Neon size meter falls after autovacuum, and `VACUUM FULL` (a table lock) is never run by the tool. Gaps still open: the server-side refusal of new Contracts above 800 MB and the daily job itself belong to `apps/server` and are not part of the tool; the tool reuses the documented storage thresholds, which are to be re-measured with real Contract sizes before launch.

## 6. Render and Neon deploy steps, compaction and restore (M4-09)

Neon (once): create a project (Free = 0.5 GB per project), copy the **direct, non-pooler** connection string (`sslmode=require`). Rotate the password if it was ever pasted anywhere.

Render (once, Free web service, `main` only): set `ENV_NAME=production`, `DATABASE_URL` (the Neon direct string), `DB_SCHEMA=prod`, separate 32+ character `JWT_SECRET` and `REFRESH_TOKEN_PEPPER`, the real `ALLOWED_ORIGINS` (the Vercel URL), `CLIENT_IP_HEADER`, `NET_SPIKE=0`, `PERSISTENCE_DRIVER=postgres`. The build command already runs `[db:migrate]` (forward-only; before the first deploy finish the `0005` snapshot item in STATUS). Deploy client and server together (PROTOCOL_VERSION 2).

After deploy: open `/readyz` (database reachable, `storage: "ok"`); the server log shows a `db_size` line after the first request, then once a day.

Automatic compaction (keep newest 3 archives per Contract, delete older than 60 days; refuse new writes at about 410 MiB on Free). Manual, from your machine with `DATABASE_URL` set for that command only (Node 26 PATH prefix):

```
pnpm --filter @moon-cleanup/db run compact -- size                       # size vs thresholds, read-only
pnpm --filter @moon-cleanup/db run compact -- compact                    # dry run
pnpm --filter @moon-cleanup/db run compact -- compact --keep 1 --days 0 --apply
```

If `/readyz` says `storage: "full"`: run `compact --apply`, then wait (Neon's size meter falls after autovacuum); the server re-measures hourly and lifts the refusal by itself. If it stays full, delete old test Contracts or move up a plan.

Restore a save from a checkpoint archive (stop the room first; dry run is the default):

```
pnpm --filter @moon-cleanup/db run restore-archive -- list --contract <uuid>
pnpm --filter @moon-cleanup/db run restore-archive -- restore --contract <uuid> --latest              # dry run, prints the newest archive id
pnpm --filter @moon-cleanup/db run restore-archive -- restore --contract <uuid> --archive <id> --replace-live --apply --confirm <id>
```

`--replace-live` first archives the current live save as `pre_restore`, so a restore can be undone. Archives pruned by compaction cannot be restored: take a `db-ops export` first if you need older history.
