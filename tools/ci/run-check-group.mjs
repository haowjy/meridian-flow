#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { CHECKS, REPO_ROOT } from "./checks.mjs";

const groups = ["static", "typecheck", "test"];
const [group, ...testArgs] = process.argv.slice(2);
if (!groups.includes(group) || (group !== "test" && testArgs.length > 0)) {
  throw new Error(
    "Usage: node tools/ci/run-check-group.mjs <static|typecheck|test> [test arguments...]",
  );
}

const selected = CHECKS.filter((check) => check.group === group);
if (selected.length === 0) {
  throw new Error(`No checks registered for group "${group}" in tools/ci/checks.mjs.`);
}

console.log(`Quality ${group}: ${selected.map((check) => check.script).join(", ")}`);
for (const check of selected) {
  const result = spawnSync("pnpm", ["run", check.script, ...testArgs], {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
