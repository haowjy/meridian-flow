import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MIGRATION_ADVISORY_LOCK_ID, runMigrations } from "@meridian/database/migration-runner";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resolveCurrentRepoRoot } from "./dev-env";
import { checkMigrations, freezeMigrations, generateMigrations } from "./migrations-gen";

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.RUN_DB_TESTS === "1" && Boolean(databaseUrl);

async function writeBaseline(directory: string, sql: string): Promise<void> {
  await mkdir(path.join(directory, "meta"), { recursive: true });
  await writeFile(path.join(directory, "0000_baseline.sql"), sql);
  await writeFile(
    path.join(directory, "meta/_journal.json"),
    JSON.stringify(
      {
        version: "7",
        dialect: "postgresql",
        entries: [{ idx: 0, version: "7", when: 0, tag: "0000_baseline", breakpoints: true }],
      },
      null,
      2,
    ),
  );
}

// Public functions intentionally allowed to have multiple overloaded signatures.
const ALLOWED_FUNCTION_OVERLOADS = new Set<string>();

function assertNoUnexpectedFunctionOverloads(
  functions: ReadonlyArray<{ proname: string; args: string }>,
): void {
  const byName = new Map<string, string[]>();
  for (const fn of functions) {
    const list = byName.get(fn.proname) ?? [];
    list.push(fn.args);
    byName.set(fn.proname, list);
  }
  const unexpected: string[] = [];
  for (const [name, signatures] of byName) {
    if (signatures.length > 1 && !ALLOWED_FUNCTION_OVERLOADS.has(name)) {
      unexpected.push(`  - ${name}: ${signatures.map((args) => `(${args})`).join(" | ")}`);
    }
  }
  if (unexpected.length > 0) {
    throw new Error(
      `Unexpected overloaded function(s) in schema public:\n${unexpected.join("\n")}\n` +
        "Changing a function signature leaves the old overload behind. Add an explicit " +
        "`DROP FUNCTION public.<name>(<old args>)` to src/schema/sql/<nextTag>.sql " +
        "(or add the function name to ALLOWED_FUNCTION_OVERLOADS if overloading is intentional).",
    );
  }
}

async function readDatabaseCatalog(sql: postgres.Sql) {
  const columns = await sql`
    SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default,
           character_maximum_length, numeric_precision, numeric_scale
    FROM information_schema.columns
    WHERE table_schema = 'public'
    ORDER BY table_name, column_name
  `;
  const constraints = await sql`
    SELECT c.relname AS table_name, con.conname, con.contype, con.condeferrable, con.condeferred,
           pg_get_constraintdef(con.oid) AS definition
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
    ORDER BY c.relname, con.conname
  `;
  const indexes = await sql`
    SELECT tablename, indexname, indexdef
    FROM pg_indexes
    WHERE schemaname = 'public'
    ORDER BY tablename, indexname
  `;
  const functions = await sql<{ proname: string; args: string; definition: string }[]>`
    SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args,
           pg_get_functiondef(p.oid) AS definition
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind = 'f'
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e'
      )
    ORDER BY p.proname, args
  `;
  const triggers = await sql`
    SELECT c.relname AS table_name, t.tgname, pg_get_triggerdef(t.oid) AS definition
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND NOT t.tgisinternal
    ORDER BY c.relname, t.tgname
  `;
  const tableOptions = await sql`
    SELECT c.relname AS table_name, c.reloptions
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
    ORDER BY c.relname
  `;
  const extensions = await sql`
    SELECT extname FROM pg_extension ORDER BY extname
  `;
  const ledger = await sql`
    SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id ASC
  `;
  return { columns, constraints, indexes, functions, triggers, tableOptions, extensions, ledger };
}

async function waitForAdvisoryLockWaiters(
  sql: postgres.Sql,
  expected: number,
  timeoutMs = 5_000,
): Promise<void> {
  const lockClassId = Math.floor(MIGRATION_ADVISORY_LOCK_ID / 2 ** 32);
  const lockObjectId = MIGRATION_ADVISORY_LOCK_ID % 2 ** 32;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [row] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM pg_locks
      WHERE locktype = 'advisory'
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
        AND classid = ${lockClassId}
        AND objid = ${lockObjectId}
        AND objsubid = 1
        AND granted = false
    `;
    if (row?.count === expected) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${expected} migration advisory lock waiters`);
}

