import { fileURLToPath } from "node:url";

import { assertThrowawayDatabaseForRunDbTests } from "@meridian/database/__test-support__/db-fixtures";
import { defineProject } from "vitest/config";

import { databaseWorkers } from "../../tools/ci/vitest-shared";

const DATABASE_URL = process.env.DATABASE_URL;
if (process.env.RUN_DB_TESTS !== "1" || !DATABASE_URL) {
  throw new Error("DB tests require RUN_DB_TESTS=1 and a dedicated throwaway DATABASE_URL.");
}
assertThrowawayDatabaseForRunDbTests(DATABASE_URL);

const root = fileURLToPath(new URL("../..", import.meta.url));
const workerDatabaseUrls = process.env.DB_TEST_DATABASE_URLS
  ? (JSON.parse(process.env.DB_TEST_DATABASE_URLS) as string[])
  : [];

export default defineProject({
  root,
  resolve: {
    alias: {
      "@meridian/contracts/runtime": fileURLToPath(
        new URL("../../packages/contracts/src/runtime/index.ts", import.meta.url),
      ),
      "@meridian/contracts/threads": fileURLToPath(
        new URL("../../packages/contracts/src/threads/index.ts", import.meta.url),
      ),
      "@meridian/contracts/protocol": fileURLToPath(
        new URL("../../packages/contracts/src/protocol/index.ts", import.meta.url),
      ),
    },
  },
  test: {
    name: "db",
    dir: root,
    environment: "node",
    pool: "forks",
    isolate: false,
    include: ["**/*.db.test.ts"],
    exclude: ["**/node_modules/**", "**/.{git,nx}/**"],
    // Narrowed from Vitest's default `**/package.json/**`; check-db-gate.ts checks package.json dependency/DB-script diffs directly.
    // Vitest matches forceRerunTriggers against absolute file paths, so patterns use `**/`.
    forceRerunTriggers: [
      "**/pnpm-lock.yaml",
      "**/pnpm-workspace.yaml",
      "**/apps/server/vitest.db.config.ts",
      "**/tools/ci/vitest-shared.ts",
      "**/__fixtures__/**",
      "**/fixtures/**",
      "**/apps/server/server/domains/packages/builtin/pack/**",
    ],
    setupFiles: [
      fileURLToPath(new URL("../../tools/ci/db-test-worker-setup.ts", import.meta.url)),
      fileURLToPath(new URL("server/test-support/db-test-file-setup.ts", import.meta.url)),
    ],
    fileParallelism: workerDatabaseUrls.length > 0,
    maxWorkers: databaseWorkers,
    // A timed-out hook's async DB work is not cancelled and overlaps the next test's destructive reset, so setup and cleanup get the same 30 s budget
    testTimeout: 30_000,
    hookTimeout: 30_000,
    sequence: { shuffle: true, hooks: "stack" },
    reporters: [
      "default",
      fileURLToPath(new URL("../../tools/ci/db-test-reporter.ts", import.meta.url)),
    ],
  },
});
