import path from "node:path";
import { formatMigrationFailure, runMigrations } from "./migration-runner";

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  console.error("db:migrate: DATABASE_URL is not set; the server's pre-deploy command needs it.");
  process.exit(1);
}

const migrationsDirectory = path.join(import.meta.dirname, "migrations");
try {
  await runMigrations({ databaseUrl, migrationsDirectory });
  process.stdout.write("db:migrate: database is on the image's baseline\n");
} catch (error) {
  console.error(formatMigrationFailure(error, { repoRoot: import.meta.dirname }));
  process.exit(1);
}
