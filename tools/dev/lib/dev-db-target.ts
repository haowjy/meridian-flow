import { parseTargetDatabase } from "./dev-db";
import { applyDevEnvToProcess } from "./dev-env";

export interface DatabaseAdminTarget {
  readonly databaseUrl: string;
  readonly databaseName: string;
}

export function resolveDatabaseAdminTarget(input: {
  readonly repoRoot: string;
  readonly args: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
}): DatabaseAdminTarget {
  const args = input.args[0] === "--" ? input.args.slice(1) : input.args;
  if (args.length > 0) {
    throw new Error(`Unknown database admin argument(s): ${args.join(", ")}`);
  }

  const env = input.env ?? process.env;
  applyDevEnvToProcess(input.repoRoot, env);

  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");

  const { targetDb: databaseName } = parseTargetDatabase(databaseUrl);
  return { databaseUrl, databaseName };
}
