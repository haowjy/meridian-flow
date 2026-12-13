import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { resetApplicationSchemas, runMigrations } from "@meridian/database/migration-runner";
import postgres from "postgres";
import {
  isLocalHostname,
  LOCAL_DEV_POSTGRES_PORT,
  LOCAL_TEST_POSTGRES_PORT,
  validateDbName,
} from "./dev-env.ts";

const RESERVED_DATABASES = new Set(["postgres", "template0", "template1", "meridian"]);

export interface ParsedTargetDatabase {
  targetDb: string;
  adminConnString: string;
}

interface PgLikeError {
  code?: unknown;
  message?: unknown;
  errno?: unknown;
  address?: unknown;
  port?: unknown;
  hostname?: unknown;
  host?: unknown;
  database?: unknown;
}

export function parseTargetDatabase(databaseUrl: string): ParsedTargetDatabase {
  const url = new URL(databaseUrl);
  const targetDb = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!targetDb) throw new Error("DATABASE_URL has no database name");
  const adminUrl = new URL(databaseUrl);
  adminUrl.pathname = "/postgres";
  return { targetDb, adminConnString: adminUrl.toString() };
}

export function isReservedDatabase(name: string, mainDbNames: Iterable<string>): boolean {
  if (RESERVED_DATABASES.has(name)) return true;
  for (const mainDbName of mainDbNames) if (name === mainDbName) return true;
  return false;
}

function parsePostgresPort(databaseUrl: string): number {
  const port = new URL(databaseUrl).port;
  return port ? Number.parseInt(port, 10) : 5432;
}

export function isLocalDevPostgres(databaseUrl: string): boolean {
  try {
    const url = new URL(databaseUrl);
    if (!isLocalHostname(url.hostname)) return false;
    return parsePostgresPort(databaseUrl) === LOCAL_DEV_POSTGRES_PORT;
  } catch {
    return false;
  }
}

function isLocalTestPostgres(databaseUrl: string): boolean {
  try {
    const url = new URL(databaseUrl);
    if (!isLocalHostname(url.hostname)) return false;
    return parsePostgresPort(databaseUrl) === LOCAL_TEST_POSTGRES_PORT;
  } catch {
    return false;
  }
}

export function isLocalManagedPostgres(databaseUrl: string): boolean {
  return isLocalDevPostgres(databaseUrl) || isLocalTestPostgres(databaseUrl);
}

export function devBaselineHint(databaseUrl: string): string | undefined {
  return isLocalDevPostgres(databaseUrl)
    ? "Run `pnpm db:reset` from the checkout that owns this dev database."
    : undefined;
}

function assertLocalPostgresEndpoint(databaseUrl: string, action: string): void {
  if (isLocalManagedPostgres(databaseUrl)) return;
  const url = new URL(databaseUrl);
  const port = parsePostgresPort(databaseUrl);
  throw new Error(
    `Refusing to ${action} on non-local Postgres endpoint ` +
      `(expected local port ${LOCAL_DEV_POSTGRES_PORT} or ${LOCAL_TEST_POSTGRES_PORT}): ` +
      `got ${url.hostname}:${port}`,
  );
}

export async function pingDatabaseForUrl(databaseUrl: string): Promise<void> {
  const sql = postgres(databaseUrl, { max: 1, connect_timeout: 5 });
  try {
    await sql`SELECT 1`;
  } finally {
    await sql.end();
  }
}

export async function listConnectedDatabasesForUrl(databaseUrl: string): Promise<Set<string>> {
  assertLocalPostgresEndpoint(databaseUrl, "list connected databases");
  const { adminConnString } = parseTargetDatabase(databaseUrl);
  const adminSql = postgres(adminConnString, { max: 1 });
  try {
    const rows = await adminSql<{ datname: string }[]>`
      SELECT DISTINCT datname
      FROM pg_stat_activity
      WHERE datname IS NOT NULL AND pid <> pg_backend_pid()`;
    return new Set(rows.map((row) => row.datname));
  } finally {
    await adminSql.end();
  }
}

export async function listWorktreeDatabasesForUrl(
  databaseUrl: string,
  baseDbNames: readonly string[],
): Promise<string[]> {
  assertLocalPostgresEndpoint(databaseUrl, "list databases");
  if (baseDbNames.length === 0) return [];

  const prefixes = baseDbNames.map((baseDbName) => `${baseDbName}_`);
  const { adminConnString } = parseTargetDatabase(databaseUrl);
  const adminSql = postgres(adminConnString, { max: 1 });
  try {
    const rows = await adminSql<{ datname: string }[]>`
      SELECT datname
      FROM pg_database
      WHERE datistemplate = false
      ORDER BY datname`;
    return rows
      .map((row) => row.datname)
      .filter((name) => prefixes.some((prefix) => name.startsWith(prefix)));
  } finally {
    await adminSql.end();
  }
}

