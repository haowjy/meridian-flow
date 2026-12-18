import { execFileSync } from "node:child_process";
import path from "node:path";
import { formatMigrationFailure, runMigrations } from "@meridian/database/migration-runner";
import {
  devHistoryMismatchHint,
  ensureDatabaseForUrl,
  formatPgError,
  isLocalDevPostgres,
} from "./dev-db";
import { applyDevEnvToProcess, DEV_DATABASES } from "./dev-env";

const DEV_POSTGRES_CONTAINER = "meridian-dev-postgres19-1";
const TEST_POSTGRES_CONTAINER = "meridian-dev-postgres19-test-1";

function containerIsHealthy(containerName: string): boolean {
  try {
    const out = execFileSync(
      "docker",
      ["inspect", "-f", "{{.State.Status}} {{.State.Health.Status}}", containerName],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return out.trim() === "running healthy";
  } catch {
    return false;
  }
}

function ensureComposeServiceUp(
  repoRoot: string,
  containerName: string,
  serviceName: string,
): void {
  if (containerIsHealthy(containerName)) return;
  const composeFile = path.join(repoRoot, "tools/dev/docker-compose.yml");
  // `--no-recreate`. Without it compose rebuilds a stopped or still-starting container to match this checkout's compose file, and the container serves every checkout; only `pnpm dev:infra:upgrade` may move it
  execFileSync(
    "docker",
    ["compose", "-f", composeFile, "up", "-d", "--wait", "--no-recreate", serviceName],
    {
      cwd: repoRoot,
      stdio: "inherit",
    },
  );
}

export function ensureDevInfraUp(repoRoot: string): void {
  ensureComposeServiceUp(repoRoot, DEV_POSTGRES_CONTAINER, "postgres19");
}

export function ensureTestInfraUp(repoRoot: string): void {
  ensureComposeServiceUp(repoRoot, TEST_POSTGRES_CONTAINER, "postgres19-test");
}

export async function prepareDevDatabases(
  repoRoot: string,
): Promise<{ database: string; created: boolean }[]> {
  // Fills a copy. `pnpm dev` hands its own environment to the stack, and `.env` values baked into it would outlive a restart that is meant to read the file again
  const env = { ...process.env };
  applyDevEnvToProcess(repoRoot, env);
  const prepared: { database: string; created: boolean }[] = [];
  for (const db of DEV_DATABASES) {
    const databaseUrl = env[db.envVar];
    if (!databaseUrl) continue;
    if (isLocalDevPostgres(databaseUrl)) ensureDevInfraUp(repoRoot);
    const { targetDb, created } = await ensureDatabaseForUrl(databaseUrl).catch(
      (error: unknown) => {
        throw new Error(`${db.label}: ${formatPgError(error)}`);
      },
    );
    try {
      await runMigrations({
        databaseUrl,
        migrationsDirectory: path.join(repoRoot, db.migrationsDir),
        historyMismatchHint: devHistoryMismatchHint(databaseUrl),
      });
    } catch (error) {
      throw new Error(formatMigrationFailure(error, { repoRoot }));
    }
    prepared.push({ database: targetDb, created });
  }
  if (prepared.length === 0) {
    throw new Error(
      "DATABASE_URL is not set. Copy .env.example to .env in the main checkout and set it there.",
    );
  }
  return prepared;
}
