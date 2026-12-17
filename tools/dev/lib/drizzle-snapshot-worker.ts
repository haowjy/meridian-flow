import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [mode, schemaPath, drizzleCwd, prevId] = process.argv.slice(2);
if (!mode || !schemaPath || !drizzleCwd) {
  console.error(
    "Usage: drizzle-snapshot-worker.ts <snapshot|fresh-sql> <schemaPath> <drizzleCwd> [prevId]",
  );
  process.exit(1);
}

const require = createRequire(path.join(drizzleCwd, "package.json"));
const { generateDrizzleJson, generateMigration } = require("drizzle-kit/api") as {
  generateDrizzleJson: (
    imports: Record<string, unknown>,
    prevId?: string,
    schemaFilters?: string[],
  ) => Record<string, unknown>;
  generateMigration: (
    prev: Record<string, unknown>,
    cur: Record<string, unknown>,
  ) => Promise<string[]>;
};

const schema = (await import(pathToFileURL(schemaPath).href)) as Record<string, unknown>;

if (mode === "snapshot") {
  const snapshot = generateDrizzleJson(schema, prevId || undefined, ["public"]);
  process.stdout.write(JSON.stringify(snapshot));
} else if (mode === "fresh-sql") {
  const empty = generateDrizzleJson({}, undefined, ["public"]);
  const current = generateDrizzleJson(schema, String(empty.id), ["public"]);
  const statements = await generateMigration(empty, current);
  process.stdout.write(JSON.stringify(statements));
} else {
  console.error(`Unknown mode: ${mode}`);
  process.exit(1);
}
