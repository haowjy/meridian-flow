import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface MigrationFile {
  idx: number;
  tag: string;
  when: number;
  hash: string;
  sql: string;
  filePath: string;
}

export interface MigrationRunResult {
  status: "current" | "applied";
  applied: string[];
}

function readMigrations(directory: string): MigrationFile[] {
  const journalPath = path.join(directory, "meta/_journal.json");
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(journalPath, "utf8"));
  } catch (error) {
    throw new Error(`Could not read migration journal at ${journalPath}; run pnpm db:generate`, {
      cause: error,
    });
  }
  const entries = (parsed as { entries?: unknown })?.entries;
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error(`Migration journal ${journalPath} has no entries; run pnpm db:generate`);
  }

  const migrations: MigrationFile[] = [];
  const expectedFiles = new Set<string>();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] as Partial<JournalEntry>;
    if (
      entry?.idx !== i ||
      typeof entry.tag !== "string" ||
      entry.tag.length === 0 ||
      typeof entry.when !== "number" ||
      !Number.isInteger(entry.when)
    ) {
      throw new Error(
        `Invalid migration journal entry at index ${i} in ${journalPath}; run pnpm db:generate`,
      );
    }
    if (i === 0 && entry.tag !== "0000_baseline") {
      throw new Error(
        `First migration in ${journalPath} must be 0000_baseline (got ${entry.tag}); run pnpm db:generate`,
      );
    }
    const fileName = `${entry.tag}.sql`;
    expectedFiles.add(fileName);
    const filePath = path.join(directory, fileName);
    const bytes = readFileSync(filePath);
    migrations.push({
      idx: entry.idx,
      tag: entry.tag,
      when: entry.when,
      hash: createHash("sha256").update(bytes).digest("hex"),
      sql: bytes
        .toString("utf8")
        .replace(/^\uFEFF/, "")
        .replace(/\r\n/g, "\n"),
      filePath,
    });
  }

  const unlisted = readdirSync(directory)
    .filter((name) => name.endsWith(".sql") && !expectedFiles.has(name))
    .sort();
  if (unlisted.length > 0) {
    throw new Error(
      `Unlisted migration file(s) in ${directory}: ${unlisted.join(", ")}; run pnpm db:generate`,
    );
  }

  return migrations;
}

async function readInstalledHashes(session: postgres.ReservedSql): Promise<string[]> {
  const [present] =
    await session`SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS exists`;
  if (!present.exists) return [];
  const rows = await session<{ hash: string }[]>`
    SELECT hash FROM drizzle.__drizzle_migrations ORDER BY id ASC
  `;
  return rows.map((row) => row.hash);
}

export const BASELINE_FREEZE_FILE = "baseline.sha256";

export interface BaselineFreeze {
  baselineHash: string;
  snapshotHash: string;
}

export function formatBaselineFreeze(freeze: BaselineFreeze): string {
  return `${freeze.baselineHash}  0000_baseline.sql\n${freeze.snapshotHash}  meta/0000_snapshot.json\n`;
}

export function parseBaselineFreeze(content: string, freezePath: string): BaselineFreeze {
  const entries = new Map<string, string>();
  for (const rawLine of content.replace(/\r\n/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (!match || entries.has(match[2])) {
      throw new MigrationPolicyError(
        `db:migrate: invalid baseline freeze checksum file at ${freezePath}.`,
      );
    }
    entries.set(match[2], match[1]);
  }
  const baselineHash = entries.get("0000_baseline.sql");
  const snapshotHash = entries.get("meta/0000_snapshot.json");
  if (entries.size !== 2 || !baselineHash || !snapshotHash) {
    throw new MigrationPolicyError(
      `db:migrate: invalid baseline freeze checksum file at ${freezePath}.`,
    );
  }
  return { baselineHash, snapshotHash };
}

function assertBaselineFrozen(directory: string, migrations: MigrationFile[]): void {
  const freezePath = path.join(directory, BASELINE_FREEZE_FILE);
  let content: string;
  try {
    content = readFileSync(freezePath, "utf8");
  } catch (error) {
    throw new MigrationPolicyError(
      `db:migrate: refusing to apply migrations in production before the baseline is frozen.\nRun \`pnpm db:freeze\` and commit packages/database/src/migrations/baseline.sha256 before deploying to production.`,
      error,
    );
  }
  const { baselineHash, snapshotHash } = parseBaselineFreeze(content, freezePath);
  const baseline = migrations[0];
  if (baseline?.tag !== "0000_baseline" || baseline.hash !== baselineHash) {
    throw new MigrationPolicyError(
      `db:migrate: 0000_baseline.sql does not match baseline.sha256.\nRun \`pnpm check:migrations\` before deploying to production.`,
    );
  }
  const snapshotPath = path.join(directory, "meta/0000_snapshot.json");
  let snapshotBytes: Buffer;
  try {
    snapshotBytes = readFileSync(snapshotPath);
  } catch (error) {
    throw new MigrationPolicyError(
      `db:migrate: missing frozen baseline snapshot at ${snapshotPath}.`,
      error,
    );
  }
  const actualSnapshotHash = createHash("sha256").update(snapshotBytes).digest("hex");
  if (actualSnapshotHash !== snapshotHash) {
    throw new MigrationPolicyError(
      `db:migrate: meta/0000_snapshot.json does not match baseline.sha256.\nRun \`pnpm check:migrations\` before deploying to production.`,
    );
  }
}

const DEPLOYED_HISTORY_HINT =
  "Production databases require human repair — never reset production. For staging, follow the staging reset step in docs/deploy/runbook.md.";

export const MIGRATION_ADVISORY_LOCK_ID = 4_884_217_039_117;

interface ErrorDetails {
  cause?: unknown;
  code?: unknown;
  message?: unknown;
  migrationPath?: unknown;
}

class MigrationStatementError extends Error {
  readonly migrationPath: string;

  constructor(migrationPath: string, cause: unknown) {
    super(`Migration statement failed in ${migrationPath}`, { cause });
    this.name = "MigrationStatementError";
    this.migrationPath = migrationPath;
  }
}

class MigrationHistoryError extends Error {
  constructor(databaseName: string, detail: string, hint: string) {
    super(`db:migrate: database "${databaseName}" ${detail}.\n${hint}`);
    this.name = "MigrationHistoryError";
  }
}

class MigrationPolicyError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause ? { cause } : undefined);
    this.name = "MigrationPolicyError";
  }
}

