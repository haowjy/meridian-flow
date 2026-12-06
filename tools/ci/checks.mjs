import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const bin = (name) => fileURLToPath(new URL(`../../node_modules/.bin/${name}`, import.meta.url));

/**
 * Single check list shared by local `pnpm check` (`run-check.mjs`) and CI
 * partitions (`run-check-group.mjs`). Invokes local binaries and `node`
 * directly to avoid per-step `pnpm` startup overhead.
 */
export const CHECKS = [
  {
    name: "lint:biome",
    group: "static",
    command: bin("biome"),
    args: ["check", "."],
  },
  {
    name: "typecheck",
    group: "typecheck",
    command: process.execPath,
    args: ["tools/ci/run-nx-target.mjs", "typecheck"],
  },
  {
    name: "test",
    group: "test",
    command: bin("vitest"),
    args: ["run", "--passWithNoTests"],
    changedArgs: ["--changed", "origin/main"],
  },
  {
    name: "check:graph",
    group: "static",
    command: process.execPath,
    args: ["tools/ci/check-graph.mjs"],
  },
  {
    name: "check:domains",
    group: "static",
    command: process.execPath,
    args: ["tools/ci/check-domain-imports.mjs"],
  },
  {
    name: "check:atlas",
    group: "static",
    command: process.execPath,
    args: ["tools/atlas/check.mjs", ".context/system-architecture/atlas.config.mjs"],
  },
  {
    name: "check:context",
    group: "static",
    command: process.execPath,
    args: ["tools/ci/check-context.mjs"],
  },
  {
    name: "check:db",
    group: "db",
    command: process.execPath,
    args: ["--import", "tsx", "tools/dev/check-db-gate.ts"],
  },
];
