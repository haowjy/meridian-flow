import path from "node:path";
import { resolveCurrentRepoRoot } from "./lib/dev-env";
import { generateMigrations } from "./lib/migrations-gen";

const databaseDir = path.join(resolveCurrentRepoRoot(), "packages/database");
const result = generateMigrations({ databaseDir });

if (result.mode === "baseline") {
  console.log(
    "db:generate: regenerated 0000_baseline; reset this checkout's database with pnpm db:reset",
  );
} else if (result.mode === "release") {
  console.log(
    `db:generate: regenerated unreleased tail ${result.tag}; apply with pnpm db:migrate (or pnpm db:reset if this checkout already ran an earlier version of ${result.tag})`,
  );
} else {
  console.log("db:generate: no schema, function, or custom SQL changes since the last freeze");
}
