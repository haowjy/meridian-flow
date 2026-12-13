import { fork, spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import {
  cloneDatabaseForUrl,
  ensureMigratedTemplateDatabase,
  isCiRunnerPostgres,
  isLocalDevPostgres,
  isLocalTestPostgres,
} from "./lib/dev-db";
import {
  applyDevEnvToProcess,
  resolveCurrentRepoRoot,
  resolveMainDatabaseNames,
  toLocalTestPostgresUrl,
} from "./lib/dev-env";
import { ensureTestInfraUp } from "./lib/dev-infra";
import { managedTestDatabaseUrl, managedTestDatabaseWorkerUrl } from "./lib/test-db-lifecycle";

function run(
  command: string,
  args: string[],
  repoRoot: string,
  databaseUrl: string,
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: repoRoot,
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        RUN_DB_TESTS: "1",
        TEST_DB_ALLOW_DESTRUCTIVE: "1",
        ...extraEnv,
      },
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (signal) reject(new Error(`${command} ${args.join(" ")} exited on ${signal}`));
      else resolve(code ?? 1);
    });
  });
}

async function main(): Promise<void> {
  const repoRoot = resolveCurrentRepoRoot();
  applyDevEnvToProcess(repoRoot);
  const sourceDatabaseUrl = process.env.DATABASE_URL;
  if (!sourceDatabaseUrl) throw new Error("DB tests require DATABASE_URL.");

  const mainDatabaseNames = resolveMainDatabaseNames(repoRoot);
  const local = isLocalDevPostgres(sourceDatabaseUrl) || isLocalTestPostgres(sourceDatabaseUrl);
  const mainDatabaseName = mainDatabaseNames[0];
  if (local && !mainDatabaseName) {
    throw new Error("Local DB tests require a registered main database in .env.");
  }
  let databaseUrl = sourceDatabaseUrl;
  if (local && mainDatabaseName) {
    ensureTestInfraUp(repoRoot);
    databaseUrl = managedTestDatabaseUrl(
      toLocalTestPostgresUrl(sourceDatabaseUrl),
      mainDatabaseName,
    );
  }
  const testArgs = process.argv
    .slice(2)
    .map((arg) => arg.replace(/^--reporters(?==|$)/u, "--reporter"));
  if (testArgs[0] === "--") testArgs.shift();
  const allSuites = testArgs[0] === "--all";
  if (allSuites) {
    testArgs.shift();
    if (testArgs[0] === "--") testArgs.shift();
  }
  const ci = !local && isCiRunnerPostgres(databaseUrl);
  const configuredWorkers = Number(process.env.DB_TEST_WORKERS ?? (local ? "4" : ci ? "3" : "1"));
  if (!Number.isInteger(configuredWorkers) || configuredWorkers < 1 || configuredWorkers > 8) {
    throw new Error(
      "DB_TEST_WORKERS must be an integer from 1 to 8 (shared Postgres connection budget).",
    );
  }
  const explicitTestFiles = testArgs.filter((arg) => /\.test\.[cm]?[jt]sx?$/.test(arg));
  const workerCount =
    !allSuites && explicitTestFiles.length > 0
      ? Math.min(configuredWorkers, explicitTestFiles.length)
      : configuredWorkers;
  const workerDatabaseUrls =
    local || ci
      ? Array.from({ length: workerCount }, (_, index) =>
          managedTestDatabaseWorkerUrl(databaseUrl, index + 1),
        )
      : [];

  try {
    if (local && mainDatabaseName) {
      const { templateName, templateUrl, created } = await ensureMigratedTemplateDatabase({
        sourceDatabaseUrl: databaseUrl,
        baseDatabaseName: mainDatabaseName,
        migrationsDir: join(repoRoot, "packages/database/src/migrations"),
      });
      console.log(`DB tests: ${created ? "created" : "reused"} template database ${templateName}.`);
      await Promise.all(
        workerDatabaseUrls.map(async (workerDatabaseUrl) => {
          const { targetDb: workerDb } = await cloneDatabaseForUrl(templateUrl, workerDatabaseUrl);
          console.log(`DB tests: cloned worker database ${workerDb}.`);
        }),
      );
    } else if (ci) {
      await Promise.all(
        workerDatabaseUrls.map((workerDatabaseUrl) =>
          cloneDatabaseForUrl(databaseUrl, workerDatabaseUrl),
        ),
      );
      console.log(`DB tests: cloned ${workerDatabaseUrls.length} CI worker databases.`);
    }

    const testExit = await run(
      join(repoRoot, "node_modules/.bin/vitest"),
      [
        "run",
        "--config",
        allSuites ? "vitest.config.mts" : "apps/server/vitest.db.config.ts",
        ...testArgs,
        ...(testArgs.some((arg) => arg === "--reporter" || arg.startsWith("--reporter="))
          ? []
          : ["--reporter=default"]),
        `--reporter=${join(repoRoot, "tools/ci/db-test-reporter.ts")}`,
      ],
      repoRoot,
      databaseUrl,
      workerDatabaseUrls.length > 0
        ? {
            DB_TEST_DATABASE_URLS: JSON.stringify(
              workerDatabaseUrls.map((workerUrl) => {
                const url = new URL(workerUrl);
                // Postgres.js forwards unknown URL parameters as session settings, so only these throwaway connections may set `synchronous_commit=off`
                url.searchParams.set("synchronous_commit", "off");
                return url.toString();
              }),
            ),
          }
        : {},
    );
    process.exitCode = testExit;
  } finally {
    if (local) {
      const logDirectory = join(repoRoot, ".meridian", "db-test-cleanup");
      mkdirSync(logDirectory, { recursive: true });
      const logPath = join(logDirectory, `${process.pid}.log`);
      const log = openSync(logPath, "a", 0o600);
      const cleanup = fork(join(repoRoot, "tools/dev/cleanup-test-databases.ts"), [], {
        cwd: repoRoot,
        detached: true,
        stdio: ["ignore", log, log, "ipc"],
      });
      closeSync(log);
      await new Promise<void>((resolve, reject) => {
        cleanup.once("error", reject);
        cleanup.once("exit", (code) =>
          reject(new Error(`DB cleanup exited before handoff (${code}); see ${logPath}`)),
        );
        cleanup.on("message", (message) => {
          if (message === "ready") resolve();
        });
        cleanup.send({ databaseUrl, workerCount: workerDatabaseUrls.length, dropRoot: false });
      });
      cleanup.unref();
      console.log(`DB tests: cleanup continues in PID ${cleanup.pid}; log: ${logPath}.`);
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
