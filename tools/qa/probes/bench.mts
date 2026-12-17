import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
export function measure(
  key: string,
  size: number,
  warmup: number,
  act: () => void,
  reset?: () => void,
) {
  evaluate("__flowBench.samples.length=0");
  for (let i = 0; i < warmup + 20; i++) {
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
  const samples = readings.slice(warmup).map((s) => s.ms);
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  return {
    warmup,
    n,
    median: Number(((sorted[n / 2 - 1] + sorted[n / 2]) / 2).toFixed(3)),
    p95: sorted[Math.ceil(n * 0.95) - 1],
    min: sorted[0],
    max: sorted[n - 1],
    samples: JSON.stringify(samples),
    paths: readings
      .slice(warmup)
      .map((s) => s.path)
      .join(","),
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
