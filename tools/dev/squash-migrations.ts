import path from "node:path";
import { resolveCurrentRepoRoot } from "./lib/dev-env";
import { squashBranchMigrations } from "./lib/migrations-gen";
import { verifyOriginMainImmutability } from "./lib/migrations-git";

function parseArgs(argv: string[]): {
  name?: string;
  combine: boolean;
  help: boolean;
} {
  let name: string | undefined;
  let combine = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--combine") {
      combine = true;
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
  return { name, combine, help };
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(
    [
      "Usage:",
      "  pnpm db:squash --name <slug>             Regenerate all migrations added on this branch into one clean DDL migration",
      "  pnpm db:squash --name <slug> --combine   Concatenate all branch migrations (including custom SQL / renames) in order into one file",
    ].join("\n"),
  );
  process.exit(0);
}

if (!args.name) {
  throw new Error(
    "db:squash requires --name <slug> (e.g. pnpm db:squash --name add_feature_tables)",
  );
}

const repoRoot = resolveCurrentRepoRoot();
const databaseDir = path.join(repoRoot, "packages/database");
const immutableCount = verifyOriginMainImmutability({ repoRoot, databaseDir });
const result = squashBranchMigrations({
  databaseDir,
  immutableCount,
  name: args.name,
  combine: args.combine,
});

console.log(
  `db:squash: squashed ${result.squashedCount} branch migration(s) into ${result.tag} (${result.mode}).\n` +
    "If your local dev database already ran the unsquashed migrations, run `pnpm db:reset`.",
);
