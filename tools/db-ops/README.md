# @moon-cleanup/db-ops

**Path:** `tools/db-ops`
Operator scripts for the Neon database. Nothing here runs in the build or in the game server, and nothing has been run against a
real database yet: the first run should be a dry run.

| Script          | Command                                                                        | Writes?                                                                             |
| --------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| Retention plan  | `pnpm --filter @moon-cleanup/db-ops retention`                                 | No (read-only session). `--apply --confirm <schema>` deletes in batches             |
| Export (backup) | `pnpm --filter @moon-cleanup/db-ops export -- --all` or `-- --contract <uuid>` | No (read-only snapshot); writes files under `tools/db-ops/out/dumps/` (git-ignored) |
| Dump check      | `pnpm --filter @moon-cleanup/db-ops import-check -- <dump dir>`                | No, files only, no DATABASE_URL needed                                              |

Environment (read from the process environment only, never printed or stored): `DATABASE_URL` (the DIRECT Neon string, no `-pooler`),
`DB_SCHEMA` (`prod` default, or `staging`), `DATABASE_CA_CERT` (optional), `ENV_NAME=local` only for a local non-TLS database.
Validation is the same planner as the migrate CLI. Run with a shell where the variables were set for that command only.

- `src/retention-rules.ts` the rules of data-model 5 / 5.1 (apply rules and report-only compaction candidates).
- `src/dump-spec.ts` dump format, per-table strict zod schemas, order, scoping. Update it with every migration that adds a column or table
  (export warns about uncovered tables; import-check fails on unknown columns).
- `src/import-check.ts` file validation (sha256, counts, schemas, keys, blob sizes, foreign keys).

Not covered by design: restoring a dump (manual, see docs/ops/PRODUCTION.md), `refresh_tokens` (never exported), compaction of save blobs
(stage 1/2 belong to the server's daily job, which needs the room lease and the chunk codec).
