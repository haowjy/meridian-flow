import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseTargetDatabase, pingDatabaseForUrl } from "./lib/dev-db";
import { applyDevEnvToProcess, resolveCurrentRepoRoot } from "./lib/dev-env";

const CHANGE_BASE = "origin/main";
const DB_TEST_CONFIG = "apps/server/vitest.db.config.ts";
const SELECTION_DATABASE_URL = "postgresql://db-gate-selection@127.0.0.1:1/db_gate_test_selection";

const DB_TEST_INFRASTRUCTURE_FILES = new Set([
  DB_TEST_CONFIG,
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tools/ci/db-test-reporter.ts",
  "tools/ci/db-test-worker-setup.ts",
  "tools/dev/cleanup-test-databases.ts",
  "tools/dev/lib/dev-db-target.ts",
  "tools/dev/lib/dev-db.ts",
  "tools/dev/lib/dev-env.ts",
  "packages/database/src/migration-runner.ts",
  "tools/dev/lib/test-db-lifecycle.ts",
  "tools/dev/migrate-db.ts",
  "tools/dev/run-db-tests.ts",
]);

const DB_PACKAGE_JSON_FILES = new Set([
  "package.json",
  "apps/server/package.json",
  "packages/database/package.json",
]);

function isDocOnlyPath(path: string): boolean {
  if (/(^|\/)(?:__fixtures__|fixtures)\//i.test(path)) return false;
  return /(\.(md|mdc|markdown|txt|rst)$|(^|\/)\.context\/)/i.test(path);
}

function packageJsonAffectsDbTests(repoRoot: string, relPath: string): boolean {
  if (!DB_PACKAGE_JSON_FILES.has(relPath)) return false;
  const base = spawnSync("git", ["show", `${CHANGE_BASE}:${relPath}`], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (base.status !== 0) return true;
  try {
    const prev = JSON.parse(base.stdout) as Record<string, unknown>;
    const next = JSON.parse(readFileSync(join(repoRoot, relPath), "utf8")) as Record<
      string,
      unknown
    >;
    for (const key of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      if (JSON.stringify(prev[key] ?? null) !== JSON.stringify(next[key] ?? null)) return true;
    }
    const prevScripts = (prev.scripts ?? {}) as Record<string, unknown>;
    const nextScripts = (next.scripts ?? {}) as Record<string, unknown>;
    const dbScriptKeys = new Set(
      [...Object.keys(prevScripts), ...Object.keys(nextScripts)].filter((key) =>
        /^(?:db:|test:db|check:db|test:all)/.test(key),
      ),
    );
    for (const key of dbScriptKeys) {
      if (prevScripts[key] !== nextScripts[key]) return true;
    }
    return false;
  } catch {
    return true;
  }
}

function gitPaths(repoRoot: string, args: string[]): string[] {
  const result = spawnSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = result.stderr.trim() || `git exited with status ${result.status}`;
    throw new Error(
      `db-gate: could not determine changes from ${CHANGE_BASE}: ${detail}. ` +
        "Run `DB_GATE_FULL=1 pnpm check:db` to bypass change selection.",
    );
  }
  return result.stdout.split("\0").filter(Boolean);
}

function changedPaths(repoRoot: string): string[] {
  return [
    ...gitPaths(repoRoot, ["diff", "--name-only", "-z", `${CHANGE_BASE}...HEAD`]),
    ...gitPaths(repoRoot, ["diff", "--cached", "--name-only", "-z"]),
    ...gitPaths(repoRoot, ["ls-files", "--modified", "--others", "--exclude-standard", "-z"]),
  ].filter((path, index, paths) => paths.indexOf(path) === index);
}

function fullSuiteReason(repoRoot: string, paths: readonly string[]): string | undefined {
  const infrastructurePath = paths.find(
    (path) =>
      path.startsWith("apps/server/server/test-support/") ||
      path.startsWith("packages/database/") ||
      DB_TEST_INFRASTRUCTURE_FILES.has(path) ||
      packageJsonAffectsDbTests(repoRoot, path),
  );
  return infrastructurePath ? `DB test infrastructure changed (${infrastructurePath})` : undefined;
}

async function pings(url: string): Promise<boolean> {
  try {
    await pingDatabaseForUrl(url);
    return true;
  } catch {
    return false;
  }
}

async function isReachable(databaseUrl: string): Promise<boolean> {
  if (await pings(databaseUrl)) return true;
  try {
    return await pings(parseTargetDatabase(databaseUrl).adminConnString);
  } catch {
    return false;
  }
}

function runTestDb(repoRoot: string, testFiles: readonly string[] = []): Promise<number> {
  return new Promise((resolve, reject) => {
    const child: ChildProcess = spawn(
      process.execPath,
      ["--import", "tsx", "tools/dev/run-db-tests.ts", ...testFiles],
      {
        cwd: repoRoot,
        env: process.env,
        stdio: "inherit",
      },
    );
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal) reject(new Error(`run-db-tests exited on ${signal}`));
      else resolve(code ?? 1);
    });
  });
}

