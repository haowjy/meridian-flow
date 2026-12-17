import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [mode, drizzleCwd, input, prevId] = process.argv.slice(2);
if (!mode || !drizzleCwd || !input) {
  console.error(
    "Usage: drizzle-snapshot-worker.ts <snapshot|fresh-sql|diff-sql> <drizzleCwd> <schemaPath|pairsJsonPath> [prevId]",
  );
  process.exit(1);
}

type Snapshot = Record<string, unknown>;
const require = createRequire(path.join(drizzleCwd, "package.json"));
const { generateDrizzleJson, generateMigration } = require("drizzle-kit/api") as {
  generateDrizzleJson: (
    imports: Record<string, unknown>,
    prevId?: string,
    schemaFilters?: string[],
  ) => Snapshot;
  generateMigration: (prev: Snapshot, cur: Snapshot) => Promise<string[]>;
};

async function loadSchema(): Promise<Record<string, unknown>> {
  return (await import(pathToFileURL(input).href)) as Record<string, unknown>;
}

if (mode === "snapshot") {
  const snapshot = generateDrizzleJson(await loadSchema(), prevId || undefined, ["public"]);
  process.stdout.write(JSON.stringify(snapshot));
} else if (mode === "fresh-sql") {
  const empty = generateDrizzleJson({}, undefined, ["public"]);
  const current = generateDrizzleJson(await loadSchema(), String(empty.id), ["public"]);
  process.stdout.write(JSON.stringify(await generateMigration(empty, current)));
} else if (mode === "diff-sql") {
  // null marks a diff drizzle-kit can only resolve by prompting (a rename vs drop+add).
  const pairs = JSON.parse(readFileSync(input, "utf8")) as [Snapshot, Snapshot][];
  const results: (string[] | null)[] = [];
  for (const [prev, cur] of pairs) {
    try {
      results.push(await generateMigration(prev, cur));
    } catch (error) {
      if (!/Interactive prompts require a TTY/i.test(String(error))) throw error;
      results.push(null);
    }
  }
  process.stdout.write(JSON.stringify(results));
} else {
  console.error(`Unknown mode: ${mode}`);
  process.exit(1);
}