// A prefix match, not a LIKE pattern: `_` in a database name is literal
export async function listDatabasesWithPrefixForUrl(
  databaseUrl: string,
  prefix: string,
): Promise<string[]> {
  assertLocalPostgresEndpoint(databaseUrl, "list databases");
  const { adminConnString } = parseTargetDatabase(databaseUrl);
  const adminSql = postgres(adminConnString, { max: 1 });
  try {
    const rows = await adminSql<{ datname: string }[]>`
      SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname`;
    return rows.map((row) => row.datname).filter((name) => name.startsWith(prefix));
  } finally {
    await adminSql.end();
  }
}

export async function ensureDatabaseForUrl(
  databaseUrl: string,
): Promise<{ targetDb: string; created: boolean }> {
  const { targetDb, adminConnString } = parseTargetDatabase(databaseUrl);
  validateDbName(targetDb);

  const targetSql = postgres(databaseUrl, { max: 1, connect_timeout: 5 });
  try {
    await targetSql`SELECT 1`;
    return { targetDb, created: false };
  } catch (error) {
    const err = error as PgLikeError;
    if (err.code !== "3D000") throw error;
  } finally {
    await targetSql.end();
  }

  if (!isLocalManagedPostgres(databaseUrl) && !isCiRunnerPostgres(databaseUrl)) {
    throw new Error(
      `Database "${targetDb}" does not exist. Create it on your Postgres host or point DATABASE_URL at an existing database. ` +
        `Auto-create is only available for the local Postgres endpoints (${LOCAL_DEV_POSTGRES_PORT}/${LOCAL_TEST_POSTGRES_PORT}) and a CI runner's own Postgres.`,
    );
  }

  const adminSql = postgres(adminConnString, { max: 1 });
  try {
    try {
      await adminSql.unsafe(`CREATE DATABASE "${targetDb}"`);
      return { targetDb, created: true };
    } catch (error) {
      const err = error as PgLikeError;
      if (err.code === "42P04") return { targetDb, created: false };
      throw error;
    }
  } finally {
    await adminSql.end();
  }
}

export function isCiRunnerPostgres(databaseUrl: string): boolean {
  if (process.env.CI !== "true") return false;
  try {
    return isLocalHostname(new URL(databaseUrl).hostname);
  } catch {
    return false;
  }
}

export async function cloneDatabaseForUrl(
  templateDatabaseUrl: string,
  targetDatabaseUrl: string,
): Promise<{ targetDb: string }> {
  for (const url of [templateDatabaseUrl, targetDatabaseUrl])
    if (!isCiRunnerPostgres(url)) assertLocalPostgresEndpoint(url, "clone test database");
  const template = parseTargetDatabase(templateDatabaseUrl);
  const target = parseTargetDatabase(targetDatabaseUrl);
  validateDbName(template.targetDb);
  validateDbName(target.targetDb);
  if (template.adminConnString !== target.adminConnString) {
    throw new Error("Template and cloned test databases must use the same Postgres server.");
  }

  const adminSql = postgres(target.adminConnString, { max: 1 });
  try {
    await adminSql.unsafe(
      `CREATE DATABASE "${target.targetDb}" WITH TEMPLATE "${template.targetDb}"`,
    );
    return { targetDb: target.targetDb };
  } finally {
    await adminSql.end();
  }
}

