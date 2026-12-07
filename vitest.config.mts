import { defineConfig } from "vitest/config";
import { sharedTest } from "./tools/ci/vitest-shared";

const includeDatabase = process.env.RUN_DB_TESTS === "1";

export default defineConfig({
  test: {
    ...sharedTest,
    // `--changed` sees only the module graph: a test reads repository files through imports
    // (`?raw`, `import.meta.glob`), or the files it reads by path are listed here. Not
    // `**/package.json`: dependency changes reach `pnpm-lock.yaml`. Vitest matches these
    // against absolute paths, hence `**/`.
    forceRerunTriggers: [
      "**/pnpm-lock.yaml",
      "**/pnpm-workspace.yaml",
      "**/vitest*.config.{ts,mts}",
      "**/tools/ci/vitest-shared.ts",
      "**/__fixtures__/**",
      "**/fixtures/**",
      "**/apps/server/server/domains/packages/builtin/pack/**",
    ],
    reporters: ["default", ...(includeDatabase ? ["./tools/ci/db-test-reporter.ts"] : [])],
    projects: [
      "packages/*/vitest.config.ts",
      "apps/*/vitest.config.ts",
      "apps/app/vitest.isolated.config.ts",
      "apps/server/vitest.isolated.config.ts",
      "tools/dev/vitest.config.ts",
      "tools/mf/vitest.config.ts",
      ...(includeDatabase ? ["apps/server/vitest.db.config.ts"] : []),
    ],
  },
});
