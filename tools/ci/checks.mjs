import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * The check list shared by local `pnpm check` (`run-check.mjs`) and the CI partitions
 * (`run-check-group.mjs`). Each entry names a root package.json script, which stays the one
 * definition of its command.
 */
export const CHECKS = [
  { script: "lint:biome", group: "static" },
  { script: "typecheck", group: "typecheck" },
  { script: "test", group: "test", changedArgs: ["--changed", "origin/main"] },
  { script: "check:graph", group: "static" },
  { script: "check:app-entry", group: "static" },
  { script: "check:domains", group: "static" },
  { script: "check:atlas", group: "static" },
  { script: "check:context", group: "static" },
  { script: "check:specs", group: "static" },
  { script: "check:migrations", group: "static" },
  { script: "check:db", group: "db" },
  { script: "check:pr-body", group: "pr", showOutput: true },
];
