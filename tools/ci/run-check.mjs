#!/usr/bin/env node
import { spawn } from "node:child_process";
import { CHECKS, REPO_ROOT } from "./checks.mjs";

const fullRun = process.env.CHECK_FULL === "1";

function runCheck(check) {
  const args = !fullRun && check.changedArgs ? [...check.args, ...check.changedArgs] : check.args;
  const startedAt = performance.now();
  return new Promise((resolve) => {
    const chunks = [];
    const child = spawn(check.command, args, {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    child.once("error", (error) => {
      resolve({
        name: check.name,
        code: 1,
        durationMs: performance.now() - startedAt,
        output: error.message,
      });
    });
    child.once("close", (code, signal) => {
      const output = Buffer.concat(chunks).toString("utf8");
      resolve({
        name: check.name,
        code: signal ? 1 : (code ?? 1),
        signal,
        durationMs: performance.now() - startedAt,
        output,
      });
    });
  });
}

const startedAt = performance.now();
const results = await Promise.all(
  CHECKS.map(async (check) => {
    const result = await runCheck(check);
    const seconds = (result.durationMs / 1000).toFixed(2);
    const mark = result.code === 0 ? "✓" : "✗";
    console.log(`${mark} ${result.name} (${seconds}s)`);
    return result;
  }),
);
const totalSeconds = ((performance.now() - startedAt) / 1000).toFixed(2);

const failed = results.filter((result) => result.code !== 0);
if (failed.length > 0) {
  for (const result of failed) {
    const reason = result.signal ? `signal ${result.signal}` : `exit ${result.code}`;
    console.error(`\n=== FAILED: ${result.name} (${reason}) ===`);
    if (result.output.trim()) process.stderr.write(result.output);
    if (!result.output.endsWith("\n")) process.stderr.write("\n");
  }
  console.error(
    `\n${failed.length} of ${results.length} checks failed in ${totalSeconds}s (${failed.map((r) => r.name).join(", ")}).`,
  );
  process.exit(1);
}

console.log(
  `All ${results.length} checks passed in ${totalSeconds}s${fullRun ? " (CHECK_FULL=1)" : ""}.`,
);
