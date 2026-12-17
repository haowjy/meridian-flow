import path from "node:path";
import { resolveCurrentRepoRoot } from "./lib/dev-env";
import { checkMigrations } from "./lib/migrations-gen";
import { verifyOriginMainImmutability } from "./lib/migrations-git";

const repoRoot = resolveCurrentRepoRoot();
const databaseDir = path.join(repoRoot, "packages/database");

const immutableCount = verifyOriginMainImmutability({ repoRoot, databaseDir });
checkMigrations({ databaseDir, immutableCount });
console.log("check:migrations: migration history and Drizzle schema are up to date");
