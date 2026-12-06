#!/usr/bin/env -S node --import tsx
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loopbackOrigin } from "../dev/lib/dev-ports";
import { requireRunningStack, runningStack } from "../dev/lib/dev-stack";

const PROBE_TIMEOUT_MS = Number(process.env.PROBE_TIMEOUT_MS ?? 300_000);

const probesDir = join(dirname(fileURLToPath(import.meta.url)), "probes");
const checkout = join(probesDir, "../../..");
const needsStack = (name: string) => existsSync(join(probesDir, name, "stack"));
const envFile = (name: string) => join(probesDir, name, "requires-env");
const onDemand = (name: string) =>
  needsStack(name) || existsSync(envFile(name)) || existsSync(join(probesDir, name, "on-demand"));

const args = process.argv.slice(2);
if (args[0] === "--") args.shift();
const separator = args.indexOf("--");
const probeArgs = separator < 0 ? [] : args.splice(separator).slice(1);
const all = args.includes("--all");
const requested = args.filter((arg) => arg !== "--all");
if (probeArgs.length && requested.length !== 1)
  throw new Error("Pass arguments after -- to exactly one named probe");
const available = readdirSync(probesDir, { withFileTypes: true })
  .filter(
    (entry) => entry.isDirectory() && readdirSync(join(probesDir, entry.name)).includes("run.mts"),
  )
  .map((entry) => entry.name)
  .sort();
const unknown = requested.filter((name) => !available.includes(name));
if (unknown.length)
  throw new Error(`Unknown probe ${unknown.join(", ")}; one of ${available.join(", ")}`);
const probes = available.filter((name) =>
  requested.length ? requested.includes(name) : all || !onDemand(name),
);

let checkedMock = false;

function probeEnv(name: string): NodeJS.ProcessEnv {
  if (!needsStack(name)) return process.env;
  const stack = requireRunningStack(checkout);
  const env = { ...process.env, MF_SERVER_URL: loopbackOrigin(stack.ports.server) };
  if (!checkedMock) {
    const check = spawnSync("./mf", ["mock", "list", "--json"], {
      cwd: checkout,
      env,
      encoding: "utf8",
    });
    if (check.status !== 0) {
      throw new Error(`Start an owned mock stack with LIVE_TEST_MODEL= MODEL_PROVIDER=mock pnpm dev.
${check.stderr ?? check.error ?? ""}`);
    }
    checkedMock = true;
  }
  return env;
}

function runProbe(name: string): Promise<number | "timeout"> {
  return new Promise((resolve) => {
    const child = spawn(
      "node",
      ["--import", "tsx", join(probesDir, name, "run.mts"), ...probeArgs],
      {
        cwd: checkout,
        env: probeEnv(name),
        stdio: "inherit",
      },
    );
    const forward = (signal: NodeJS.Signals) => {
      child.kill(signal);
      child.once("exit", () => process.exit(1));
    };
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, forward);
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve("timeout");
    }, PROBE_TIMEOUT_MS);
    child.once("error", () => {
      clearTimeout(timer);
      resolve(1);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
        process.removeListener(signal, forward);
      resolve(code ?? 1);
    });
  });
}

async function main(): Promise<void> {
  const failed: string[] = [];
  for (const name of probes) {
    if (!requested.length && needsStack(name) && !runningStack(checkout)) {
      console.log(`=== SKIP ${name} (start an owned mock stack with pnpm dev)`);
      continue;
    }
    if (existsSync(envFile(name))) {
      const vars = readFileSync(envFile(name), "utf8").trim().split(/\s+/);
      const missing = vars.filter((key) => !process.env[key]);
      if (missing.length) {
        if (requested.length) failed.push(name);
        console.log(
          `=== ${requested.length ? "FAIL" : "SKIP"} ${name} (set ${missing.join(", ")})`,
        );
        continue;
      }
    }
    const started = Date.now();
    console.log(`\n=== probe ${name}`);
    const status = await runProbe(name).catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      return 1;
    });
    const seconds = ((Date.now() - started) / 1000).toFixed(2);
    const verdict =
      status === 0
        ? "PASS"
        : status === "timeout"
          ? `FAIL: no exit in ${PROBE_TIMEOUT_MS / 1000}s, killed`
          : "FAIL";
    console.log(`=== ${verdict} ${name} (${seconds}s)`);
    if (status !== 0) failed.push(name);
  }
  console.log(failed.length ? `\nFailed probes: ${failed.join(", ")}` : "\nAll probes passed.");
  process.exitCode = failed.length ? 1 : 0;
}

void main();
