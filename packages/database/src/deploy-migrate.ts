import path from "node:path";
import { formatMigrationFailure, runMigrations } from "./migration-runner";

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  console.error("db:migrate: DATABASE_URL is not set; the server's pre-deploy command needs it.");
  process.exit(1);
}

try {
  const result = await runMigrations({
    databaseUrl,
    migrationsDirectory: path.join(import.meta.dirname, "migrations"),
    replaceDifferentBaseline:
      process.env.APP_ENV === "staging" && process.env.DB_RESET_ON_BASELINE_CHANGE === "1",
  });
  process.stdout.write(
    result === "replaced"
      ? "db:migrate: reset staging schemas and installed the image's baseline\n"
      : "db:migrate: database is on the image's baseline\n",
  );
} catch (error) {
  console.error(formatMigrationFailure(error, { repoRoot: import.meta.dirname }));
  process.exit(1);
}
