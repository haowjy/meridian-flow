import path from "node:path";
import postgres from "postgres";
import { formatMigrationFailure, MigrationHistoryError, runMigrations } from "./migration-runner";

async function recreateDatabase(databaseUrl: string, databaseName: string): Promise<void> {
  const maintenanceUrl = new URL(databaseUrl);
  // A database query parameter overrides the path in Postgres.js's startup packet.
  if (!databaseName || maintenanceUrl.searchParams.has("database")) {
    throw new Error(
      "Staging reset requires DATABASE_URL to name the database in the URL path only.",
    );
  }
  maintenanceUrl.pathname = "/postgres";
  const admin = postgres(maintenanceUrl.toString(), { max: 1 });
  try {
    const database = admin(databaseName);
    await admin`DROP DATABASE ${database} WITH (FORCE)`;
    await admin`CREATE DATABASE ${database}`;
  } finally {
    await admin.end();
  }
}

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  console.error("db:migrate: DATABASE_URL is not set; the server's pre-deploy command needs it.");
  process.exit(1);
}

const migration = {
  databaseUrl,
  migrationsDirectory: path.join(import.meta.dirname, "migrations"),
};
const resetOnBaselineChange =
  process.env.APP_ENV === "staging" && process.env.DB_RESET_ON_BASELINE_CHANGE === "1";
try {
  try {
    await runMigrations(migration);
    process.stdout.write("db:migrate: database is on the image's baseline\n");
  } catch (error) {
    if (
      !resetOnBaselineChange ||
      !(error instanceof MigrationHistoryError) ||
      error.installedBaselineCount !== 1
    )
      throw error;
    await recreateDatabase(databaseUrl, error.databaseName);
    await runMigrations(migration);
    process.stdout.write(
      `db:migrate: recreated staging database "${error.databaseName}" and installed the image's baseline\n`,
    );
  }
} catch (error) {
  console.error(formatMigrationFailure(error, { repoRoot: import.meta.dirname }));
  process.exit(1);
}