function selectRelatedDbTests(repoRoot: string): string[] {
  const result = spawnSync(
    join(repoRoot, "node_modules/.bin/vitest"),
    ["list", "--config", DB_TEST_CONFIG, "--changed", CHANGE_BASE, "--filesOnly", "--json"],
    {
      cwd: repoRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        DATABASE_URL: SELECTION_DATABASE_URL,
        RUN_DB_TESTS: "1",
      },
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim();
    throw new Error(
      `db-gate: Vitest could not select tests related to changes since ${CHANGE_BASE}: ${detail}`,
    );
  }

  const selected = JSON.parse(result.stdout) as unknown;
  if (
    !Array.isArray(selected) ||
    !selected.every(
      (value): value is { file: string } =>
        typeof value === "object" &&
        value !== null &&
        "file" in value &&
        typeof value.file === "string",
    )
  ) {
    throw new Error("db-gate: Vitest returned an invalid related-test list.");
  }
  return selected.map(({ file }) => relative(repoRoot, file));
}

async function main(): Promise<void> {
  const repoRoot = resolveCurrentRepoRoot();
  applyDevEnvToProcess(repoRoot);

  const forceFull =
    process.env.DB_GATE_FULL === "1"
      ? "DB_GATE_FULL=1"
      : process.env.CHECK_FULL === "1"
        ? "CHECK_FULL=1"
        : undefined;
  const changed = forceFull ? [] : changedPaths(repoRoot);
  if (!forceFull && (changed.length === 0 || changed.every(isDocOnlyPath))) {
    console.log(
      `db-gate: skipped — no non-documentation changes since ${CHANGE_BASE} ` +
        "(including staged, unstaged, and untracked files).",
    );
    return;
  }

  const runFullReason = forceFull ?? fullSuiteReason(repoRoot, changed);
  const testFiles = runFullReason ? [] : selectRelatedDbTests(repoRoot);

  if (!runFullReason && testFiles.length === 0) {
    console.log(
      `db-gate: skipped — no DB test files are related to changes since ${CHANGE_BASE} ` +
        "(including staged, unstaged, and untracked files).",
    );
    return;
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error(
      "db-gate: failed — DATABASE_URL is not set, so the related DB tests cannot run. " +
        "Start Postgres with `pnpm dev:infra` and set DATABASE_URL in .env, then run `pnpm check` again.",
    );
    process.exitCode = 1;
    return;
  }

  if (!(await isReachable(databaseUrl))) {
    console.error(
      "db-gate: failed — Postgres is not reachable at the configured DATABASE_URL, so the " +
        "related DB tests cannot run. Run `pnpm dev:infra` to start it, then run `pnpm check` again.",
    );
    process.exitCode = 1;
    return;
  }

  if (runFullReason) {
    console.log(`db-gate: Postgres reachable — running the full DB suite: ${runFullReason}.`);
  } else {
    console.log(
      `db-gate: Postgres reachable — running ${testFiles.length} related DB test ${testFiles.length === 1 ? "file" : "files"}:`,
    );
    for (const testFile of testFiles) console.log(`  ${testFile}`);
  }
  process.exitCode = await runTestDb(repoRoot, testFiles);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
