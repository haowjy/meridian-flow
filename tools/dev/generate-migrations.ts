import path from "node:path";
import { resolveCurrentRepoRoot } from "./lib/dev-env";
import {
  generateCustomMigration,
  generateManualMigration,
  generateMigrations,
} from "./lib/migrations-gen";

function parseArgs(argv: string[]): {
  name?: string;
  custom: boolean;
  manual: boolean;
  help: boolean;
} {
  let name: string | undefined;
  let custom = false;
  let manual = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--custom") {
      custom = true;
    } else if (arg === "--manual") {
      manual = true;
    } else if (arg === "--name") {
      const value = argv[++i];
      if (!value) throw new Error("Missing value for --name");
      name = value;
    } else if (arg.startsWith("--name=")) {
      name = arg.slice("--name=".length);
    } else if (!arg.startsWith("-") && !name) {
      name = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (custom && manual) {
    throw new Error("Pass either --custom or --manual, not both.");
  }
  return { name, custom, manual, help };
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(
    [
      "Usage:",
      "  pnpm db:generate [--name <slug>]             Generate migration from src/schema/ (or rebuild baseline pre-freeze)",
      "  pnpm db:generate --custom --name <slug>      Create empty SQL migration for backfills, triggers, functions",
      "  pnpm db:generate --manual --name <slug>      Sync snapshot to src/schema/ and create SQL stub (non-TTY renames)",
    ].join("\n"),
  );
  process.exit(0);
}

const databaseDir = path.join(resolveCurrentRepoRoot(), "packages/database");

if (args.custom) {
  if (!args.name) {
    throw new Error(
      "--custom requires --name <slug> (e.g. pnpm db:generate --custom --name backfill_users)",
    );
  }
  const result = generateCustomMigration({ databaseDir, name: args.name });
  console.log(`db:generate: created custom migration ${result.tag} at ${result.filePath}`);
} else if (args.manual) {
  if (!args.name) {
    throw new Error(
      "--manual requires --name <slug> (e.g. pnpm db:generate --manual --name rename_user_handle)",
    );
  }
  const result = generateManualMigration({ databaseDir, name: args.name });
  console.log(
    `db:generate: created manual schema migration ${result.tag} at ${result.filePath}\n` +
      "Write the exact SQL in that file, then run `pnpm db:migrate` and `pnpm test:db`.",
  );
} else {
  const result = generateMigrations({ databaseDir, name: args.name });
  if (result.mode === "baseline") {
    console.log(
      "db:generate: regenerated 0000_baseline; reset this checkout's database with pnpm db:reset",
    );
  } else if (result.mode === "migration") {
    console.log(`db:generate: created migration ${result.tag}; apply with pnpm db:migrate`);
  } else {
    console.log("db:generate: no schema changes since the latest migration snapshot");
  }
}
