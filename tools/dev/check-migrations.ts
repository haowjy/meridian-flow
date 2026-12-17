import path from "node:path";
import { resolveCurrentRepoRoot } from "./lib/dev-env";
import { checkMigrations } from "./lib/migrations-gen";

const databaseDir = path.join(resolveCurrentRepoRoot(), "packages/database");
checkMigrations({ databaseDir });
console.log("check:migrations: released history and generated migrations are up to date");
