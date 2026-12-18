import { spawnSync } from "node:child_process";
import path from "node:path";
import { resolveCurrentRepoRoot } from "./lib/dev-env";
import { checkMigrations } from "./lib/migrations-gen";
import { verifyOriginMainImmutability } from "./lib/migrations-git";

const repoRoot = resolveCurrentRepoRoot();
const databaseDir = path.join(repoRoot, "packages/database");

const immutableCount = verifyOriginMainImmutability({ repoRoot, databaseDir });
checkMigrations({ databaseDir, immutableCount });

const drizzleCheck = spawnSync(
  "pnpm",
  ["exec", "drizzle-kit", "check", "--dialect=postgresql", "--out=src/migrations"],
  {
    cwd: databaseDir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  },
);
if (drizzleCheck.error) throw drizzleCheck.error;
if (drizzleCheck.status !== 0) {
  const detail = [drizzleCheck.stdout, drizzleCheck.stderr].filter(Boolean).join("\n").trim();
  throw new Error(`drizzle-kit check failed (exit ${drizzleCheck.status}):\n${detail}`);
}

console.log("check:migrations: migration history and Drizzle schema are up to date");
