import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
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
import { isDeepStrictEqual } from "node:util";
import {
  BASELINE_FREEZE_FILE,
  type BaselineFreeze,
  formatBaselineFreeze,
  parseBaselineFreeze,
} from "@meridian/database/migration-runner";
import { extractTopLevelSqlStatements, lintMigrationSql } from "./migrations-lint";

export {
  BASELINE_FREEZE_FILE,
  type BaselineFreeze,
  extractTopLevelSqlStatements,
  formatBaselineFreeze,
  lintMigrationSql,
  parseBaselineFreeze,
};

export interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

export interface Journal {
  version: string;
  dialect: string;
  entries: JournalEntry[];
}

interface DrizzleSnapshot extends Record<string, unknown> {
  id: string;
  prevId: string;
  version: string;
  tables?: Record<string, { name?: string; schema?: string; columns?: Record<string, unknown> }>;
  enums?: Record<string, unknown>;
}

export interface GenerateResult {
  mode: "baseline" | "migration" | "custom" | "manual" | "clean";
  tag?: string;
  filePath?: string;
}

export interface SquashResult {
  tag: string;
  squashedCount: number;
  mode: "regenerate" | "combine";
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/i;
const WORKER_PATH = path.join(import.meta.dirname, "drizzle-snapshot-worker.ts");

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sha256File(filePath: string): string {
  return sha256(readFileSync(filePath));
}

export function padIdx(idx: number): string {
  return String(idx).padStart(4, "0");
}

function deterministicBaselineSnapshotId(): string {
  return "00000000-0000-4000-8000-000000000001";
}

function validateSlug(name: string): string {
  const trimmed = name.trim();
  if (!SLUG_RE.test(trimmed)) {
    throw new Error(
      `Invalid migration name "${name}". Use letters, digits, underscores, or hyphens (e.g. add_user_bio).`,
    );
  }
  return trimmed;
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

function ensureTrailingNewline(filePath: string): void {
  const content = readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
  const normalized = content.endsWith("\n") ? content : `${content}\n`;
  if (normalized !== content) {
    writeFileSync(filePath, normalized);
  }
}

export function readBaselineFreeze(databaseDir: string): BaselineFreeze | null {
  const freezePath = path.join(databaseDir, "src/migrations", BASELINE_FREEZE_FILE);
  if (!existsSync(freezePath)) return null;
  return parseBaselineFreeze(readFileSync(freezePath, "utf8"), freezePath);
}

function runSnapshotWorker<T>(
  mode: "snapshot" | "fresh-sql" | "diff-sql",
  drizzleCwd: string,
  input: string,
  prevId?: string,
): T {
  const args = ["--import", "tsx", WORKER_PATH, mode, drizzleCwd, input];
  if (prevId) args.push(prevId);
  const result = spawnSync(process.execPath, args, {
    cwd: drizzleCwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `Failed to serialize Drizzle schema (${mode}, exit ${result.status}):\n${result.stderr.trim() || result.stdout.trim()}`,
    );
  }
  return JSON.parse(result.stdout) as T;
}

function loadCurrentDrizzleSnapshot(
  databaseDir: string,
  drizzleCwd: string,
  prevId?: string,
): DrizzleSnapshot {
  const schemaPath = path.join(databaseDir, "src/schema/drizzle.ts");
  return runSnapshotWorker<DrizzleSnapshot>("snapshot", drizzleCwd, schemaPath, prevId);
}

export function generateFreshDrizzleSql(input: {
  databaseDir: string;
  drizzleCwd?: string;
}): string[] {
  const schemaPath = path.join(input.databaseDir, "src/schema/drizzle.ts");
  return runSnapshotWorker<string[]>(
    "fresh-sql",
    input.drizzleCwd ?? input.databaseDir,
    schemaPath,
  );
}

function generateDrizzleDiffs(
  drizzleCwd: string,
  pairs: [DrizzleSnapshot, DrizzleSnapshot][],
): (string[] | null)[] {
  const temporary = mkdtempSync(path.join(tmpdir(), "meridian-diff-"));
  try {
    const pairsPath = path.join(temporary, "pairs.json");
    writeFileSync(pairsPath, JSON.stringify(pairs));
    return runSnapshotWorker<(string[] | null)[]>("diff-sql", drizzleCwd, pairsPath);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function stripSnapshotMetadata(snapshot: Record<string, unknown>): Record<string, unknown> {
  const { id: _id, prevId: _prevId, _meta, ...rest } = snapshot;
  return rest;
}

function snapshotsHaveSameSchema(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return isDeepStrictEqual(stripSnapshotMetadata(a), stripSnapshotMetadata(b));
}

function summarizeSnapshotDiff(prev: DrizzleSnapshot, cur: DrizzleSnapshot): string[] {
  const lines: string[] = [];
  const prevTables = prev.tables ?? {};
  const curTables = cur.tables ?? {};

  const addedTables = Object.keys(curTables)
    .filter((k) => !(k in prevTables))
    .sort();
  const removedTables = Object.keys(prevTables)
    .filter((k) => !(k in curTables))
    .sort();
  if (addedTables.length > 0) lines.push(`added table(s): ${addedTables.join(", ")}`);
  if (removedTables.length > 0) lines.push(`removed table(s): ${removedTables.join(", ")}`);

  for (const key of Object.keys(curTables).sort()) {
    if (!(key in prevTables)) continue;
    const prevCols = prevTables[key]?.columns ?? {};
    const curCols = curTables[key]?.columns ?? {};
    const addedCols = Object.keys(curCols)
      .filter((c) => !(c in prevCols))
      .sort();
    const removedCols = Object.keys(prevCols)
      .filter((c) => !(c in curCols))
      .sort();
    if (addedCols.length > 0 || removedCols.length > 0) {
      const parts: string[] = [];
      if (removedCols.length > 0) parts.push(`removed [${removedCols.join(", ")}]`);
      if (addedCols.length > 0) parts.push(`added [${addedCols.join(", ")}]`);
      lines.push(`table ${key}: ${parts.join(", ")}`);
    } else if (!isDeepStrictEqual(prevTables[key], curTables[key])) {
      lines.push(`table ${key}: altered columns, constraints, or indexes`);
    }
  }

  const prevEnums = prev.enums ?? {};
  const curEnums = cur.enums ?? {};
  const addedEnums = Object.keys(curEnums)
    .filter((k) => !(k in prevEnums))
    .sort();
  const removedEnums = Object.keys(prevEnums)
    .filter((k) => !(k in curEnums))
    .sort();
  if (addedEnums.length > 0) lines.push(`added enum(s): ${addedEnums.join(", ")}`);
  if (removedEnums.length > 0) lines.push(`removed enum(s): ${removedEnums.join(", ")}`);

  if (lines.length === 0) {
    lines.push("schema changed (check constraints, policies, views, or sequences)");
  }
  return lines;
}

function verifyFrozenChainIntegrity(databaseDir: string): {
  freeze: BaselineFreeze;
  journal: Journal;
  snapshots: DrizzleSnapshot[];
} {
  const freeze = readBaselineFreeze(databaseDir);
  if (!freeze) {
    throw new Error("Internal error: verifyFrozenChainIntegrity called before baseline freeze");
  }

  const functionsDir = path.join(databaseDir, "src/functions");
  const sqlDir = path.join(databaseDir, "src/schema/sql");
  const leftoverDirs: string[] = [];
  if (existsSync(functionsDir)) leftoverDirs.push("src/functions/");
  if (existsSync(sqlDir)) leftoverDirs.push("src/schema/sql/");
  if (leftoverDirs.length > 0) {
    throw new Error(
      `Baseline is frozen; remove ${leftoverDirs.join(" and ")}. Put new functions, triggers, or custom SQL in a migration via \`pnpm db:generate --custom --name <slug>\`.`,
    );
  }

  const migrationsDir = path.join(databaseDir, "src/migrations");
  const journalPath = path.join(migrationsDir, "meta/_journal.json");
  if (!existsSync(journalPath)) {
    throw new Error(`Missing migration journal at ${journalPath}.`);
  }
  const journal = readJsonFile<Journal>(journalPath);
  if (!Array.isArray(journal.entries) || journal.entries.length === 0) {
    throw new Error(`Migration journal ${journalPath} has no entries.`);
  }

  const expectedFiles = new Set<string>([BASELINE_FREEZE_FILE, "meta/_journal.json"]);
  const snapshots: DrizzleSnapshot[] = [];

  for (let i = 0; i < journal.entries.length; i++) {
    const entry = journal.entries[i];
    if (
      entry.idx !== i ||
      typeof entry.tag !== "string" ||
      entry.tag.length === 0 ||
      typeof entry.when !== "number" ||
      !Number.isInteger(entry.when)
    ) {
      throw new Error(`Invalid migration journal entry at index ${i} in ${journalPath}.`);
    }
    if (i === 0 && entry.tag !== "0000_baseline") {
      throw new Error(
        `First migration in ${journalPath} must be 0000_baseline (got ${entry.tag}).`,
      );
    }
    if (i > 0 && entry.when <= journal.entries[i - 1].when) {
      throw new Error(
        `Migration journal timestamps must strictly increase: ${entry.tag} (when=${entry.when}) <= ${journal.entries[i - 1].tag} (when=${journal.entries[i - 1].when}).`,
      );
    }

    const sqlRel = `${entry.tag}.sql`;
    const sqlPath = path.join(migrationsDir, sqlRel);
    if (!existsSync(sqlPath)) {
      throw new Error(`Missing migration file: ${sqlPath}`);
    }
    expectedFiles.add(sqlRel);

    const snapshotRel = `meta/${padIdx(i)}_snapshot.json`;
    const snapshotPath = path.join(migrationsDir, snapshotRel);
    if (!existsSync(snapshotPath)) {
      throw new Error(`Missing migration snapshot: ${snapshotPath}`);
    }
    expectedFiles.add(snapshotRel);

    const snapshot = readJsonFile<DrizzleSnapshot>(snapshotPath);
    if (i > 0 && snapshot.prevId !== snapshots[i - 1].id) {
      throw new Error(
        `Snapshot chain broken at ${snapshotRel}: prevId "${snapshot.prevId}" does not match previous snapshot id "${snapshots[i - 1].id}". Resolve migration merge conflicts and regenerate your branch migrations.`,
      );
    }
    snapshots.push(snapshot);
  }

  const actualBaselineHash = sha256File(path.join(migrationsDir, "0000_baseline.sql"));
  if (actualBaselineHash !== freeze.baselineHash) {
    throw new Error(
      `Frozen baseline 0000_baseline.sql was modified (expected ${freeze.baselineHash}, got ${actualBaselineHash}). Add a new forward migration instead.`,
    );
  }
  const actualSnapshotHash = sha256File(path.join(migrationsDir, "meta/0000_snapshot.json"));
  if (actualSnapshotHash !== freeze.snapshotHash) {
    throw new Error(
      `Frozen baseline snapshot meta/0000_snapshot.json was modified (expected ${freeze.snapshotHash}, got ${actualSnapshotHash}). Add a new forward migration instead.`,
    );
  }

  const strayFiles = listMigrationTreeFiles(migrationsDir).filter((f) => !expectedFiles.has(f));
  if (strayFiles.length > 0) {
    throw new Error(
      `Unexpected file(s) in src/migrations/: ${strayFiles.join(", ")}. Remove stray files or regenerate cleanly.`,
    );
  }

  return { freeze, journal, snapshots };
}

function invokeDrizzleKitGenerate(input: {
  drizzleCwd: string;
  schemaPath: string;
  outDir: string;
  name?: string;
  custom?: boolean;
  interactive?: boolean;
}): { status: number | null; output: string } {
  // drizzle-kit 0.31 prepends `./` when reading existing snapshots from `--out`,
  // which breaks on absolute paths (`.//var/...`) while still exiting 0.
  const relSchema = path.relative(input.drizzleCwd, input.schemaPath);
  const relOut = path.relative(input.drizzleCwd, input.outDir);
  const args = [
    "exec",
    "drizzle-kit",
    "generate",
    "--dialect=postgresql",
    `--schema=${relSchema}`,
    `--out=${relOut}`,
  ];
  if (input.name) args.push(`--name=${input.name}`);
  if (input.custom) args.push("--custom");

  const useTty = Boolean(input.interactive && process.stdin.isTTY && process.stdout.isTTY);
  const result = spawnSync("pnpm", args, {
    cwd: input.drizzleCwd,
    encoding: "utf8",
    stdio: useTty ? "inherit" : ["ignore", "pipe", "pipe"],
  });
  if (result.error) throw result.error;
  const output = useTty ? "" : `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  return { status: result.status, output };
}

function buildPreFreezeBaseline(input: {
  databaseDir: string;
  drizzleCwd: string;
}): Map<string, Buffer> {
  const { databaseDir, drizzleCwd } = input;
  const sqlDir = path.join(databaseDir, "src/schema/sql");
  const functionsDir = path.join(databaseDir, "src/functions");
  const schemaPath = path.join(databaseDir, "src/schema/drizzle.ts");

  const allowedSql = new Set(["extensions.sql", "baseline.sql"]);
  const straySql = listSqlFiles(sqlDir).filter((name) => !allowedSql.has(name));
  if (straySql.length > 0) {
    throw new Error(
      `Unexpected file(s) in src/schema/sql/: ${straySql.join(", ")}. Before freezing the baseline, only extensions.sql and baseline.sql belong there.`,
    );
  }

  const temporary = mkdtempSync(path.join(tmpdir(), "meridian-baseline-"));
  try {
    const { status, output } = invokeDrizzleKitGenerate({
      drizzleCwd,
      schemaPath,
      outDir: temporary,
      name: "baseline",
      interactive: false,
    });
    if (
      status !== 0 ||
      /^Error:/m.test(output) ||
      !/Your SQL migration file|No schema changes, nothing to migrate/.test(output)
    ) {
      throw new Error(`drizzle-kit generate failed (exit ${status}):\n${output.trim()}`);
    }

    const readTrimmed = (filePath: string) => readFileSync(filePath, "utf8").trim();
    const snapshot = readJsonFile<Record<string, unknown>>(
      path.join(temporary, "meta/0000_snapshot.json"),
    );
    snapshot.id = deterministicBaselineSnapshotId();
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
    return files;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function normalizeLatestJournalAndFiles(migrationsDir: string): JournalEntry {
  const journalPath = path.join(migrationsDir, "meta/_journal.json");
  const journal = readJsonFile<Journal>(journalPath);
  const lastIdx = journal.entries.length - 1;
  const entry = journal.entries[lastIdx];
  if (lastIdx > 0) {
    const prevWhen = journal.entries[lastIdx - 1].when;
    if (entry.when <= prevWhen) {
      entry.when = prevWhen + 1;
    }
  }
  writeFileSync(journalPath, `${JSON.stringify(journal, null, 2)}\n`);
  ensureTrailingNewline(path.join(migrationsDir, `${entry.tag}.sql`));
  ensureTrailingNewline(path.join(migrationsDir, `meta/${padIdx(lastIdx)}_snapshot.json`));
  return entry;
}

export function generateMigrations(input: {
  databaseDir: string;
  drizzleCwd?: string;
  name?: string;
  interactive?: boolean;
}): GenerateResult {
  const databaseDir = input.databaseDir;
  const drizzleCwd = input.drizzleCwd ?? databaseDir;
  const migrationsDir = path.join(databaseDir, "src/migrations");
  const freeze = readBaselineFreeze(databaseDir);

  if (!freeze) {
    const files = buildPreFreezeBaseline({ databaseDir, drizzleCwd });
    mkdirSync(path.join(migrationsDir, "meta"), { recursive: true });
    for (const relPath of listMigrationTreeFiles(migrationsDir)) {
      if (!files.has(relPath)) rmSync(path.join(migrationsDir, relPath));
    }
    for (const [relPath, content] of files) {
      const dest = path.join(migrationsDir, relPath);
      if (existsSync(dest) && readFileSync(dest).equals(content)) continue;
      writeFileSync(dest, content);
    }
    return {
      mode: "baseline",
      tag: "0000_baseline",
      filePath: path.join(migrationsDir, "0000_baseline.sql"),
    };
  }

  const slug = input.name ? validateSlug(input.name) : undefined;
  const { journal: beforeJournal, snapshots } = verifyFrozenChainIntegrity(databaseDir);
  const latestSnapshot = snapshots[snapshots.length - 1];
  const schemaPath = path.join(databaseDir, "src/schema/drizzle.ts");

  const { status, output } = invokeDrizzleKitGenerate({
    drizzleCwd,
    schemaPath,
    outDir: migrationsDir,
    name: slug,
    interactive: input.interactive ?? true,
  });

  const afterJournal = readJsonFile<Journal>(path.join(migrationsDir, "meta/_journal.json"));
  const addedCount = afterJournal.entries.length - beforeJournal.entries.length;

  if (status !== 0 || /^Error:/m.test(output)) {
    if (/Interactive prompts require a TTY/i.test(output)) {
      throw new Error(nonTtyRenameHint(slug));
    }
    throw new Error(`drizzle-kit generate failed (exit ${status}):\n${output.trim()}`);
  }

  if (addedCount === 0) {
    const currentSnapshot = loadCurrentDrizzleSnapshot(databaseDir, drizzleCwd);
    if (snapshotsHaveSameSchema(latestSnapshot, currentSnapshot)) {
      return { mode: "clean" };
    }
    if (/Interactive prompts require a TTY/i.test(output)) {
      throw new Error(nonTtyRenameHint(slug));
    }
    // drizzle-kit 0.31 catches prompt/diff errors and exits 0 without writing a migration (issue #6767).
    throw new Error(
      `drizzle-kit generate exited 0 without writing a migration, but src/schema/ differs from the latest snapshot.${
        output.trim() ? `\nOutput:\n${output.trim()}` : ""
      }\n${nonTtyRenameHint(slug)}`,
    );
  }

  const entry = normalizeLatestJournalAndFiles(migrationsDir);
  const filePath = path.join(migrationsDir, `${entry.tag}.sql`);
  lintMigrationSql({ sql: readFileSync(filePath, "utf8"), tag: entry.tag });
  return { mode: "migration", tag: entry.tag, filePath };
}

function nonTtyRenameHint(slug?: string): string {
  const exampleSlug = slug ?? "<name>";
  return (
    "drizzle-kit needs an interactive TTY to decide whether a table or column was renamed vs dropped and recreated.\n" +
    "- In an interactive terminal, re-run `pnpm db:generate` to answer Drizzle's prompt directly.\n" +
    `- In a non-interactive environment (AI agent or script), run:\n` +
    `    pnpm db:generate --manual --name ${exampleSlug}\n` +
    "  then write the exact RENAME / ALTER SQL in the generated file and verify with `pnpm test:db`."
  );
}

export function generateCustomMigration(input: {
  databaseDir: string;
  drizzleCwd?: string;
  name: string;
}): GenerateResult {
  const databaseDir = input.databaseDir;
  const drizzleCwd = input.drizzleCwd ?? databaseDir;
  const migrationsDir = path.join(databaseDir, "src/migrations");

  if (!readBaselineFreeze(databaseDir)) {
    throw new Error(
      "Baseline is not frozen yet; edit src/schema/sql/baseline.sql or src/functions/ and run `pnpm db:generate` instead of --custom.",
    );
  }

  const slug = validateSlug(input.name);
  const { journal: beforeJournal } = verifyFrozenChainIntegrity(databaseDir);
  const schemaPath = path.join(databaseDir, "src/schema/drizzle.ts");

  const { status, output } = invokeDrizzleKitGenerate({
    drizzleCwd,
    schemaPath,
    outDir: migrationsDir,
    name: slug,
    custom: true,
    interactive: false,
  });

  const afterJournal = readJsonFile<Journal>(path.join(migrationsDir, "meta/_journal.json"));
  if (
    status !== 0 ||
    /^Error:/m.test(output) ||
    afterJournal.entries.length !== beforeJournal.entries.length + 1
  ) {
    throw new Error(`drizzle-kit generate --custom failed (exit ${status}):\n${output.trim()}`);
  }

  const entry = normalizeLatestJournalAndFiles(migrationsDir);
  const filePath = path.join(migrationsDir, `${entry.tag}.sql`);
  writeFileSync(
    filePath,
    [
      `-- Custom SQL migration: ${entry.tag}`,
      "-- Put hand-written DDL, triggers, functions, or data backfills below.",
      "-- Separate statements with `--> statement-breakpoint` if needed.",
      "",
    ].join("\n"),
  );
  return { mode: "custom", tag: entry.tag, filePath };
}

export function generateManualMigration(input: {
  databaseDir: string;
  drizzleCwd?: string;
  name: string;
}): GenerateResult {
  const databaseDir = input.databaseDir;
  const drizzleCwd = input.drizzleCwd ?? databaseDir;
  const migrationsDir = path.join(databaseDir, "src/migrations");

  if (!readBaselineFreeze(databaseDir)) {
    throw new Error(
      "Baseline is not frozen yet; edit src/schema/ and run `pnpm db:generate` instead of --manual.",
    );
  }

  const slug = validateSlug(input.name);
  const { journal, snapshots } = verifyFrozenChainIntegrity(databaseDir);
  const prevEntry = journal.entries[journal.entries.length - 1];
  const prevSnapshot = snapshots[snapshots.length - 1];
  const currentSnapshot = loadCurrentDrizzleSnapshot(databaseDir, drizzleCwd, prevSnapshot.id);

  if (snapshotsHaveSameSchema(prevSnapshot, currentSnapshot)) {
    throw new Error(
      "No Drizzle schema changes detected in src/schema/. Use `pnpm db:generate --custom --name <slug>` for custom SQL with no Drizzle schema change.",
    );
  }

  const nextIdx = journal.entries.length;
  const prefix = padIdx(nextIdx);
  const tag = `${prefix}_${slug}`;
  const when = Math.max(Date.now(), prevEntry.when + 1);

  const snapshotToSave = {
    ...currentSnapshot,
    prevId: prevSnapshot.id,
    _meta: { columns: {}, schemas: {}, tables: {} },
  };
  writeFileSync(
    path.join(migrationsDir, `meta/${prefix}_snapshot.json`),
    `${JSON.stringify(snapshotToSave, null, 2)}\n`,
  );

  const nextJournal: Journal = {
    ...journal,
    entries: [
      ...journal.entries,
      {
        idx: nextIdx,
        version: String(currentSnapshot.version ?? journal.version),
        when,
        tag,
        breakpoints: true,
      },
    ],
  };
  writeFileSync(
    path.join(migrationsDir, "meta/_journal.json"),
    `${JSON.stringify(nextJournal, null, 2)}\n`,
  );

  const diffSummary = summarizeSnapshotDiff(prevSnapshot, currentSnapshot);
  const filePath = path.join(migrationsDir, `${tag}.sql`);
  writeFileSync(
    filePath,
    [
      `-- Manual schema migration: ${tag}`,
      `-- Snapshot meta/${prefix}_snapshot.json has been updated to match src/schema/.`,
      "-- Write the exact Postgres SQL below (e.g. ALTER TABLE ... RENAME COLUMN ...),",
      "-- then run `pnpm db:migrate` and `pnpm test:db` to verify catalog parity.",
      "--",
      `-- Detected schema changes since ${prevEntry.tag}:`,
      ...diffSummary.map((line) => `--   ${line}`),
      "",
    ].join("\n"),
  );

  return { mode: "manual", tag, filePath };
}

// A branch migration is regenerable only when its SQL is exactly what drizzle-kit produces
// for its snapshot step; anything hand-written (renames, backfills, extra DDL) would be lost.
function findNonRegenerableMigrations(
  migrationsDir: string,
  drizzleCwd: string,
  journal: Journal,
  snapshots: DrizzleSnapshot[],
  startIdx: number,
): string[] {
  const indexes = journal.entries.slice(startIdx).map((entry) => entry.idx);
  const diffs = generateDrizzleDiffs(
    drizzleCwd,
    indexes.map((i) => [snapshots[i - 1], snapshots[i]]),
  );
  const blocking: string[] = [];
  indexes.forEach((i, n) => {
    const tag = journal.entries[i].tag;
    const expected = diffs[n];
    if (expected === null) {
      blocking.push(`${tag}.sql (rename: drizzle-kit cannot regenerate it without a prompt)`);
      return;
    }
    const actual = extractTopLevelSqlStatements(
      readFileSync(path.join(migrationsDir, `${tag}.sql`), "utf8"),
    );
    const generated = expected.flatMap((stmt) => extractTopLevelSqlStatements(stmt));
    if (!isDeepStrictEqual(actual, generated)) {
      blocking.push(`${tag}.sql (hand-written SQL that drizzle-kit would not regenerate)`);
    }
  });
  return blocking;
}

export function squashBranchMigrations(input: {
  databaseDir: string;
  drizzleCwd?: string;
  immutableCount: number;
  name: string;
  combine?: boolean;
  interactive?: boolean;
}): SquashResult {
  const databaseDir = input.databaseDir;
  const drizzleCwd = input.drizzleCwd ?? databaseDir;
  const migrationsDir = path.join(databaseDir, "src/migrations");

  if (!readBaselineFreeze(databaseDir)) {
    throw new Error(
      "Baseline is not frozen yet; pre-freeze schema changes already regenerate into a single 0000_baseline.sql.",
    );
  }

  const slug = validateSlug(input.name);
  const { journal, snapshots } = verifyFrozenChainIntegrity(databaseDir);
  const baseCount = Math.max(1, input.immutableCount);
  const branchEntries = journal.entries.slice(baseCount);

  if (branchEntries.length <= 1) {
    throw new Error(
      `Only ${branchEntries.length} migration(s) ahead of origin/main; nothing to squash.`,
    );
  }

  if (input.combine) {
    const sqlParts = branchEntries.map((entry) =>
      readFileSync(path.join(migrationsDir, `${entry.tag}.sql`), "utf8").trim(),
    );
    const combinedSql = `${sqlParts.filter((p) => p.length > 0).join("\n--> statement-breakpoint\n")}\n`;

    const prevEntry = journal.entries[baseCount - 1];
    const prevSnapshot = snapshots[baseCount - 1];
    const finalSnapshot = {
      ...snapshots[snapshots.length - 1],
      prevId: prevSnapshot.id,
    };

    const newPrefix = padIdx(baseCount);
    const newTag = `${newPrefix}_${slug}`;
    const newWhen = Math.max(Date.now(), prevEntry.when + 1);

    for (const entry of branchEntries) {
      rmSync(path.join(migrationsDir, `${entry.tag}.sql`), { force: true });
      rmSync(path.join(migrationsDir, `meta/${padIdx(entry.idx)}_snapshot.json`), { force: true });
    }

    writeFileSync(path.join(migrationsDir, `${newTag}.sql`), combinedSql);
    writeFileSync(
      path.join(migrationsDir, `meta/${newPrefix}_snapshot.json`),
      `${JSON.stringify(finalSnapshot, null, 2)}\n`,
    );

    const nextJournal: Journal = {
      ...journal,
      entries: [
        ...journal.entries.slice(0, baseCount),
        {
          idx: baseCount,
          version: String(finalSnapshot.version ?? journal.version),
          when: newWhen,
          tag: newTag,
          breakpoints: true,
        },
      ],
    };
    writeFileSync(
      path.join(migrationsDir, "meta/_journal.json"),
      `${JSON.stringify(nextJournal, null, 2)}\n`,
    );

    lintMigrationSql({ sql: combinedSql, tag: newTag });
    return { tag: newTag, squashedCount: branchEntries.length, mode: "combine" };
  }

  const nonRegenerable = findNonRegenerableMigrations(
    migrationsDir,
    drizzleCwd,
    journal,
    snapshots,
    baseCount,
  );
  if (nonRegenerable.length > 0) {
    throw new Error(
      `Cannot safely regenerate squash because branch migration(s) contain custom SQL or renames:\n` +
        nonRegenerable.map((item) => `  - ${item}`).join("\n") +
        `\nEither keep these as ordered migrations, or re-run with \`--combine\` to concatenate their SQL in order into one file.`,
    );
  }

  // Backup branch files in memory so a failed regeneration restores the worktree cleanly.
  const backup = new Map<string, Buffer>();
  backup.set("meta/_journal.json", readFileSync(path.join(migrationsDir, "meta/_journal.json")));
  for (const entry of branchEntries) {
    const sqlRel = `${entry.tag}.sql`;
    const snapRel = `meta/${padIdx(entry.idx)}_snapshot.json`;
    backup.set(sqlRel, readFileSync(path.join(migrationsDir, sqlRel)));
    backup.set(snapRel, readFileSync(path.join(migrationsDir, snapRel)));
  }

  try {
    for (const entry of branchEntries) {
      rmSync(path.join(migrationsDir, `${entry.tag}.sql`), { force: true });
      rmSync(path.join(migrationsDir, `meta/${padIdx(entry.idx)}_snapshot.json`), { force: true });
    }
    const baseJournal: Journal = {
      ...journal,
      entries: journal.entries.slice(0, baseCount),
    };
    writeFileSync(
      path.join(migrationsDir, "meta/_journal.json"),
      `${JSON.stringify(baseJournal, null, 2)}\n`,
    );

    const generated = generateMigrations({
      databaseDir,
      drizzleCwd,
      name: slug,
      interactive: input.interactive ?? true,
    });
    if (generated.mode === "clean") {
      return {
        tag: "(none — net schema diff is empty)",
        squashedCount: branchEntries.length,
        mode: "regenerate",
      };
    }
    return { tag: generated.tag ?? slug, squashedCount: branchEntries.length, mode: "regenerate" };
  } catch (error) {
    // Only restore if regeneration did not produce a new migration (keep file on lint error so author can acknowledge).
    const currentJournal = readJsonFile<Journal>(path.join(migrationsDir, "meta/_journal.json"));
    if (currentJournal.entries.length === baseCount) {
      for (const [relPath, bytes] of backup) {
        writeFileSync(path.join(migrationsDir, relPath), bytes);
      }
    }
    throw error;
  }
}

export function freezeBaseline(input: { databaseDir: string; drizzleCwd?: string }): {
  alreadyFrozen: boolean;
  freeze: BaselineFreeze;
  removedDirs: string[];
} {
  const databaseDir = input.databaseDir;
  const drizzleCwd = input.drizzleCwd ?? databaseDir;
  const migrationsDir = path.join(databaseDir, "src/migrations");

  const existing = readBaselineFreeze(databaseDir);
  if (existing) {
    verifyFrozenChainIntegrity(databaseDir);
    return { alreadyFrozen: true, freeze: existing, removedDirs: [] };
  }

  // Verify pre-freeze baseline matches current schema, functions, and baseline.sql before freezing.
  checkMigrations({ databaseDir, drizzleCwd, immutableCount: 0 });

  const journal = readJsonFile<Journal>(path.join(migrationsDir, "meta/_journal.json"));
  if (journal.entries.length !== 1 || journal.entries[0].tag !== "0000_baseline") {
    throw new Error(
      `Expected only 0000_baseline before freezing (found ${journal.entries.map((e) => e.tag).join(", ")}).`,
    );
  }

  const freeze: BaselineFreeze = {
    baselineHash: sha256File(path.join(migrationsDir, "0000_baseline.sql")),
    snapshotHash: sha256File(path.join(migrationsDir, "meta/0000_snapshot.json")),
  };
  writeFileSync(path.join(migrationsDir, BASELINE_FREEZE_FILE), formatBaselineFreeze(freeze));

  const removedDirs: string[] = [];
  for (const rel of ["src/functions", "src/schema/sql"]) {
    const full = path.join(databaseDir, rel);
    if (existsSync(full)) {
      rmSync(full, { recursive: true, force: true });
      removedDirs.push(rel);
    }
  }

  return { alreadyFrozen: false, freeze, removedDirs };
}

export function checkMigrations(input: {
  databaseDir: string;
  drizzleCwd?: string;
  immutableCount?: number;
}): void {
  const databaseDir = input.databaseDir;
  const drizzleCwd = input.drizzleCwd ?? databaseDir;
  const migrationsDir = path.join(databaseDir, "src/migrations");
  const freeze = readBaselineFreeze(databaseDir);

  if (!freeze) {
    const expected = buildPreFreezeBaseline({ databaseDir, drizzleCwd });
    const actualFiles = new Set(listMigrationTreeFiles(migrationsDir));
    const diffs: string[] = [];

    for (const [relPath, expectedBytes] of expected) {
      const fullPath = path.join(migrationsDir, relPath);
      if (!actualFiles.has(relPath)) {
        diffs.push(`missing ${relPath}`);
        continue;
      }
      if (!readFileSync(fullPath).equals(expectedBytes)) {
        diffs.push(`out of date ${relPath}`);
      }
    }
    for (const relPath of actualFiles) {
      if (!expected.has(relPath)) {
        diffs.push(`unexpected ${relPath}`);
      }
    }
    if (diffs.length > 0) {
      throw new Error(
        `Generated baseline is out of date (${diffs.join(", ")}). Run \`pnpm db:generate\` and commit the result.`,
      );
    }
    return;
  }

  const { journal, snapshots } = verifyFrozenChainIntegrity(databaseDir);

  // Verify current TypeScript schema matches the latest migration snapshot (in-memory, zero TTY).
  const latestIdx = snapshots.length - 1;
  const latestSnapshot = snapshots[latestIdx];
  const currentSnapshot = loadCurrentDrizzleSnapshot(databaseDir, drizzleCwd);
  if (!snapshotsHaveSameSchema(latestSnapshot, currentSnapshot)) {
    const summary = summarizeSnapshotDiff(latestSnapshot, currentSnapshot)
      .map((line) => `  - ${line}`)
      .join("\n");
    throw new Error(
      `TypeScript schema in packages/database/src/schema/ differs from latest snapshot meta/${padIdx(latestIdx)}_snapshot.json:\n${summary}\n` +
        "Run `pnpm db:generate --name <slug>` (or `--manual --name <slug>` for non-TTY renames) and commit the result.",
    );
  }

  // Validate every migration added on this branch ahead of origin/main.
  const startIdx = Math.max(1, input.immutableCount ?? 1);
  for (let i = startIdx; i < journal.entries.length; i++) {
    const entry = journal.entries[i];
    const sqlPath = path.join(migrationsDir, `${entry.tag}.sql`);
    const sql = readFileSync(sqlPath, "utf8");
    const statements = extractTopLevelSqlStatements(sql);
    if (statements.length === 0) {
      throw new Error(
        `Migration ${entry.tag}.sql has no executable SQL statements. Fill in the SQL or remove the unused migration.`,
      );
    }
    lintMigrationSql({ sql, tag: entry.tag });
  }
}
