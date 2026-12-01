-- 0005_profile_meta. Custom-progression ProfileMeta (Locker, Commendations balance, ending flags) as one nullable jsonb
-- column on profiles. Expand step only: a nullable column without default is metadata-only, so code from before this
-- migration keeps working. Written only by the shift room through patchProfileMeta (jsonb merge, no version bump);
-- the CHECK bounds the document at 64 KiB (the Locker owned list is capped at 256 ids by ProfileMetaSchema).
-- Hand-written in drizzle-kit's format (no snapshot generated: run `drizzle-kit generate` to refresh meta/0005_snapshot.json
-- before the next schema change). Forward-only; never edit after merge.
ALTER TABLE "profiles" ADD COLUMN "meta" jsonb;--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_meta_size_check" CHECK ("profiles"."meta" is null or pg_column_size("profiles"."meta") <= 65536);
