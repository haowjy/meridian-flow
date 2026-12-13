import { join } from "node:path";
import { stdin as input, stdout as output } from "node:process";
import { createInterface } from "node:readline/promises";
import {
  dropDatabaseForUrl,
  isLocalDevPostgres,
  isReservedDatabase,
  listConnectedDatabasesForUrl,
  listWorktreeDatabasesForUrl,
  parseTargetDatabase,
  pingDatabaseForUrl,
  testTemplateDatabaseName,
} from "./lib/dev-db";
import {
  applyDevEnvToProcess,
  resolveCurrentRepoRoot,
  resolveLiveWorktreeDatabaseNames,
  resolveMainDatabaseNames,
  toLocalTestPostgresUrl,
} from "./lib/dev-env";
import { classifyTestDatabaseCleanup } from "./lib/test-db-lifecycle";

function parseArgs(argv: string[]): { yes: boolean } {
  const yes = argv.includes("--yes") || argv.includes("-y");
  const unknown = argv.filter((arg) => arg !== "--" && arg !== "--yes" && arg !== "-y");
  if (unknown.length > 0) {
    throw new Error(`Unknown option(s): ${unknown.join(", ")}`);
  }
  return { yes };
}

function databaseUrlForName(baseUrl: string, databaseName: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${databaseName}`;
  return url.toString();
}

async function confirmDrop(databaseNames: readonly string[]): Promise<boolean> {
  const rl = createInterface({ input, output });
  try {
    const answer = await rl.question(
      `Drop ${databaseNames.length} orphaned database(s)? Type "yes" to continue: `,
    );
    return answer.trim().toLowerCase() === "yes";
  } finally {
    rl.close();
  }
}

function printList(label: string, values: readonly string[]): void {
  console.log(`${label}:`);
  if (values.length === 0) {
    console.log("  (none)");
    return;
  }
  for (const value of values) console.log(`  ${value}`);
}

async function collectServer(
  label: string,
  databaseUrl: string,
  repoRoot: string,
  mainDbNames: readonly string[],
  yes: boolean,
  keep: readonly string[] = [],
): Promise<void> {
  const found = await listWorktreeDatabasesForUrl(databaseUrl, mainDbNames);
  const connected = await listConnectedDatabasesForUrl(databaseUrl);
  const live = new Set([
    ...keep,
    ...resolveLiveWorktreeDatabaseNames(repoRoot, mainDbNames),
    ...found.filter((dbName) => connected.has(dbName)),
  ]);
  const { activeManaged, manual, orphaned } = classifyTestDatabaseCleanup(found, live, mainDbNames);
  const reserved = orphaned.filter((dbName) => isReservedDatabase(dbName, mainDbNames));
  const droppable = orphaned.filter((dbName) => !isReservedDatabase(dbName, mainDbNames));

  console.log(`\n=== ${label} ===`);
  printList("Found project databases", found);
  printList("Live databases (a worktree's, or connected)", [...live].sort());
  printList("Active managed test databases", activeManaged);
  printList("Manual test databases (not dropped)", manual);
  printList("Orphaned databases", orphaned);
  if (reserved.length > 0) printList("Reserved orphaned databases (not dropped)", reserved);

  if (droppable.length === 0) {
    console.log("No orphaned databases to drop.");
    return;
  }

  if (!yes && !(await confirmDrop(droppable))) {
    console.log("Aborted; no databases dropped.");
    return;
  }

  const { adminConnString } = parseTargetDatabase(databaseUrl);
  const connectedNow = await listConnectedDatabasesForUrl(databaseUrl);
  for (const dbName of droppable) {
    if (connectedNow.has(dbName)) {
      console.log(`Kept ${dbName}: connected since the list was read.`);
      continue;
    }
    const result = await dropDatabaseForUrl(
      databaseUrlForName(adminConnString, dbName),
      mainDbNames,
    );
    console.log(`Dropped ${result.targetDb}.`);
  }
}

async function main(): Promise<void> {
  const { yes } = parseArgs(process.argv.slice(2));
  const repoRoot = resolveCurrentRepoRoot();
  applyDevEnvToProcess(repoRoot);

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("Missing DATABASE_URL. Copy .env.example to .env and run pnpm dev:infra.");
  }

  const mainDbNames = resolveMainDatabaseNames(repoRoot);
  if (mainDbNames.length === 0) {
    throw new Error(
      "No main-checkout dev database names found in .env; refusing to infer GC targets.",
    );
  }

  await collectServer("Dev Postgres", databaseUrl, repoRoot, mainDbNames, yes);

  if (isLocalDevPostgres(databaseUrl)) {
    const testDatabaseUrl = toLocalTestPostgresUrl(databaseUrl);
    const testReachable = await pingDatabaseForUrl(
      parseTargetDatabase(testDatabaseUrl).adminConnString,
    )
      .then(() => true)
      .catch(() => false);
    if (testReachable) {
      // Other checkouts' templates are rebuilt on their next run; keeping them would fill the tmpfs.
      const currentTemplates = mainDbNames.map((name) =>
        testTemplateDatabaseName(name, join(repoRoot, "packages/database/src/migrations")),
      );
      await collectServer(
        "Test Postgres (tmpfs)",
        testDatabaseUrl,
        repoRoot,
        mainDbNames,
        yes,
        currentTemplates,
      );
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
