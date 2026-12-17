import path from "node:path";
import { resolveCurrentRepoRoot } from "./lib/dev-env";
import { freezeMigrations } from "./lib/migrations-gen";

const databaseDir = path.join(resolveCurrentRepoRoot(), "packages/database");
const { frozen } = freezeMigrations({ databaseDir });

if (frozen.length === 0) {
  console.log("db:freeze: all migrations in meta/_journal.json are already frozen");
} else {
  console.log(
    `db:freeze: froze ${frozen.join(", ")} in packages/database/src/migrations/meta/released.json`,
  );
}
