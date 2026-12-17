import path from "node:path";
import { formatMigrationFailure, runMigrations } from "./migration-runner";

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  console.error("db:migrate: DATABASE_URL is not set; the server's pre-deploy command needs it.");
  process.exit(1);
}

try {
  const appEnv = process.env.APP_ENV?.trim().toLowerCase();
  const result = await runMigrations({
    databaseUrl,
    migrationsDirectory: path.join(import.meta.dirname, "migrations"),
    requireFrozenBaseline: appEnv === "production",
  });
  process.stdout.write(
    result.applied.length === 0
      ? "db:migrate: database is up to date\n"
      : `db:migrate: applied ${result.applied.length} migration(s): ${result.applied.join(", ")}\n`,
  );
} catch (error) {
  console.error(formatMigrationFailure(error, { repoRoot: import.meta.dirname }));
  process.exit(1);
}
