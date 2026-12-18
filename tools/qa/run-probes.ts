import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loopbackOrigin } from "../dev/lib/dev-ports";
import { requireRunningStack, runningStack } from "../dev/lib/dev-stack";

const TWO_EDITORS_DEFAULT_SEEDS = 20;
const TWO_EDITORS_DEFAULT_STEPS = 400;
const TWO_EDITORS_MAX_SLICES = 4;

function optionalPositiveIntEnv(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer (got ${JSON.stringify(raw)})`);
  }
  return value;
}

const twoEditorsSeeds = optionalPositiveIntEnv("TWO_EDITORS_SEEDS") ?? TWO_EDITORS_DEFAULT_SEEDS;
const blockChangesFuzzSeeds = optionalPositiveIntEnv("BLOCK_CHANGES_FUZZ_SEEDS");

const probesDir = join(dirname(fileURLToPath(import.meta.url)), "probes");
const checkout = join(probesDir, "../../..");
const needsStack = (name: string) => existsSync(join(probesDir, name, "stack"));
const bench = (name: string) => existsSync(join(probesDir, name, "bench"));
const timeoutMs = (name: string) =>
  Number(process.env.PROBE_TIMEOUT_MS ?? (bench(name) ? 1_800_000 : 300_000));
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
  requested.length ? requested.includes(name) : !bench(name) && (all || !onDemand(name)),
);

type ProbeJob = {
  name: string;
  label: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  stack: boolean;
};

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

const activeChildren = new Set<ChildProcess>();
let shuttingDown = false;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.once(signal, () => {
    shuttingDown = true;
    for (const child of activeChildren) child.kill(signal);
    process.exit(1);
  });
}

function runJob(
  job: ProbeJob,
  buffered: boolean,
): Promise<{ status: number | "timeout"; output: string; elapsedMs: number }> {
  const started = Date.now();
  return new Promise((resolve) => {
    let env: NodeJS.ProcessEnv;
    try {
      const baseEnv = probeEnv(job.name);
      env = job.env ? { ...baseEnv, ...job.env } : baseEnv;
    } catch (error) {
      resolve({
        status: 1,
        output: `${error instanceof Error ? error.message : String(error)}\n`,
        elapsedMs: Date.now() - started,
      });
      return;
    }

    const child = spawn(
      "node",
      ["--import", "tsx", join(probesDir, job.name, "run.mts"), ...job.args],
      {
        cwd: checkout,
        env,
        stdio: buffered ? ["ignore", "pipe", "pipe"] : "inherit",
      },
    );
    activeChildren.add(child);

    const chunks: Buffer[] = [];
    if (buffered) {
      child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
      child.stderr?.on("data", (chunk: Buffer) => chunks.push(chunk));
    }

    let settled = false;
    const finish = (status: number | "timeout") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      activeChildren.delete(child);
      resolve({
        status,
        output: buffered ? Buffer.concat(chunks).toString("utf8") : "",
        elapsedMs: Date.now() - started,
      });
    };

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish("timeout");
    }, timeoutMs(job.name));

    child.once("error", (error) => {
      if (buffered) chunks.push(Buffer.from(`${error.message}\n`));
      else console.error(error.message);
      finish(1);
    });
    child.once("close", (code) => {
      finish(code ?? 1);
    });
  });
}

function expandJobs(name: string, concurrency: number): ProbeJob[] {
  if (name === "two-editors" && probeArgs.length === 0) {
    const slices = Math.min(concurrency, TWO_EDITORS_MAX_SLICES, twoEditorsSeeds);
    if (slices <= 1) {
      return [
        {
          name,
          label: name,
          args: [String(twoEditorsSeeds), String(TWO_EDITORS_DEFAULT_STEPS), "1"],
          stack: false,
        },
      ];
    }
    const jobs: ProbeJob[] = [];
    const base = Math.floor(twoEditorsSeeds / slices);
    const extra = twoEditorsSeeds % slices;
    let first = 1;
    for (let i = 0; i < slices; i++) {
      const count = base + (i < extra ? 1 : 0);
      const last = first + count - 1;
      jobs.push({
        name,
        label: count === 1 ? `${name} [seed ${first}]` : `${name} [seeds ${first}..${last}]`,
        args: [String(count), String(TWO_EDITORS_DEFAULT_STEPS), String(first)],
        // Run deterministic racedRemovals() once on the first slice instead of repeating it per worker.
        env: i > 0 ? { TWO_EDITORS_SKIP_RACED: "1" } : undefined,
        stack: false,
      });
      first += count;
    }
    return jobs;
  }
  if (
    name === "block-changes-fuzz" &&
    probeArgs.length === 0 &&
    blockChangesFuzzSeeds !== undefined
  ) {
    return [
      {
        name,
        label: `${name} [${blockChangesFuzzSeeds} seeds]`,
        args: ["--n", String(blockChangesFuzzSeeds)],
        stack: false,
      },
    ];
  }
  return [{ name, label: name, args: probeArgs, stack: needsStack(name) }];
}

function printResult(
  job: ProbeJob,
  result: { status: number | "timeout"; output: string; elapsedMs: number },
  buffered: boolean,
): void {
  if (buffered) {
    process.stdout.write(`\n=== probe ${job.label}\n`);
    if (result.output) {
      process.stdout.write(result.output);
      if (!result.output.endsWith("\n")) process.stdout.write("\n");
    }
  }
  const seconds = (result.elapsedMs / 1000).toFixed(2);
  const verdict =
    result.status === 0
      ? "PASS"
      : result.status === "timeout"
        ? `FAIL: no exit in ${timeoutMs(job.name) / 1000}s, killed`
        : "FAIL";
  console.log(`=== ${verdict} ${job.label} (${seconds}s)`);
}

async function main(): Promise<void> {
  const concurrency = Math.max(1, availableParallelism());
  const failed: string[] = [];
  const headlessJobs: ProbeJob[] = [];
  const stackJobs: ProbeJob[] = [];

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
    for (const job of expandJobs(name, concurrency)) {
      if (job.stack) stackJobs.push(job);
      else headlessJobs.push(job);
    }
  }

  // Start two-editors slices first so the longest CPU-bound probe overlaps with DB probes.
  headlessJobs.sort((a, b) => Number(b.name === "two-editors") - Number(a.name === "two-editors"));

  const buffered = headlessJobs.length > 1;
  if (headlessJobs.length > 0) {
    let cursor = 0;
    const workers = Math.min(concurrency, headlessJobs.length);
    await Promise.all(
      Array.from({ length: workers }, async () => {
        while (!shuttingDown && cursor < headlessJobs.length) {
          const job = headlessJobs[cursor++];
          if (!buffered) console.log(`\n=== probe ${job.label}`);
          const result = await runJob(job, buffered);
          printResult(job, result, buffered);
          if (result.status !== 0) failed.push(job.label);
        }
      }),
    );
  }

  // Stack probes share the checkout's mock dev stack and run serially.
  for (const job of stackJobs) {
    if (shuttingDown) break;
    console.log(`\n=== probe ${job.label}`);
    const result = await runJob(job, false);
    printResult(job, result, false);
    if (result.status !== 0) failed.push(job.label);
  }

  console.log(failed.length ? `\nFailed probes: ${failed.join(", ")}` : "\nAll probes passed.");
  process.exitCode = failed.length ? 1 : 0;
}

void main();
