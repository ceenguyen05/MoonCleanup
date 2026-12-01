// Connection helper for the operator scripts. DATABASE_URL (direct Neon string), DB_SCHEMA, DATABASE_CA_CERT and
// ENV_NAME are read from the environment ONLY, through the same planner as the migrate CLI (TLS rules, pooler refusal).
// The URL is never printed. Read-only runs open the session with default_transaction_read_only=on, so even a bug in a
// dry run cannot write. The first connection after Neon scales to zero is retried with backoff.

import {
  buildClientOptions,
  errorCodeForLog,
  isUnreachableError,
  planMigrationFromEnv,
  retryWithBackoff,
} from "@moon-cleanup/db";
import postgres from "postgres";

export type Sql = postgres.Sql;

export interface OpenOptions {
  /** Tag used in log lines, for example `retention`. */
  readonly tag: string;
  /** True = the session refuses writes (dry runs, export). */
  readonly readOnly: boolean;
}

export interface OpenResult {
  readonly schema: string;
}

/** Runs `fn` with a one-connection client; always closes it. Throws a secret-free Error on bad configuration. */
export async function withDatabase<T>(
  options: OpenOptions,
  fn: (sql: Sql, info: OpenResult) => Promise<T>,
): Promise<T> {
  const plan = planMigrationFromEnv(process.env);
  if (plan.kind === "skip") throw new Error(`[${options.tag}] ${plan.reason}; nothing to do`);
  if (plan.kind === "invalid")
    throw new Error(`[${options.tag}] invalid environment:\n - ${plan.problems.join("\n - ")}`);

  const extra: Record<string, string> = {
    lock_timeout: "5s",
    statement_timeout: "60s",
    ...(options.readOnly ? { default_transaction_read_only: "on" } : {}),
  };
  const sql = postgres(plan.config.url, buildClientOptions({ ...plan.config, poolMax: 1 }, extra));
  try {
    await retryWithBackoff(
      async () => {
        await sql`select 1`;
      },
      {
        maxAttempts: 12,
        isRetryable: isUnreachableError,
        onRetry: ({ attempt, delayMs, error }) =>
          console.log(
            `[${options.tag}] waking database (${errorCodeForLog(error)}); retry ${attempt} in ${delayMs} ms`,
          ),
      },
    );
    return await fn(sql, { schema: plan.config.schema });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** Secret-free failure line: driver messages can contain host names, so only the code is printed. */
export function reportFailure(tag: string, error: unknown): void {
  if (error instanceof Error && error.message.startsWith(`[${tag}]`)) {
    console.error(error.message);
  } else if (error instanceof Error && error.name === "ZodError") {
    console.error(`[${tag}] failed (validation); see the report above`);
  } else {
    console.error(`[${tag}] failed (${errorCodeForLog(error)}). Connection details are not printed.`);
  }
  process.exitCode = 1;
}
