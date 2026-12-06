import { defineConfig } from "vitest/config";
import { sharedTest } from "./tools/ci/vitest-shared";

const includeDatabase = process.env.RUN_DB_TESTS === "1";

export default defineConfig({
  test: {
    ...sharedTest,
    // Narrowed from Vitest's default `**/package.json/**` so unrelated script edits
    // don't force full runs; dependency changes hit `pnpm-lock.yaml`, and runtime-read
    // fixtures/configs outside Vite's JS/TS module graph are listed explicitly.
    // Vitest matches forceRerunTriggers against absolute file paths, so patterns use `**/`.
    forceRerunTriggers: [
      "**/pnpm-lock.yaml",
      "**/pnpm-workspace.yaml",
      "**/vitest.config.mts",
      "**/vitest*.config.{ts,mts}",
      "**/tools/ci/vitest-shared.ts",
      "**/__fixtures__/**",
      "**/fixtures/**",
      "**/apps/server/server/domains/packages/builtin/pack/**",
      "**/tools/deploy/ingress/Caddyfile",
      "**/.tool-versions",
      "**/apps/*/Dockerfile",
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
