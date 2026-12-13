import { spawnSync } from "node:child_process";
import { join, relative } from "node:path";
import { resolveCurrentRepoRoot } from "./lib/dev-env";
import { runDbTests } from "./lib/run-db-tests";

const CHANGE_BASE = "origin/main";
const DB_TEST_CONFIG = "apps/server/vitest.db.config.ts";
const SELECTION_DATABASE_URL = "postgresql://db-gate-selection@127.0.0.1:1/db_gate_test_selection";

const DB_TEST_INFRASTRUCTURE_FILES = new Set([
  DB_TEST_CONFIG,
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tools/ci/db-test-reporter.ts",
  "tools/ci/db-test-worker-setup.ts",
  "tools/dev/lib/dev-db-target.ts",
  "tools/dev/lib/dev-db.ts",
  "tools/dev/lib/dev-env.ts",
  "tools/dev/lib/run-db-tests.ts",
  "packages/database/src/migration-runner.ts",
  "tools/dev/lib/test-db-lifecycle.ts",
  "tools/dev/migrate-db.ts",
  "tools/dev/run-db-tests.ts",
]);

function isDocOnlyPath(path: string): boolean {
  if (/(^|\/)(?:__fixtures__|fixtures)\//i.test(path)) return false;
  return /(\.(md|mdc|markdown|txt|rst)$|(^|\/)\.context\/)/i.test(path);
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

function fullSuiteReason(paths: readonly string[]): string | undefined {
  const infrastructurePath = paths.find(
    (path) =>
      path.startsWith("apps/server/server/test-support/") ||
      path.startsWith("packages/database/") ||
      DB_TEST_INFRASTRUCTURE_FILES.has(path),
  );
  return infrastructurePath ? `DB test infrastructure changed (${infrastructurePath})` : undefined;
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

  const runFullReason = forceFull ?? fullSuiteReason(changed);
  const testFiles = runFullReason ? [] : selectRelatedDbTests(repoRoot);

  if (!runFullReason && testFiles.length === 0) {
    console.log(
      `db-gate: skipped — no DB test files are related to changes since ${CHANGE_BASE} ` +
        "(including staged, unstaged, and untracked files).",
    );
    return;
  }

  if (runFullReason) {
    console.log(`db-gate: running the full DB suite: ${runFullReason}.`);
  } else {
    console.log(
      `db-gate: running ${testFiles.length} related DB test ${testFiles.length === 1 ? "file" : "files"}:`,
    );
    for (const testFile of testFiles) console.log(`  ${testFile}`);
  }
  process.exitCode = await runDbTests({ repoRoot, rawArgs: testFiles });
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
