import { execFileSync } from "node:child_process";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { resolveCurrentRepoRoot } from "./lib/dev-env";
import { checkMigrations, type ReleasedManifest, readReleasedManifest } from "./lib/migrations-gen";

const MANIFEST = "packages/database/src/migrations/released.json";
const repoRoot = resolveCurrentRepoRoot();
const databaseDir = path.join(repoRoot, "packages/database");

function releasedOnMain(): ReleasedManifest["released"] | null {
  try {
    const raw = execFileSync("git", ["show", `origin/main:${MANIFEST}`], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return (JSON.parse(raw) as ReleasedManifest).released;
  } catch {
    return null;
  }
}

// Without this, editing a released migration and its recorded hash together passes the check.
const base = releasedOnMain();
if (base) {
  const current = readReleasedManifest(databaseDir).released;
  if (!isDeepStrictEqual(current.slice(0, base.length), base)) {
    throw new Error(
      `${MANIFEST} changes or removes a release that origin/main already froze. Released entries are append-only; only \`pnpm db:freeze\` adds to them.`,
    );
  }
}
checkMigrations({ databaseDir });
console.log("check:migrations: released history and generated migrations are up to date");
