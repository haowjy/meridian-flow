import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MIGRATION_ADVISORY_LOCK_ID, runMigrations } from "@meridian/database/migration-runner";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resolveCurrentRepoRoot } from "./dev-env";
import {
  BASELINE_FREEZE_FILE,
  checkMigrations,
  extractTopLevelSqlStatements,
  freezeBaseline,
  generateCustomMigration,
  generateFreshDrizzleSql,
  generateManualMigration,
  generateMigrations,
  squashBranchMigrations,
} from "./migrations-gen";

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
        "`DROP FUNCTION public.<name>(<old args>)` to your migration " +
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
  const constraints = await sql<
    {
      table_name: string;
      conname: string;
      contype: string;
      condeferrable: boolean;
      condeferred: boolean;
      definition: string;
    }[]
  >`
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
  const enums = await sql`
    SELECT t.typname AS enum_name, e.enumlabel AS value, e.enumsortorder AS sort_order
    FROM pg_enum e
    JOIN pg_type t ON t.oid = e.enumtypid
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public'
    ORDER BY t.typname, e.enumsortorder
  `;
  const extensions = await sql`
    SELECT extname FROM pg_extension ORDER BY extname
  `;
  const [hasLedger] =
    await sql`SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS exists`;
  const ledger = hasLedger.exists
    ? await sql`SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id ASC`
    : [];
  return {
    columns,
    constraints,
    indexes,
    enums,
    functions,
    triggers,
    tableOptions,
    extensions,
    ledger,
  };
}

function normalizeConstraintsForDrizzleParity(
  constraints: Awaited<ReturnType<typeof readDatabaseCatalog>>["constraints"],
) {
  return constraints.map(({ table_name, conname, contype, definition }) => ({
    table_name,
    conname,
    contype,
    // Drizzle cannot express DEFERRABLE / INITIALLY DEFERRED; strip those clauses when comparing against Drizzle DDL.
    definition: definition.replace(/\s+DEFERRABLE(?:\s+INITIALLY\s+(?:DEFERRED|IMMEDIATE))?$/i, ""),
  }));
}

async function resetSchemas(...dbs: postgres.Sql[]): Promise<void> {
  for (const db of dbs) {
    await db`DROP SCHEMA public CASCADE`;
    await db`DROP SCHEMA IF EXISTS drizzle CASCADE`;
    await db`CREATE SCHEMA public`;
  }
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
    await resetSchemas(sql, freshSql);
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

  it("real migration chain matches Drizzle schema catalog and has no unexpected function overloads", async () => {
    const repoRoot = resolveCurrentRepoRoot();
    const realDatabaseDir = path.join(repoRoot, "packages/database");
    const migrationsDir = path.join(realDatabaseDir, "src/migrations");

    await runMigrations({ databaseUrl: scratchUrl, migrationsDirectory: migrationsDir });

    const baselineSql = await readFile(path.join(migrationsDir, "0000_baseline.sql"), "utf8");
    const extensionStmts = extractTopLevelSqlStatements(baselineSql).filter((stmt) =>
      /^CREATE\s+EXTENSION\b/i.test(stmt),
    );
    const freshDdl = generateFreshDrizzleSql({ databaseDir: realDatabaseDir });
    for (const stmt of [...extensionStmts, ...freshDdl]) {
      await freshSql.unsafe(stmt);
    }

    const [migratedCatalog, drizzleCatalog] = await Promise.all([
      readDatabaseCatalog(sql),
      readDatabaseCatalog(freshSql),
    ]);
    assertNoUnexpectedFunctionOverloads(migratedCatalog.functions);
    expect(migratedCatalog.columns).toEqual(drizzleCatalog.columns);
    expect(migratedCatalog.enums).toEqual(drizzleCatalog.enums);
    expect(normalizeConstraintsForDrizzleParity(migratedCatalog.constraints)).toEqual(
      normalizeConstraintsForDrizzleParity(drizzleCatalog.constraints),
    );
    expect(migratedCatalog.indexes).toEqual(drizzleCatalog.indexes);
  });

  it("supports ordered add->backfill->drop, manual renames, and branch squashing on a populated database", async () => {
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

    const migrationsDir = path.join(tempDatabaseDir, "src/migrations");
    const alreadyFrozen = existsSync(path.join(migrationsDir, BASELINE_FREEZE_FILE));

    if (!alreadyFrozen) {
      // Production guard refuses unfrozen baseline.
      await expect(
        runMigrations({
          databaseUrl: scratchUrl,
          migrationsDirectory: migrationsDir,
          requireFrozenBaseline: true,
        }),
      ).rejects.toThrow(/before the baseline is frozen/i);

      const frozen = freezeBaseline({ databaseDir: tempDatabaseDir, drizzleCwd: realDatabaseDir });
      expect(frozen.alreadyFrozen).toBe(false);
      expect(existsSync(path.join(migrationsDir, BASELINE_FREEZE_FILE))).toBe(true);
      expect(existsSync(path.join(tempDatabaseDir, "src/functions"))).toBe(false);
      expect(existsSync(path.join(tempDatabaseDir, "src/schema/sql"))).toBe(false);
    }

    // 1. Install the frozen baseline with production guard enabled, and populate rows.
    const baselineInstall = await runMigrations({
      databaseUrl: scratchUrl,
      migrationsDirectory: migrationsDir,
      requireFrozenBaseline: true,
    });
    expect(baselineInstall.applied.length).toBeGreaterThanOrEqual(1);
    const baseCount = baselineInstall.applied.length;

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

    // 2. Ordered step 1: add nullable column.
    const usersSchemaPath = path.join(tempDatabaseDir, "src/schema/users.ts");
    const originalUsersSchema = await readFile(usersSchemaPath, "utf8");
    await writeFile(
      usersSchemaPath,
      originalUsersSchema.replace(
        'avatarUrl: text("avatar_url"),',
        'avatarUrl: text("avatar_url"),\n    displayHandle: text("display_handle"),',
      ),
    );
    const step1 = generateMigrations({
      databaseDir: tempDatabaseDir,
      drizzleCwd: realDatabaseDir,
      name: "add_display_handle",
      interactive: false,
    });
    expect(step1.mode).toBe("migration");

    // 3. Ordered step 2: custom SQL backfill + trigger between two DDL steps.
    const step2 = generateCustomMigration({
      databaseDir: tempDatabaseDir,
      drizzleCwd: realDatabaseDir,
      name: "backfill_display_handle",
    });
    expect(step2.mode).toBe("custom");
    if (!step2.filePath) throw new Error("expected custom migration filePath");
    await writeFile(
      step2.filePath,
      [
        'UPDATE "users" SET "display_handle" = COALESCE("name", "email") WHERE "display_handle" IS NULL;',
        "--> statement-breakpoint",
        "CREATE OR REPLACE FUNCTION public.normalize_public_handle() RETURNS trigger",
        "    LANGUAGE plpgsql",
        "    AS $$",
        "BEGIN",
        "  NEW.display_handle := btrim(NEW.display_handle);",
        "  RETURN NEW;",
        "END;",
        "$$;",
        "",
      ].join("\n"),
    );

    // 4. Ordered step 3: make column NOT NULL and drop old avatar_url column.
    await writeFile(
      usersSchemaPath,
      originalUsersSchema.replace(
        'avatarUrl: text("avatar_url"),',
        'displayHandle: text("display_handle").notNull(),',
      ),
    );
    expect(() =>
      generateMigrations({
        databaseDir: tempDatabaseDir,
        drizzleCwd: realDatabaseDir,
        name: "finalize_display_handle",
        interactive: false,
      }),
    ).toThrow(/Row-loss or breaking-change lint failed/);

    const step3Tag = `${String(baseCount + 2).padStart(4, "0")}_finalize_display_handle`;
    const step3Path = path.join(migrationsDir, `${step3Tag}.sql`);
    const step3Sql = await readFile(step3Path, "utf8");
    await writeFile(
      step3Path,
      [
        "-- migration-lint:allow set-not-null users.display_handle backfilled in previous migration",
        "-- migration-lint:allow drop-column users.avatar_url replaced in upgrade test",
        step3Sql,
      ].join("\n"),
    );

    // 5. Ordered step 4: non-TTY column rename via --manual.
    await writeFile(
      usersSchemaPath,
      originalUsersSchema.replace(
        'avatarUrl: text("avatar_url"),',
        'publicHandle: text("public_handle").notNull(),',
      ),
    );
    expect(() =>
      generateMigrations({
        databaseDir: tempDatabaseDir,
        drizzleCwd: realDatabaseDir,
        name: "rename_display_handle",
        interactive: false,
      }),
    ).toThrow(/--manual --name rename_display_handle/);

    const step4 = generateManualMigration({
      databaseDir: tempDatabaseDir,
      drizzleCwd: realDatabaseDir,
      name: "rename_display_handle",
    });
    expect(step4.mode).toBe("manual");
    if (!step4.filePath) throw new Error("expected manual migration filePath");
    await writeFile(
      step4.filePath,
      'ALTER TABLE "users" RENAME COLUMN "display_handle" TO "public_handle";\n',
    );
    // Unacknowledged rename fails lint.
    expect(() =>
      checkMigrations({
        databaseDir: tempDatabaseDir,
        drizzleCwd: realDatabaseDir,
        immutableCount: baseCount,
      }),
    ).toThrow(/rename-column users\.display_handle/);

    await writeFile(
      step4.filePath,
      [
        "-- migration-lint:allow rename-column users.display_handle test table rename",
        'ALTER TABLE "users" RENAME COLUMN "display_handle" TO "public_handle";',
        "--> statement-breakpoint",
        "CREATE OR REPLACE FUNCTION public.normalize_public_handle() RETURNS trigger",
        "    LANGUAGE plpgsql",
        "    AS $$",
        "BEGIN",
        "  NEW.public_handle := btrim(NEW.public_handle);",
        "  RETURN NEW;",
        "END;",
        "$$;",
        "--> statement-breakpoint",
        "CREATE TRIGGER users_normalize_public_handle",
        "  BEFORE INSERT OR UPDATE OF public_handle ON public.users",
        "  FOR EACH ROW EXECUTE FUNCTION public.normalize_public_handle();",
        "",
      ].join("\n"),
    );

    checkMigrations({
      databaseDir: tempDatabaseDir,
      drizzleCwd: realDatabaseDir,
      immutableCount: baseCount,
    });

    // 6. Apply all 4 ordered migrations incrementally on populated `scratch` and fresh on `fresh`.
    const upgradeInstall = await runMigrations({
      databaseUrl: scratchUrl,
      migrationsDirectory: migrationsDir,
      requireFrozenBaseline: true,
    });
    expect(upgradeInstall.applied).toHaveLength(4);

    await runMigrations({
      databaseUrl: freshUrl,
      migrationsDirectory: migrationsDir,
      requireFrozenBaseline: true,
    });

    const [upgradedUser] = await sql<{ email: string; public_handle: string }[]>`
      SELECT email, public_handle FROM users WHERE id = ${user.id}
    `;
    expect(upgradedUser).toEqual({ email: "upgrade@example.com", public_handle: "Upgrade Writer" });
    expect(await sql`SELECT id FROM drafts WHERE id = ${draft.id}`).toHaveLength(1);
    expect(await sql`SELECT count(*)::int AS count FROM document_edits`).toEqual([{ count: 1 }]);

    const [trimmed] = await sql<{ public_handle: string }[]>`
      UPDATE users SET public_handle = '  serial author  ' WHERE id = ${user.id} RETURNING public_handle
    `;
    expect(trimmed).toEqual({ public_handle: "serial author" });

    const [freshCatalog, upgradedCatalog] = await Promise.all([
      readDatabaseCatalog(freshSql),
      readDatabaseCatalog(sql),
    ]);
    assertNoUnexpectedFunctionOverloads(freshCatalog.functions);
    expect(upgradedCatalog).toEqual(freshCatalog);

    // 7. Verify db:squash refuses default regenerate on custom/rename SQL, succeeds with --combine.
    expect(() =>
      squashBranchMigrations({
        databaseDir: tempDatabaseDir,
        drizzleCwd: realDatabaseDir,
        immutableCount: baseCount,
        name: "combined_handle",
        interactive: false,
      }),
    ).toThrow(/--combine/);

    const combined = squashBranchMigrations({
      databaseDir: tempDatabaseDir,
      drizzleCwd: realDatabaseDir,
      immutableCount: baseCount,
      name: "combined_handle",
      combine: true,
    });
    expect(combined.squashedCount).toBe(4);
    expect(combined.mode).toBe("combine");
    checkMigrations({
      databaseDir: tempDatabaseDir,
      drizzleCwd: realDatabaseDir,
      immutableCount: baseCount,
    });

    // Combined single migration installs cleanly and produces the identical schema catalog.
    await resetSchemas(freshSql);
    await runMigrations({
      databaseUrl: freshUrl,
      migrationsDirectory: migrationsDir,
      requireFrozenBaseline: true,
    });
    const combinedCatalog = await readDatabaseCatalog(freshSql);
    expect(combinedCatalog.columns).toEqual(upgradedCatalog.columns);
    expect(combinedCatalog.constraints).toEqual(upgradedCatalog.constraints);
    expect(combinedCatalog.indexes).toEqual(upgradedCatalog.indexes);
    expect(combinedCatalog.functions).toEqual(upgradedCatalog.functions);
    expect(combinedCatalog.triggers).toEqual(upgradedCatalog.triggers);

    // 8. Verify default db:squash cleanly regenerates two pure-DDL migrations into one.
    const postCombineBase = baseCount + 1;
    const afterRenameSchema = await readFile(usersSchemaPath, "utf8");
    await writeFile(
      usersSchemaPath,
      afterRenameSchema.replace(
        'publicHandle: text("public_handle").notNull(),',
        'publicHandle: text("public_handle").notNull(),\n    penName: text("pen_name"),',
      ),
    );
    generateMigrations({
      databaseDir: tempDatabaseDir,
      drizzleCwd: realDatabaseDir,
      name: "add_pen_name",
      interactive: false,
    });
    await writeFile(
      usersSchemaPath,
      afterRenameSchema.replace(
        'publicHandle: text("public_handle").notNull(),',
        'publicHandle: text("public_handle").notNull(),\n    penName: text("pen_name"),\n    tagline: text("tagline"),',
      ),
    );
    generateMigrations({
      databaseDir: tempDatabaseDir,
      drizzleCwd: realDatabaseDir,
      name: "add_tagline",
      interactive: false,
    });

    const regened = squashBranchMigrations({
      databaseDir: tempDatabaseDir,
      drizzleCwd: realDatabaseDir,
      immutableCount: postCombineBase,
      name: "add_profile_fields",
      interactive: false,
    });
    expect(regened).toEqual({
      tag: `${String(postCombineBase).padStart(4, "0")}_add_profile_fields`,
      squashedCount: 2,
      mode: "regenerate",
    });
    checkMigrations({
      databaseDir: tempDatabaseDir,
      drizzleCwd: realDatabaseDir,
      immutableCount: postCombineBase,
    });
  });
});
