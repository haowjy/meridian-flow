import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export interface ReleasedMigration {
  tag: string;
  hash: string;
  snapshotHash: string;
  customSql: Record<string, string>;
  functions: Record<string, string>;
}

export interface ReleasedManifest {
  version: 1;
  released: ReleasedMigration[];
}

interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

interface Journal {
  version: string;
  dialect: string;
  entries: JournalEntry[];
}

export interface GeneratedMigrationsResult {
  mode: "baseline" | "release" | "clean";
  tag?: string;
  files: Map<string, Buffer>;
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sha256File(filePath: string): string {
  return sha256(readFileSync(filePath));
}

function padIdx(idx: number): string {
  return String(idx).padStart(4, "0");
}

function deterministicSnapshotId(idx: number): string {
  return `00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`;
}

function releaseTag(idx: number): string {
  return idx === 0 ? "0000_baseline" : `${padIdx(idx)}_release`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function readJsonFile<T>(filePath: string): T {
  return JSON.parse(readFileSync(filePath, "utf8")) as T;
}

function listSqlFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

function readFunctionHashes(databaseDir: string): Record<string, string> {
  const functionsDir = path.join(databaseDir, "src/functions");
  const result: Record<string, string> = {};
  for (const name of listSqlFiles(functionsDir)) {
    result[name] = sha256File(path.join(functionsDir, name));
  }
  return result;
}

export function readReleasedManifest(databaseDir: string): ReleasedManifest {
  const manifestPath = path.join(databaseDir, "src/migrations/released.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing released migrations manifest at ${manifestPath}`);
  }
  const parsed = readJsonFile<Partial<ReleasedManifest>>(manifestPath);
  if (parsed.version !== 1 || !Array.isArray(parsed.released)) {
    throw new Error(`Invalid released migrations manifest at ${manifestPath}`);
  }
  return parsed as ReleasedManifest;
}

export function verifyReleasedIntegrity(databaseDir: string): ReleasedManifest {
  const manifest = readReleasedManifest(databaseDir);
  const migrationsDir = path.join(databaseDir, "src/migrations");
  const sqlDir = path.join(databaseDir, "src/schema/sql");
  const journalPath = path.join(migrationsDir, "meta/_journal.json");

  if (!existsSync(journalPath)) {
    throw new Error(`Missing migration journal at ${journalPath}; run pnpm db:generate`);
  }
  const journal = readJsonFile<Journal>(journalPath);
  if (manifest.released.length > journal.entries.length) {
    throw new Error(
      `released.json lists ${manifest.released.length} released migration(s), but meta/_journal.json only has ${journal.entries.length}`,
    );
  }

  const frozenCustomSql = new Set<string>();
  for (let i = 0; i < manifest.released.length; i++) {
    const released = manifest.released[i];
    const journalEntry = journal.entries[i];
    if (journalEntry.idx !== i || journalEntry.tag !== released.tag) {
      throw new Error(
        `Released migration #${i} mismatch: released.json has "${released.tag}", _journal.json has "${journalEntry.tag}" (idx ${journalEntry.idx})`,
      );
    }

    const migrationPath = path.join(migrationsDir, `${released.tag}.sql`);
    if (!existsSync(migrationPath)) {
      throw new Error(`Released migration file is missing: ${migrationPath}`);
    }
    const actualHash = sha256File(migrationPath);
    if (actualHash !== released.hash) {
      throw new Error(
        `Released migration "${released.tag}.sql" was modified (expected ${released.hash}, got ${actualHash}). Released migrations are immutable; put new changes in the next release migration.`,
      );
    }

    const snapshotName = `${padIdx(i)}_snapshot.json`;
    const snapshotPath = path.join(migrationsDir, "meta", snapshotName);
    if (!existsSync(snapshotPath)) {
      throw new Error(`Released snapshot file is missing: ${snapshotPath}`);
    }
    const actualSnapshotHash = sha256File(snapshotPath);
    if (actualSnapshotHash !== released.snapshotHash) {
      throw new Error(
        `Released snapshot "meta/${snapshotName}" was modified (expected ${released.snapshotHash}, got ${actualSnapshotHash}). Released snapshots are immutable.`,
      );
    }

    for (const [sqlFile, expectedSqlHash] of Object.entries(released.customSql)) {
      frozenCustomSql.add(sqlFile);
      const customPath = path.join(sqlDir, sqlFile);
      if (!existsSync(customPath)) {
        throw new Error(
          `Frozen custom SQL file "src/schema/sql/${sqlFile}" (from ${released.tag}) is missing.`,
        );
      }
      const actualSqlHash = sha256File(customPath);
      if (actualSqlHash !== expectedSqlHash) {
        const nextTag = releaseTag(manifest.released.length);
        throw new Error(
          `Frozen custom SQL file "src/schema/sql/${sqlFile}" (from ${released.tag}) was modified. Do not edit frozen SQL; put changes in src/schema/sql/${nextTag}.sql instead.`,
        );
      }
    }
  }

  const nextTag = releaseTag(manifest.released.length);
  const allowedCustomSql =
    manifest.released.length === 0
      ? new Set(["extensions.sql", "baseline.sql"])
      : new Set([...frozenCustomSql, `${nextTag}.sql`]);
  const strayCustomSql = listSqlFiles(sqlDir).filter((name) => !allowedCustomSql.has(name));
  if (strayCustomSql.length > 0) {
    throw new Error(
      `Unexpected file(s) in src/schema/sql/: ${strayCustomSql.join(", ")}. Expected only ${[...allowedCustomSql].sort().join(", ")}.`,
    );
  }

  const journalTags = new Set(journal.entries.map((entry) => `${entry.tag}.sql`));
  const strayMigrations = listSqlFiles(migrationsDir).filter((name) => !journalTags.has(name));
  if (strayMigrations.length > 0) {
    throw new Error(
      `Unlisted migration file(s) in src/migrations/: ${strayMigrations.join(", ")}; run pnpm db:generate`,
    );
  }

  return manifest;
}

function runDrizzleGenerate(input: {
  drizzleCwd: string;
  schemaPath: string;
  name: string;
  outDir: string;
}): void {
  // drizzle-kit 0.31 prepends `./` when reading existing snapshots from `--out`,
  // which breaks on absolute paths (`.//var/...`) while still exiting 0.
  const relSchema = path.relative(input.drizzleCwd, input.schemaPath);
  const relOut = path.relative(input.drizzleCwd, input.outDir);
  const result = spawnSync(
    "pnpm",
    [
      "exec",
      "drizzle-kit",
      "generate",
      "--dialect=postgresql",
      `--schema=${relSchema}`,
      `--name=${input.name}`,
      `--out=${relOut}`,
    ],
    { cwd: input.drizzleCwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (result.error) throw result.error;
  const output = `${result.stdout}\n${result.stderr}`;
  // drizzle-kit exits 0 on many failures, printing the error to stdout or stderr, so only
  // its success lines count as success.
  if (
    result.status === 0 &&
    !/^Error:/m.test(output) &&
    /Your SQL migration file|No schema changes, nothing to migrate/.test(result.stdout)
  ) {
    return;
  }
  if (/Interactive prompts require a TTY/.test(output)) {
    throw new Error(
      "drizzle-kit needs to ask whether a table or column was renamed, and generation cannot answer. " +
        "Do not rename, or drop one and add another of the same kind on one table, in a single release: " +
        "add the new table or column in this release and drop the old one in a later release.",
    );
  }
  throw new Error(`drizzle-kit generate failed (exit ${result.status}):\n${output.trim()}`);
}

function buildExpectedMigrations(input: {
  databaseDir: string;
  drizzleCwd: string;
  manifest: ReleasedManifest;
}): GeneratedMigrationsResult {
  const { databaseDir, drizzleCwd, manifest } = input;
  const migrationsDir = path.join(databaseDir, "src/migrations");
  const sqlDir = path.join(databaseDir, "src/schema/sql");
  const functionsDir = path.join(databaseDir, "src/functions");
  const schemaPath = path.join(databaseDir, "src/schema/drizzle.ts");
  const temporary = mkdtempSync(path.join(tmpdir(), "meridian-migrations-"));

  try {
    const readTrimmed = (filePath: string) => readFileSync(filePath, "utf8").trim();

    if (manifest.released.length === 0) {
      runDrizzleGenerate({
        drizzleCwd,
        schemaPath,
        name: "baseline",
        outDir: temporary,
      });

      const snapshot = readJsonFile<Record<string, unknown>>(
        path.join(temporary, "meta/0000_snapshot.json"),
      );
      snapshot.id = deterministicSnapshotId(0);
      const journal = readJsonFile<Journal>(path.join(temporary, "meta/_journal.json"));
      journal.entries[0].when = 0;

      const sqlParts = [
        readTrimmed(path.join(sqlDir, "extensions.sql")),
        readTrimmed(path.join(temporary, "0000_baseline.sql")),
        ...listSqlFiles(functionsDir).map((name) => readTrimmed(path.join(functionsDir, name))),
        readTrimmed(path.join(sqlDir, "baseline.sql")),
      ].filter((part) => part.length > 0);
      const sql = `${sqlParts.join("\n--> statement-breakpoint\n")}\n`;

      const files = new Map<string, Buffer>();
      files.set("0000_baseline.sql", Buffer.from(sql, "utf8"));
      files.set("meta/0000_snapshot.json", Buffer.from(`${JSON.stringify(snapshot, null, 2)}\n`));
      files.set("meta/_journal.json", Buffer.from(`${JSON.stringify(journal, null, 2)}\n`));
      files.set("released.json", readFileSync(path.join(migrationsDir, "released.json")));
      return { mode: "baseline", tag: "0000_baseline", files };
    }

    // Released history exists: seed temporary directory with ONLY the frozen chain so Drizzle
    // diffs cleanly against the last released snapshot.
    const existingJournal = readJsonFile<Journal>(path.join(migrationsDir, "meta/_journal.json"));
    const frozenEntries = existingJournal.entries.slice(0, manifest.released.length);
    const frozenJournal: Journal = {
      ...existingJournal,
      entries: frozenEntries,
    };

    mkdirSync(path.join(temporary, "meta"), { recursive: true });
    const files = new Map<string, Buffer>();
    for (let i = 0; i < manifest.released.length; i++) {
      const released = manifest.released[i];
      const sqlFile = `${released.tag}.sql`;
      const snapshotFile = `meta/${padIdx(i)}_snapshot.json`;
      copyFileSync(path.join(migrationsDir, sqlFile), path.join(temporary, sqlFile));
      copyFileSync(path.join(migrationsDir, snapshotFile), path.join(temporary, snapshotFile));
      files.set(sqlFile, readFileSync(path.join(migrationsDir, sqlFile)));
      files.set(snapshotFile, readFileSync(path.join(migrationsDir, snapshotFile)));
    }
    writeFileSync(
      path.join(temporary, "meta/_journal.json"),
      `${JSON.stringify(frozenJournal, null, 2)}\n`,
    );
    files.set("released.json", readFileSync(path.join(migrationsDir, "released.json")));

    const nextIdx = manifest.released.length;
    const nextTag = releaseTag(nextIdx);
    const lastReleased = manifest.released[manifest.released.length - 1];

    // Check custom SQL for the next release.
    const nextCustomSqlPath = path.join(sqlDir, `${nextTag}.sql`);
    const nextCustomSql = existsSync(nextCustomSqlPath) ? readTrimmed(nextCustomSqlPath) : "";

    // Diff src/functions/*.sql against the last released function hashes.
    const currentFunctions = readFunctionHashes(databaseDir);
    const changedFunctionSql: string[] = [];
    for (const [name, currentHash] of Object.entries(currentFunctions)) {
      const prevHash = lastReleased.functions[name];
      if (prevHash === currentHash) continue;
      const content = readTrimmed(path.join(functionsDir, name));
      if (prevHash !== undefined && !/\bCREATE\s+OR\s+REPLACE\s+FUNCTION\b/i.test(content)) {
        throw new Error(
          `Function file "src/functions/${name}" was modified after ${lastReleased.tag} and must use CREATE OR REPLACE FUNCTION so upgrades update it in place.`,
        );
      }
      if (content.length > 0) changedFunctionSql.push(content);
    }

    for (const prevName of Object.keys(lastReleased.functions)) {
      if (prevName in currentFunctions) continue;
      const stem = path.basename(prevName, ".sql");
      const dropPattern = new RegExp(
        `\\bDROP\\s+FUNCTION\\s+(?:IF\\s+EXISTS\\s+)?(?:(?:"?public"?\\.)?"?${escapeRegExp(stem)}"?)\\b`,
        "i",
      );
      if (!dropPattern.test(nextCustomSql)) {
        throw new Error(
          `Function file "src/functions/${prevName}" was removed after ${lastReleased.tag}. Add an explicit DROP FUNCTION statement to src/schema/sql/${nextTag}.sql so upgraded and fresh databases drop it.`,
        );
      }
    }

    // Run Drizzle diff against the frozen snapshot.
    runDrizzleGenerate({
      drizzleCwd,
      schemaPath,
      name: "release",
      outDir: temporary,
    });

    const generatedSqlPath = path.join(temporary, `${nextTag}.sql`);
    const generatedSnapshotPath = path.join(temporary, `meta/${padIdx(nextIdx)}_snapshot.json`);
    const drizzleSql = existsSync(generatedSqlPath) ? readTrimmed(generatedSqlPath) : "";

    const sqlParts = [drizzleSql, ...changedFunctionSql, nextCustomSql].filter(
      (part) => part.length > 0,
    );

    if (sqlParts.length === 0) {
      files.set("meta/_journal.json", Buffer.from(`${JSON.stringify(frozenJournal, null, 2)}\n`));
      return { mode: "clean", files };
    }

    const prevSnapshot = readJsonFile<{ id: string }>(
      path.join(temporary, `meta/${padIdx(nextIdx - 1)}_snapshot.json`),
    );
    const nextSnapshot = existsSync(generatedSnapshotPath)
      ? readJsonFile<Record<string, unknown>>(generatedSnapshotPath)
      : { ...prevSnapshot };
    nextSnapshot.id = deterministicSnapshotId(nextIdx);
    nextSnapshot.prevId = prevSnapshot.id;

    const nextJournal: Journal = {
      ...frozenJournal,
      entries: [
        ...frozenEntries,
        {
          idx: nextIdx,
          version: frozenJournal.version,
          when: nextIdx,
          tag: nextTag,
          breakpoints: true,
        },
      ],
    };

    const sql = `${sqlParts.join("\n--> statement-breakpoint\n")}\n`;
    files.set(`${nextTag}.sql`, Buffer.from(sql, "utf8"));
    files.set(
      `meta/${padIdx(nextIdx)}_snapshot.json`,
      Buffer.from(`${JSON.stringify(nextSnapshot, null, 2)}\n`),
    );
    files.set("meta/_journal.json", Buffer.from(`${JSON.stringify(nextJournal, null, 2)}\n`));
    return { mode: "release", tag: nextTag, files };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function listMigrationTreeFiles(migrationsDir: string): string[] {
  const result: string[] = [];
  if (!existsSync(migrationsDir)) return result;
  for (const entry of readdirSync(migrationsDir, { withFileTypes: true })) {
    if (entry.isFile()) {
      result.push(entry.name);
    } else if (entry.isDirectory() && entry.name === "meta") {
      for (const metaEntry of readdirSync(path.join(migrationsDir, "meta"), {
        withFileTypes: true,
      })) {
        if (metaEntry.isFile()) result.push(`meta/${metaEntry.name}`);
      }
    }
  }
  return result.sort();
}

export function generateMigrations(input: {
  databaseDir: string;
  drizzleCwd?: string;
}): GeneratedMigrationsResult {
  const databaseDir = input.databaseDir;
  const drizzleCwd = input.drizzleCwd ?? databaseDir;
  const manifest = verifyReleasedIntegrity(databaseDir);
  const result = buildExpectedMigrations({ databaseDir, drizzleCwd, manifest });

  const migrationsDir = path.join(databaseDir, "src/migrations");
  mkdirSync(path.join(migrationsDir, "meta"), { recursive: true });

  // Remove any stale unreleased files (e.g., if a change since the last freeze was reverted).
  const existing = listMigrationTreeFiles(migrationsDir);
  for (const relPath of existing) {
    if (!result.files.has(relPath)) {
      rmSync(path.join(migrationsDir, relPath));
    }
  }

  for (const [relPath, content] of result.files) {
    const dest = path.join(migrationsDir, relPath);
    if (existsSync(dest) && readFileSync(dest).equals(content)) continue;
    writeFileSync(dest, content);
  }

  return result;
}

export function freezeMigrations(input: { databaseDir: string; drizzleCwd?: string }): {
  frozen: string[];
  manifest: ReleasedManifest;
} {
  const databaseDir = input.databaseDir;
  const drizzleCwd = input.drizzleCwd ?? databaseDir;

  // Verify existing released history and ensure generated files match current schema before freezing.
  checkMigrations({ databaseDir, drizzleCwd });

  const manifest = readReleasedManifest(databaseDir);
  const migrationsDir = path.join(databaseDir, "src/migrations");
  const sqlDir = path.join(databaseDir, "src/schema/sql");
  const journal = readJsonFile<Journal>(path.join(migrationsDir, "meta/_journal.json"));

  const newlyFrozen: string[] = [];
  const nextReleased = [...manifest.released];
  const currentFunctions = readFunctionHashes(databaseDir);

  for (let i = manifest.released.length; i < journal.entries.length; i++) {
    const entry = journal.entries[i];
    const migrationPath = path.join(migrationsDir, `${entry.tag}.sql`);
    const snapshotPath = path.join(migrationsDir, `meta/${padIdx(i)}_snapshot.json`);

    const customSql: Record<string, string> = {};
    if (i === 0) {
      customSql["extensions.sql"] = sha256File(path.join(sqlDir, "extensions.sql"));
      customSql["baseline.sql"] = sha256File(path.join(sqlDir, "baseline.sql"));
    } else {
      const releaseSqlName = `${entry.tag}.sql`;
      const releaseSqlPath = path.join(sqlDir, releaseSqlName);
      if (existsSync(releaseSqlPath)) {
        customSql[releaseSqlName] = sha256File(releaseSqlPath);
      }
    }

    nextReleased.push({
      tag: entry.tag,
      hash: sha256File(migrationPath),
      snapshotHash: sha256File(snapshotPath),
      customSql,
      functions: currentFunctions,
    });
    newlyFrozen.push(entry.tag);
  }

  const nextManifest: ReleasedManifest = {
    version: 1,
    released: nextReleased,
  };
  if (newlyFrozen.length > 0) {
    writeFileSync(
      path.join(migrationsDir, "released.json"),
      `${JSON.stringify(nextManifest, null, 2)}\n`,
    );
  }
  return { frozen: newlyFrozen, manifest: nextManifest };
}

export function checkMigrations(input: { databaseDir: string; drizzleCwd?: string }): void {
  const databaseDir = input.databaseDir;
  const drizzleCwd = input.drizzleCwd ?? databaseDir;
  const manifest = verifyReleasedIntegrity(databaseDir);
  const expected = buildExpectedMigrations({ databaseDir, drizzleCwd, manifest });

  const migrationsDir = path.join(databaseDir, "src/migrations");
  const actualFiles = new Set(listMigrationTreeFiles(migrationsDir));
  const diffs: string[] = [];

  for (const [relPath, expectedBytes] of expected.files) {
    const fullPath = path.join(migrationsDir, relPath);
    if (!actualFiles.has(relPath)) {
      diffs.push(`missing ${relPath}`);
      continue;
    }
    const actualBytes = readFileSync(fullPath);
    if (!actualBytes.equals(expectedBytes)) {
      diffs.push(`out of date ${relPath}`);
    }
  }
  for (const relPath of actualFiles) {
    if (!expected.files.has(relPath)) {
      diffs.push(`unexpected ${relPath}`);
    }
  }

  if (diffs.length > 0) {
    throw new Error(
      `Generated migrations are out of date (${diffs.join(", ")}). Run \`pnpm db:generate\` and commit the result.`,
    );
  }
}
