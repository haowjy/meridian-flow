import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { listCheckoutPaths } from "../../dev/lib/checkout.ts";
import { applyDevEnvToProcess } from "../../dev/lib/dev-env.ts";
import { browserUrl } from "../../dev/lib/dev-ports.ts";
import { requireRunningStack, runningStack, sourceStamp } from "../../dev/lib/dev-stack.ts";
import { waitForDerivation } from "./derivation.mts";
import { mf } from "./stack-cli.mts";

const root = process.cwd();
const stack = requireRunningStack(root);
function verify() {
  const current = requireRunningStack(root);
  assert(current.pid === stack.pid && current.generation === stack.generation, "Stack restarted");
  assert.deepEqual(
    stack.source,
    sourceStamp(root),
    "Source changed or unstamped; stop and start the stack again",
  );
}

const browser = (...args: string[]) =>
  execFileSync("agent-browser", ["--session", `flow-bench-${process.pid}`, ...args], {
    encoding: "utf8",
    timeout: 30000,
  }).trim();
export const click = (name: string) =>
  browser("find", "role", "button", "click", "--name", name, "--exact");
export const wait = (condition: string) => browser("wait", "--fn", condition);
export const evaluate = (expression: string) => browser("eval", expression);

async function seed(size: number) {
  const tmp = mkdtempSync(join(os.tmpdir(), "flow-bench-"));
  const env = { ...process.env };
  applyDevEnvToProcess(root, env);
  assert(env.DATABASE_URL);
  const sql = postgres(env.DATABASE_URL, { max: 1 });
  try {
    const fixture = join(tmp, "chapter.json");
    writeFileSync(
      fixture,
      execFileSync(process.execPath, ["tools/mf/fixtures/long-chapter.mjs", String(size)]),
    );
    const result = JSON.parse(mf("seed", fixture, "--json").trim().split("\n").at(-1) ?? "");
    await waitForDerivation(sql, [result.docs[0].documentId]);
    return `${browserUrl(stack.ports.app)}/spaces/${result.projectId}/chats/${result.threadId}`;
  } finally {
    await sql.end();
    rmSync(tmp, { recursive: true });
  }
}

type Sample = { ms: number; path: string };
type Mark = { name: string; pid: number; tid: number; ts: number; tts: number };

function threadTimes(count: number) {
  const tmp = mkdtempSync(join(os.tmpdir(), "flow-bench-"));
  try {
    const file = join(tmp, "trace.json");
    browser("profiler", "stop", file);
    const { traceEvents }: { traceEvents: Mark[] } = JSON.parse(readFileSync(file, "utf8"));
    const marks = traceEvents
      .filter((m) => m.name === "bench:start" || m.name === "bench:end")
      .sort((a, b) => a.ts - b.ts);
    assert.equal(marks.length, count * 2);
    return Array.from({ length: count }, (_, i) => {
      const start = marks[2 * i];
      const end = marks[2 * i + 1];
      assert(
        start.name === "bench:start" &&
          end.name === "bench:end" &&
          start.pid === end.pid &&
          start.tid === end.tid,
      );
      // Chromium trace thread timestamps are CPU microseconds, excluding idle frame waits.
      const work = (end.tts - start.tts) / 1000;
      assert(Number.isFinite(work) && work > 0, "Missing Chromium thread clock");
      return work;
    });
  } finally {
    rmSync(tmp, { recursive: true });
  }
}

function percentile(samples: number[], p: number) {
  const sorted = [...samples].sort((a, b) => a - b);
  const index = (sorted.length - 1) * p;
  const low = sorted[Math.floor(index)];
  return low + (sorted[Math.ceil(index)] - low) * (index % 1);
}

function summarize(label: string, samples: number[]) {
  const q = Math.floor(samples.length / 4);
  const first = percentile(samples.slice(0, q), 0.5);
  const last = percentile(samples.slice(-q), 0.5);
  if (q && last < first * 0.9)
    console.warn(label, "still warming? Quarter medians (ms):", first, last);
  return {
    median: Number(percentile(samples, 0.5).toFixed(3)),
    p95: Number(percentile(samples, 0.95).toFixed(3)),
    min: Math.min(...samples),
    max: Math.max(...samples),
    samples: JSON.stringify(samples),
  };
}