function errorChain(error: unknown): ErrorDetails[] {
  const chain: ErrorDetails[] = [];
  const seen = new Set<unknown>();
  let current = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const details = current as ErrorDetails;
    chain.push(details);
    current = details.cause;
  }
  return chain;
}

export function formatMigrationFailure(error: unknown, input: { repoRoot: string }): string {
  if (error instanceof MigrationHistoryError || error instanceof MigrationPolicyError) {
    return error.message;
  }
  const chain = errorChain(error);
  const postgresError = [...chain].reverse().find((details) => typeof details.message === "string");
  const message =
    typeof postgresError?.message === "string" ? postgresError.message : String(error);
  const code = typeof postgresError?.code === "string" ? ` [${postgresError.code}]` : "";
  const migrationPath = chain.find(
    (details): details is ErrorDetails & { migrationPath: string } =>
      typeof details.migrationPath === "string",
  )?.migrationPath;
  const migration = migrationPath
    ? path.relative(input.repoRoot, migrationPath)
    : "unknown (failure occurred outside a migration statement)";
  return `db:migrate: failed\n  migration: ${migration}\n  postgres${code}: ${message}`;
}

export async function runMigrations(input: {
  databaseUrl: string;
  migrationsDirectory: string;
  historyMismatchHint?: string;
  requireFrozenBaseline?: boolean;
}): Promise<MigrationRunResult> {
  let disconnected = false;
  let failed = false;
  const client = postgres(input.databaseUrl, {
    max: 1,
    onnotice: (notice) => {
      if (notice.code !== "42622") console.warn(`db:migrate: ${notice.message}`);
    },
    onclose: () => {
      disconnected = true;
    },
  });
  function observeFailure(error: unknown) {
    const details = error as { severity?: string; code?: string };
    if (
      details?.severity === "FATAL" ||
      details?.code?.startsWith("CONNECTION_") ||
      details?.code?.startsWith("08")
    )
      disconnected = true;
    failed = true;
  }
  async function cleanup(action: () => unknown | Promise<unknown>) {
    try {
      await action();
    } catch (error) {
      observeFailure(error);
    }
  }
  try {
    // Snapshot the full migration chain from disk before waiting on the advisory lock.
    const migrations = readMigrations(input.migrationsDirectory);
    if (input.requireFrozenBaseline) {
      assertBaselineFrozen(input.migrationsDirectory, migrations);
    }
    const session = await client.reserve();
    try {
      await session`SELECT pg_advisory_lock(${MIGRATION_ADVISORY_LOCK_ID})`;
      const installed = await readInstalledHashes(session);
      const hint = input.historyMismatchHint ?? DEPLOYED_HISTORY_HINT;

      if (installed.length > migrations.length) {
        const [database] = await session<{ name: string }[]>`SELECT current_database() AS name`;
        throw new MigrationHistoryError(
          database.name,
          `has ${installed.length} applied migrations, which is ahead of this build's ${migrations.length}`,
          hint,
        );
      }

      for (let i = 0; i < installed.length; i++) {
        if (installed[i] !== migrations[i].hash) {
          const [database] = await session<{ name: string }[]>`SELECT current_database() AS name`;
          throw new MigrationHistoryError(
            database.name,
            `has a different migration history at ${migrations[i].tag}`,
            hint,
          );
        }
      }

      if (installed.length === migrations.length) {
        return { status: "current", applied: [] };
      }

      const pending = migrations.slice(installed.length);
      let activeMigrationPath = pending[0].filePath;
      await session`BEGIN`;
      try {
        if (installed.length === 0) {
          await session`CREATE SCHEMA IF NOT EXISTS drizzle`;
          await session`CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
            id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint
          )`;
        }
        for (const migration of pending) {
          activeMigrationPath = migration.filePath;
          for (const statement of migration.sql.split("--> statement-breakpoint")) {
            if (statement.trim().length === 0) continue;
            await session.unsafe(statement);
          }
          await session`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES (${migration.hash}, ${migration.when})`;
        }
        await session`COMMIT`;
        return { status: "applied", applied: pending.map((migration) => migration.tag) };
      } catch (error) {
        observeFailure(error);
        if (!disconnected) await cleanup(() => session`ROLLBACK`);
        throw new MigrationStatementError(activeMigrationPath, error);
      }
    } catch (error) {
      observeFailure(error);
      throw error;
    } finally {
      if (!disconnected) {
        await cleanup(() => session`SELECT pg_advisory_unlock(${MIGRATION_ADVISORY_LOCK_ID})`);
        if (!disconnected) await cleanup(() => session.release());
      }
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (failed) await cleanup(() => client.end({ timeout: 1 }));
    else await client.end();
  }
}
