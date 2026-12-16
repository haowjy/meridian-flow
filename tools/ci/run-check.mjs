#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CHECKS, REPO_ROOT } from "./checks.mjs";

const fullRun = process.env.CHECK_FULL === "1";
const ANSI_RE = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*[A-Za-z]`, "g");

function failureLogPath() {
  if (process.env.CHECK_FAILURE_LOG === "0") return null;
  if (process.env.CHECK_FAILURE_LOG) return process.env.CHECK_FAILURE_LOG;
  const stateHome = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(stateHome, "meridian-flow", "check-failures.jsonl");
}

function gitValue(args) {
  try {
    return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

function parseFailureDetails(rawOutput) {
  const lines = rawOutput
    .replace(ANSI_RE, "")
    .split(/\r?\n/)
    .map((line) => line.trim());
  const failedTests = [];
  const seen = new Set();
  for (const line of lines) {
    const match = line.match(/^FAIL\s+(?:\|[^|]+\|\s+)?(.+\.(?:test|spec)\.[cm]?[jt]sx?.*)$/);
    if (match && !seen.has(match[1])) {
      seen.add(match[1]);
      failedTests.push(match[1]);
    }
  }
  const firstError =
    lines.find(
      (line) =>
        /^(?:AssertionError|Error|TypeError|ReferenceError|RangeError|SyntaxError|Caused by:|error TS\d+)\b/.test(
          line,
        ) || /^[✗×✖]\s+/.test(line),
    ) ?? null;
  return {
    failedTests,
    firstError: firstError ? firstError.slice(0, 240) : null,
  };
}

function appendFailureLog(failedResults) {
  const logPath = failureLogPath();
  if (!logPath) return;
  try {
    const at = new Date().toISOString();
    const commit = gitValue(["rev-parse", "--short", "HEAD"]);
    const branch = gitValue(["rev-parse", "--abbrev-ref", "HEAD"]);
    mkdirSync(dirname(logPath), { recursive: true });
    const entries = failedResults.map((result) => {
      const { failedTests, firstError } = parseFailureDetails(result.output);
      return JSON.stringify({
        at,
        commit,
        branch,
        check: result.name,
        full: fullRun,
        durationMs: Math.round(result.durationMs),
        code: result.signal ?? result.code,
        failedTests,
        firstError,
      });
    });
    appendFileSync(logPath, `${entries.join("\n")}\n`, "utf8");
  } catch {
    // Best-effort log; never mask the real check failure.
  }
}

function runCheck(check) {
  const args = fullRun ? [] : (check.changedArgs ?? []);
  const pnpmArgs = check.showOutput
    ? ["run", "--silent", check.script, ...args]
    : ["run", check.script, ...args];
  const startedAt = performance.now();
  return new Promise((resolve) => {
    const chunks = [];
    const child = spawn("pnpm", pnpmArgs, {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    child.once("error", (error) => {
      resolve({
        name: check.script,
        code: 1,
        durationMs: performance.now() - startedAt,
        output: error.message,
      });
    });
    child.once("close", (code, signal) => {
      const output = Buffer.concat(chunks).toString("utf8");
      resolve({
        name: check.script,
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
    if (result.code === 0 && check.showOutput && result.output.trim()) {
      for (const line of result.output.trimEnd().split(/\r?\n/)) {
        console.log(`  ${line}`);
      }
    }
    return result;
  }),
);
const totalSeconds = ((performance.now() - startedAt) / 1000).toFixed(2);

const failed = results.filter((result) => result.code !== 0);
if (failed.length > 0) {
  appendFailureLog(failed);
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