export function measure(
  key: string,
  size: number,
  warmup: number,
  n: number,
  act: () => void,
  reset?: () => void,
) {
  evaluate("__flowBench.samples.length=0");
  browser("profiler", "start", "--categories", "blink.user_timing");
  for (let i = 0; i < warmup + n; i++) {
    evaluate(`__flowBench.arm("${key}",${size})`);
    act();
    wait(`__flowBench.samples.length===${i + 1}`);
    reset?.();
  }
  const readings: Sample[] = JSON.parse(evaluate("__flowBench.samples"));
  assert(
    readings.every((s) => s.ms > 0 && s.path),
    JSON.stringify(readings),
  );
  const kept = readings.slice(warmup);
  const work = summarize(`${key} ${size} work`, threadTimes(warmup + n).slice(warmup));
  return {
    warmup,
    n,
    ...summarize(
      `${key} ${size} total`,
      kept.map((s) => s.ms),
    ),
    workMedian: work.median,
    workP95: work.p95,
    workMin: work.min,
    workMax: work.max,
    workSamples: work.samples,
    paths: kept.map((s) => s.path).join(","),
  };
}
export function press(key: string) {
  browser("press", key);
}
export async function run(
  {
    scenario,
    version,
    layouts,
    server,
  }: {
    scenario: string;
    version: number;
    layouts: string[];
    server: "dev" | "excluded";
  },
  test: (size: number, layout: string) => Record<string, ReturnType<typeof measure>>,
) {
  verify();
  const others = listCheckoutPaths(root).filter((path) => path !== root && runningStack(path));
  if (others.length) console.warn("Other running stacks:", others);
  if (os.loadavg()[0] > os.cpus().length / 2) console.warn("High load average:", os.loadavg());
  const host = os.hostname();
  const date = new Date().toISOString();
  const machine = {
    host,
    cpu: os.cpus()[0].model,
    cores: os.cpus().length,
    ram: os.totalmem(),
    os: `${os.platform()} ${os.release()} ${os.arch()}`,
    power:
      os.platform() === "darwin"
        ? execFileSync("pmset", ["-g", "batt"], { encoding: "utf8" }).split("\n")[0]
        : "unknown",
    node: process.version,
  };
  const rows = [];
  for (const size of [300, 1000])
    for (const layout of layouts) {
      const url = await seed(size);
      try {
        browser("--init-script", join(import.meta.dirname, "bench-init.js"), "open", url);
        browser("set", "viewport", "1920", "1080");
        const ua = JSON.parse(evaluate("navigator.userAgent"));
        const browserVersion = JSON.parse(
          evaluate(
            "(async()=> (await navigator.userAgentData.getHighEntropyValues(['uaFullVersion'])).uaFullVersion)()",
          ),
        );
        wait("Array.from(document.querySelectorAll('button')).some(b=>b.innerText==='1 change')");
        click("1 change");
        const load = os.loadavg().join(",");
        for (const [metric, stats] of Object.entries(test(size, layout))) {
          rows.push({
            date,
            scenario,
            version,
            size,
            layout,
            profile: "warm",
            metric,
            unit: "ms",
            ...stats,
            ...stack.source,
            client: stack.clientBuild,
            server,
            browserVersion,
            mode: ua.includes("Headless") ? "headless" : "headed",
            ...machine,
            load,
            otherStacks: JSON.stringify(others),
          });
        }
      } finally {
        browser("close");
      }
    }
  verify();
  const tsv = `${[Object.keys(rows[0]), ...rows.map((row) => Object.values(row))]
    .map((row) => row.join("\t"))
    .join("\n")}\n`;
  console.log(tsv);
  const dir = process.env.MERIDIAN_CONTEXT_BENCHMARKS_DIR;
  if (!dir) {
    console.warn("No benchmarks context; printed only");
    return;
  }
  const folder = join(dir, "timings", scenario);
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, `${date.replaceAll(":", "-")}-${host}-${stack.source?.commit.slice(0, 10)}.tsv`),
    tsv,
    { flag: "wx" },
  );
}