describe.skipIf(!enabled)("migration runner (postgres)", () => {
  const scratchName = `migration_runner_test_${process.pid}_${Date.now()}`;
  const freshName = `migration_fresh_test_${process.pid}_${Date.now()}`;
  const adminUrl = new URL(databaseUrl ?? "");
  adminUrl.pathname = "/postgres";
  const scratchUrlObj = new URL(databaseUrl ?? "");
  scratchUrlObj.pathname = `/${scratchName}`;
  const scratchUrl = scratchUrlObj.toString();
  const freshUrlObj = new URL(databaseUrl ?? "");
  freshUrlObj.pathname = `/${freshName}`;
  const freshUrl = freshUrlObj.toString();
  const admin = postgres(adminUrl.toString(), { max: 1 });
  let sql: postgres.Sql;
  let freshSql: postgres.Sql;
  let temporaryRoot: string;

  beforeAll(async () => {
    temporaryRoot = await mkdtemp(path.join(tmpdir(), "meridian-migration-runner-"));
    await admin.unsafe(`CREATE DATABASE "${scratchName}"`);
    await admin.unsafe(`CREATE DATABASE "${freshName}"`);
    sql = postgres(scratchUrl, { max: 1, onnotice: () => {} });
    freshSql = postgres(freshUrl, { max: 1, onnotice: () => {} });
  });

  beforeEach(async () => {
    for (const db of [sql, freshSql]) {
      await db`DROP SCHEMA public CASCADE`;
      await db`DROP SCHEMA IF EXISTS drizzle CASCADE`;
      await db`CREATE SCHEMA public`;
    }
  });

  afterAll(async () => {
    try {
      await sql?.end();
      await freshSql?.end();
      await admin.unsafe(`DROP DATABASE IF EXISTS "${scratchName}" WITH (FORCE)`);
      await admin.unsafe(`DROP DATABASE IF EXISTS "${freshName}" WITH (FORCE)`);
    } finally {
      await admin.end();
      if (temporaryRoot) await rm(temporaryRoot, { recursive: true, force: true });
    }
  });

  it("executes and records the snapshot read before waiting on the lock", async () => {
    const directory = path.join(temporaryRoot, "snapshot");
    const original = {
      sql: "\uFEFFCREATE TABLE public.snapshot_before (id int);\r\n",
    };
    await writeBaseline(directory, original.sql);
    await sql`SELECT pg_advisory_lock(${MIGRATION_ADVISORY_LOCK_ID})`;
    const run = runMigrations({ databaseUrl: scratchUrl, migrationsDirectory: directory });
    let waitError: unknown;
    try {
      await waitForAdvisoryLockWaiters(sql, 1);
      await writeBaseline(directory, "CREATE TABLE public.snapshot_after (id int);");
    } catch (error) {
      waitError = error;
    } finally {
      await sql`SELECT pg_advisory_unlock(${MIGRATION_ADVISORY_LOCK_ID})`;
    }
    const [result] = await Promise.allSettled([run]);
    if (waitError) throw waitError;
    if (result?.status === "rejected") throw result.reason;
    expect(
      await sql`SELECT to_regclass('public.snapshot_before') IS NOT NULL AS before,
      to_regclass('public.snapshot_after') IS NOT NULL AS after`,
    ).toEqual([{ before: true, after: false }]);
    expect(await sql`SELECT hash, created_at FROM drizzle.__drizzle_migrations`).toEqual([
      { hash: createHash("sha256").update(original.sql).digest("hex"), created_at: "0" },
    ]);
  });

  it("upgrades a populated database from a frozen baseline and matches a fresh install catalog", async () => {
    const repoRoot = resolveCurrentRepoRoot();
    const realDatabaseDir = path.join(repoRoot, "packages/database");
    const tempDatabaseDir = path.join(temporaryRoot, "upgrade-package");
    await mkdir(tempDatabaseDir, { recursive: true });
    await cp(path.join(realDatabaseDir, "src"), path.join(tempDatabaseDir, "src"), {
      recursive: true,
    });
    await symlink(
      path.join(realDatabaseDir, "node_modules"),
      path.join(tempDatabaseDir, "node_modules"),
    );

    // 1. Freeze the current real chain in the temp copy and derive the next synthetic release tag.
    const frozen = freezeMigrations({ databaseDir: tempDatabaseDir, drizzleCwd: realDatabaseDir });
    const releasedTags = frozen.manifest.released.map((entry) => entry.tag);
    expect(releasedTags.length).toBeGreaterThanOrEqual(1);
    const nextTag = `${String(releasedTags.length).padStart(4, "0")}_release`;

    // 2. Install the real chain on `scratch`, verify no accidental function overloads, and populate rows.
    const migrationsDir = path.join(tempDatabaseDir, "src/migrations");
    const baselineInstall = await runMigrations({
      databaseUrl: scratchUrl,
      migrationsDirectory: migrationsDir,
    });
    expect(baselineInstall).toEqual({ status: "applied", applied: releasedTags });
    assertNoUnexpectedFunctionOverloads((await readDatabaseCatalog(sql)).functions);

    const [user] = await sql<{ id: string }[]>`
      INSERT INTO users (external_id, email, name)
      VALUES ('ext-upgrade-1', 'upgrade@example.com', 'Upgrade Writer')
      RETURNING id
    `;
    const [project] = await sql<{ id: string }[]>`
      INSERT INTO projects (user_id, name)
      VALUES (${user.id}, 'Upgrade Space')
      RETURNING id
    `;
    const [work] = await sql<{ id: string }[]>`
      INSERT INTO works (project_id, created_by_user_id, name, handle)
      VALUES (${project.id}, ${user.id}, 'Chapter 1', 'w1')
      RETURNING id
    `;
    const [draft] = await sql<{ id: string }[]>`
      INSERT INTO drafts (id, project_id, work_id, number, created_by)
      VALUES ('draft0000001', ${project.id}, ${work.id}, 1, ${user.id})
      RETURNING id
    `;
    const [doc] = await sql<{ id: string }[]>`
      INSERT INTO documents (project_id)
      VALUES (${project.id})
      RETURNING id
    `;
    await sql`
      INSERT INTO document_edits (document_id, actor, actor_user_id, kind)
      VALUES (${doc.id}, 'human', ${user.id}, 'write')
    `;

    // 3. Make three kinds of schema changes: add a column, update a function, add a trigger.
    const usersSchemaPath = path.join(tempDatabaseDir, "src/schema/users.ts");
    const usersSchema = await readFile(usersSchemaPath, "utf8");
    await writeFile(
      usersSchemaPath,
      usersSchema.replace(
        'avatarUrl: text("avatar_url"),',
        'avatarUrl: text("avatar_url"),\n    bio: text("bio"),',
      ),
    );

    const fifoPath = path.join(tempDatabaseDir, "src/functions/consume_credit_lots_fifo.sql");
    const fifoSql = await readFile(fifoPath, "utf8");
    await writeFile(
      fifoPath,
      fifoSql.replace(
        "v_went_negative BOOLEAN := false;",
        "v_went_negative BOOLEAN := false; -- release 0001 function update",
      ),
    );

    await writeFile(
      path.join(tempDatabaseDir, `src/schema/sql/${nextTag}.sql`),
      [
        "CREATE OR REPLACE FUNCTION public.normalize_user_bio() RETURNS trigger",
        "    LANGUAGE plpgsql",
        "    AS $$",
        "BEGIN",
        "  IF NEW.bio IS NOT NULL THEN",
        "    NEW.bio := btrim(NEW.bio);",
        "  END IF;",
        "  RETURN NEW;",
        "END;",
        "$$;",
        "",
        "CREATE TRIGGER users_normalize_bio",
        "  BEFORE INSERT OR UPDATE OF bio ON public.users",
        "  FOR EACH ROW EXECUTE FUNCTION public.normalize_user_bio();",
        "",
      ].join("\n"),
    );

    // 4. Regenerate the unreleased tail and verify byte-stability.
    const generated = generateMigrations({
      databaseDir: tempDatabaseDir,
      drizzleCwd: realDatabaseDir,
    });
    expect(generated.mode).toBe("release");
    expect(generated.tag).toBe(nextTag);
    checkMigrations({ databaseDir: tempDatabaseDir, drizzleCwd: realDatabaseDir });

    // 5. Fresh install the full chain on `fresh` and incrementally upgrade `scratch`.
    const freshInstall = await runMigrations({
      databaseUrl: freshUrl,
      migrationsDirectory: migrationsDir,
    });
    expect(freshInstall).toEqual({
      status: "applied",
      applied: [...releasedTags, nextTag],
    });

    const upgradeInstall = await runMigrations({
      databaseUrl: scratchUrl,
      migrationsDirectory: migrationsDir,
    });
    expect(upgradeInstall).toEqual({ status: "applied", applied: [nextTag] });

    // 6. Verify existing rows survived and the new column + trigger work.
    const [upgradedUser] = await sql<{ email: string; bio: string | null }[]>`
      SELECT email, bio FROM users WHERE id = ${user.id}
    `;
    expect(upgradedUser).toEqual({ email: "upgrade@example.com", bio: null });
    expect(await sql`SELECT id FROM drafts WHERE id = ${draft.id}`).toHaveLength(1);
    expect(await sql`SELECT count(*)::int AS count FROM document_edits`).toEqual([{ count: 1 }]);

    const [updatedUser] = await sql<{ bio: string | null }[]>`
      UPDATE users SET bio = '  serial author  ' WHERE id = ${user.id} RETURNING bio
    `;
    expect(updatedUser).toEqual({ bio: "serial author" });

    // 7. Prove the upgraded database catalog matches a fresh install byte-for-byte
    //    and introduced no unexpected function overloads.
    const [freshCatalog, upgradedCatalog] = await Promise.all([
      readDatabaseCatalog(freshSql),
      readDatabaseCatalog(sql),
    ]);
    assertNoUnexpectedFunctionOverloads(freshCatalog.functions);
    expect(upgradedCatalog).toEqual(freshCatalog);
  });
});