function computeMigrationsHash(migrationsDir: string): string {
  const hash = createHash("sha256");
  const files = readdirSync(migrationsDir)
    .filter((entry) => entry.endsWith(".sql"))
    .sort();
  for (const file of files) {
    hash.update(file);
    hash.update("\0");
    hash.update(readFileSync(path.join(migrationsDir, file)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

// Template builds are rare, so one lock serializes them all.
const TEST_TEMPLATE_LOCK_ID = 4_884_217_039_118;

export function testTemplateDatabaseName(baseDatabaseName: string, migrationsDir: string): string {
  const name = `${baseDatabaseName}_test-tpl-${computeMigrationsHash(migrationsDir).slice(0, 12)}`;
  validateDbName(name);
  return name;
}

// Builds the migrated template under a staging name and atomically renames it into place so
// concurrent `CREATE DATABASE ... WITH TEMPLATE` callers never connect to or see a half-built DB.
export async function ensureMigratedTemplateDatabase(input: {
  sourceDatabaseUrl: string;
  baseDatabaseName: string;
  migrationsDir: string;
}): Promise<{ templateName: string; templateUrl: string; created: boolean }> {
  assertLocalPostgresEndpoint(input.sourceDatabaseUrl, "prepare test template database");
  const templateName = testTemplateDatabaseName(input.baseDatabaseName, input.migrationsDir);

  const templateUrlObj = new URL(input.sourceDatabaseUrl);
  templateUrlObj.pathname = `/${templateName}`;
  const templateUrl = templateUrlObj.toString();

  const { adminConnString } = parseTargetDatabase(templateUrl);
  const adminSql = postgres(adminConnString, { max: 1, onnotice: () => {} });
  try {
    const exists = async () => {
      const rows = await adminSql<{ datname: string }[]>`
        SELECT datname FROM pg_database WHERE datname = ${templateName}`;
      return rows.length > 0;
    };
    if (await exists()) return { templateName, templateUrl, created: false };

    await adminSql`SELECT pg_advisory_lock(${TEST_TEMPLATE_LOCK_ID})`;
    try {
      if (await exists()) return { templateName, templateUrl, created: false };

      const stagingName = `${templateName}_init_${process.pid}`;
      validateDbName(stagingName);
      const stagingUrlObj = new URL(templateUrl);
      stagingUrlObj.pathname = `/${stagingName}`;
      const stagingUrl = stagingUrlObj.toString();

      await adminSql.unsafe(`DROP DATABASE IF EXISTS "${stagingName}" WITH (FORCE)`);
      await adminSql.unsafe(`CREATE DATABASE "${stagingName}"`);
      try {
        await runMigrations({
          databaseUrl: stagingUrl,
          migrationsDirectory: input.migrationsDir,
        });
        await adminSql.unsafe(`ALTER DATABASE "${stagingName}" RENAME TO "${templateName}"`);
        return { templateName, templateUrl, created: true };
      } catch (error) {
        await adminSql
          .unsafe(`DROP DATABASE IF EXISTS "${stagingName}" WITH (FORCE)`)
          .catch(() => {});
        throw error;
      }
    } finally {
      await adminSql`SELECT pg_advisory_unlock(${TEST_TEMPLATE_LOCK_ID})`.catch(() => {});
    }
  } finally {
    await adminSql.end();
  }
}

export function formatPgError(error: unknown): string {
  const err = error as PgLikeError;
  const message = typeof err.message === "string" ? err.message : String(error);
  if (err.code === "ECONNREFUSED") {
    return `${message}\n  Hint: run pnpm dev:infra to start the local Postgres container, then check DATABASE_URL in .env.`;
  }
  if (err.code === "28P01") {
    return `${message}\n  Hint: check DATABASE_URL credentials in .env (default: postgres/postgres).`;
  }
  if (err.code === "3D000") {
    return `${message}\n  Hint: pnpm dev creates it; pnpm bootstrap does so without starting a stack.`;
  }
  return message;
}

export async function resetSchemaForUrl(databaseUrl: string): Promise<{ targetDb: string }> {
  assertLocalPostgresEndpoint(databaseUrl, "reset schema");
  const { targetDb } = parseTargetDatabase(databaseUrl);
  validateDbName(targetDb);
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    await sql.begin(resetApplicationSchemas);
  } finally {
    await sql.end();
  }
  return { targetDb };
}

export async function dropDatabaseForUrl(
  databaseUrl: string,
  mainDbNames: Iterable<string>,
): Promise<{ targetDb: string; dropped: boolean }> {
  if (!isCiRunnerPostgres(databaseUrl)) assertLocalPostgresEndpoint(databaseUrl, "drop database");
  const { targetDb, adminConnString } = parseTargetDatabase(databaseUrl);
  validateDbName(targetDb);
  if (isReservedDatabase(targetDb, mainDbNames)) {
    throw new Error(`Refusing to drop reserved database: ${targetDb}`);
  }

  const adminSql = postgres(adminConnString, { max: 1 });
  try {
    await adminSql.unsafe(`DROP DATABASE IF EXISTS "${targetDb}" WITH (FORCE)`);
    return { targetDb, dropped: true };
  } finally {
    await adminSql.end();
  }
}
