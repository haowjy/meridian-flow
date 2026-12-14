import { resolveCurrentRepoRoot } from "./lib/dev-env";
import { runDbTests } from "./lib/run-db-tests";

runDbTests({
  repoRoot: resolveCurrentRepoRoot(),
  rawArgs: process.argv.slice(2),
})
  .then((exitCode) => {
    process.exitCode = exitCode;
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
