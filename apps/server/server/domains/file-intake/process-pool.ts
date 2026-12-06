import { type ChildProcess, execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export type WorkerFailure = "unavailable" | "timeout" | "memory" | "crashed";

export class WorkerPoolError extends Error {
  readonly reason: WorkerFailure;

  constructor(reason: WorkerFailure) {
    super(`worker failed: ${reason}`);
    this.reason = reason;
  }
}

type Job<In, Out> = {
  input: In;
  timeoutMs: number;
  resolve(reply: Out): void;
  reject(error: WorkerPoolError): void;
};
type ActiveJob<In, Out> = Job<In, Out> & {
  id: number;
  timer: NodeJS.Timeout;
  memoryTimer?: NodeJS.Timeout;
  peakRssKb: number;
};
type Slot<In, Out> = {
  child: ChildProcess;
  job?: ActiveJob<In, Out>;
};

export type ProcessPool<In, Out> = {
  run(input: In, timeoutMs: number): Promise<Out>;
};

// Measured in Docker (Linux arm64) on Node 26.13.1 and Bun 1.4.5: idle workers sit at 48–84 MiB
// RSS; largest legitimate files peak at 689 MiB (7000² HEIC, 744 MiB after a warm 5000² HEIC),
// 598 MiB (7000² PNG), and 444 MiB (1,900-page PDF), while 50–100 MB garbage PDFs climb past
// 2 GiB. Retiring a child after it finishes above half the cap releases retained libheif WASM
// memory so warm reuse neither hoards memory nor accumulates into false kills.
const MEMORY_LIMIT_MB = 1024;
const MEMORY_LIMIT_KB = MEMORY_LIMIT_MB * 1024;
const RETIRE_RSS_KB = (MEMORY_LIMIT_MB / 2) * 1024;
const MEMORY_POLL_MS = 50;

function childEnv(): NodeJS.ProcessEnv {
  // Strip NODE_OPTIONS so dev flags (`--import`, `--inspect`, parent heap caps) don't break child workers.
  const { NODE_OPTIONS: _, ...env } = process.env;
  return env;
}

function readChildRssKb(pid: number): Promise<number | null> {
  if (process.platform === "linux") {
    return readFile(`/proc/${pid}/status`, "utf8").then(
      (status) => {
        const match = status.match(/^VmRSS:\s+(\d+)\s+kB/m);
        return match ? Number(match[1]) : null;
      },
      () => null,
    );
  }
  return new Promise((resolve) => {
    execFile("ps", ["-o", "rss=", "-p", String(pid)], (error, stdout) => {
      if (error) {
        resolve(null);
        return;
      }
      const kb = Number.parseInt(stdout.trim(), 10);
      resolve(Number.isFinite(kb) ? kb : null);
    });
  });
}

function spawnWorkerProcess(entryPath: string): ChildProcess {
  return spawn(process.execPath, [entryPath], {
    stdio: ["ignore", "inherit", "inherit", "ipc"],
    serialization: "advanced",
    env: childEnv(),
  });
}

export function createProcessPool<In, Out>(options: {
  entry: URL;
  size: number;
  retireAfter?(input: In, reply: Out): boolean;
}): ProcessPool<In, Out> {
  const entryPath = fileURLToPath(options.entry);
  const slots: Slot<In, Out>[] = [];
  const queue: Job<In, Out>[] = [];
  let nextJobId = 0;

  const killSlot = (slot: Slot<In, Out>) => slot.child.kill("SIGKILL");
  // An idle child exits when the parent's IPC channel closes; a busy one would finish its job first.
  process.on("exit", () => {
    for (const slot of slots) killSlot(slot);
  });

  function settle(slot: Slot<In, Out>, outcome: { reply: Out } | { error: WorkerPoolError }): void {
    const job = slot.job;
    if (!job) return;
    clearTimeout(job.timer);
    clearTimeout(job.memoryTimer);
    slot.job = undefined;
    if ("error" in outcome) job.reject(outcome.error);
    else job.resolve(outcome.reply);
    pump();
  }

  function retire(slot: Slot<In, Out>): void {
    const index = slots.indexOf(slot);
    if (index >= 0) slots.splice(index, 1);
  }

  function spawnSlot(): Slot<In, Out> {
    const child = spawnWorkerProcess(entryPath);
    const slot: Slot<In, Out> = { child };
    child.on("message", (message: { id: number; reply: Out }) => {
      const job = slot.job;
      if (job?.id !== message.id) return;
      if (job.peakRssKb > RETIRE_RSS_KB || options.retireAfter?.(job.input, message.reply)) {
        retire(slot);
        killSlot(slot);
      }
      settle(slot, { reply: message.reply });
    });
    const onGone = (reason: WorkerFailure) => {
      retire(slot);
      settle(slot, { error: new WorkerPoolError(reason) });
    };
    child.on("error", (error) =>
      onGone((error as NodeJS.ErrnoException).code === "ENOENT" ? "unavailable" : "crashed"),
    );
    child.on("exit", () => onGone("crashed"));
    // A running job's timer keeps the process alive, so an idle pool must not. Node refs the IPC
    // channel separately from the child handle; Bun has no `channel.unref`.
    child.unref();
    (child.channel as { unref?(): void } | undefined)?.unref?.();
    return slot;
  }

  function pump(): void {
    while (queue.length > 0) {
      let slot = slots.find((candidate) => !candidate.job);
      if (!slot && slots.length < options.size) {
        if (!existsSync(entryPath)) {
          const job = queue.shift() as Job<In, Out>;
          job.reject(new WorkerPoolError("unavailable"));
          continue;
        }
        slot = spawnSlot();
        slots.push(slot);
      }
      if (!slot) return;
      const job = queue.shift() as Job<In, Out>;
      const taken = slot;
      const id = nextJobId++;
      const timer = setTimeout(() => {
        retire(taken);
        settle(taken, { error: new WorkerPoolError("timeout") });
        killSlot(taken);
      }, job.timeoutMs);
      const active: ActiveJob<In, Out> = { ...job, id, timer, peakRssKb: 0 };
      const pollMemory = () => {
        const pid = taken.child.pid;
        if (pid === undefined) return;
        void readChildRssKb(pid).then((rssKb) => {
          if (taken.job?.id !== id) return;
          if (rssKb !== null) {
            if (rssKb > active.peakRssKb) active.peakRssKb = rssKb;
            if (rssKb > MEMORY_LIMIT_KB) {
              retire(taken);
              settle(taken, { error: new WorkerPoolError("memory") });
              killSlot(taken);
              return;
            }
          }
          active.memoryTimer = setTimeout(pollMemory, MEMORY_POLL_MS);
        });
      };
      active.memoryTimer = setTimeout(pollMemory, MEMORY_POLL_MS);
      taken.job = active;
      try {
        taken.child.send({ id, input: job.input, timeoutMs: job.timeoutMs });
      } catch {
        retire(taken);
        settle(taken, { error: new WorkerPoolError("crashed") });
        killSlot(taken);
      }
    }
  }

  return {
    run: (input, timeoutMs) =>
      new Promise((resolve, reject) => {
        queue.push({ input, timeoutMs, resolve, reject });
        pump();
      }),
  };
}
