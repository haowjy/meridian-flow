import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type WorkerFailure = "unavailable" | "timeout" | "crashed";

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
type Slot<In, Out> = {
  child: ChildProcess;
  job?: Job<In, Out> & { id: number; timer: NodeJS.Timeout };
};

export type ProcessPool<In, Out> = {
  run(input: In, timeoutMs: number): Promise<Out>;
  close(): void;
};

const isBun = "Bun" in globalThis;
const activePools = new Set<() => void>();

export function closeAllProcessPools(): void {
  for (const close of [...activePools]) close();
}

function unrefChild(child: ChildProcess): void {
  child.unref();
  // Node keeps the IPC channel ref'd separately from the child handle; Bun has no `channel.unref`.
  (child.channel as { unref?(): void } | undefined)?.unref?.();
}

function childEnv(): NodeJS.ProcessEnv {
  // Strip NODE_OPTIONS so dev flags (`--import`, `--inspect`, parent heap caps) don't break child workers.
  const { NODE_OPTIONS: _, ...env } = process.env;
  return env;
}

function spawnWorkerProcess(entryPath: string, memoryLimitMb: number): ChildProcess {
  const runtimeArgs = isBun ? [entryPath] : [`--max-old-space-size=${memoryLimitMb}`, entryPath];
  const spawnOptions = {
    stdio: ["ignore", "inherit", "inherit", "ipc"] as ["ignore", "inherit", "inherit", "ipc"],
    serialization: "advanced" as const,
    env: childEnv(),
  };
  if (process.platform === "linux") {
    // `exec "$@"` replaces `sh` with the runtime so `child.pid` is the worker itself and `SIGKILL` hits it directly.
    const limitKb = Math.max(1, Math.floor(memoryLimitMb * 1024));
    return spawn(
      "sh",
      ["-c", `ulimit -d ${limitKb} && exec "$@"`, "_", process.execPath, ...runtimeArgs],
      spawnOptions,
    );
  }
  return spawn(process.execPath, runtimeArgs, spawnOptions);
}

export function createProcessPool<In, Out>(options: {
  entry: URL;
  size: number;
  memoryLimitMb: number;
  retireAfter?(input: In, reply: Out): boolean;
}): ProcessPool<In, Out> {
  const entryPath = fileURLToPath(options.entry);
  const slots: Slot<In, Out>[] = [];
  const queue: Job<In, Out>[] = [];
  let nextJobId = 0;
  let closed = false;

  function killSlot(slot: Slot<In, Out>): void {
    slot.child.kill("SIGKILL");
  }

  function killAllChildren(): void {
    for (const slot of slots) killSlot(slot);
    slots.length = 0;
  }

  function close(): void {
    if (closed) return;
    closed = true;
    activePools.delete(close);
    process.off("exit", killAllChildren);
    const pending = queue.splice(0);
    for (const job of pending) job.reject(new WorkerPoolError("unavailable"));
    const live = slots.splice(0);
    for (const slot of live) {
      const job = slot.job;
      if (job) {
        clearTimeout(job.timer);
        slot.job = undefined;
        job.reject(new WorkerPoolError("unavailable"));
      }
      killSlot(slot);
    }
  }

  activePools.add(close);
  process.on("exit", killAllChildren);

  function settle(slot: Slot<In, Out>, outcome: { reply: Out } | { error: WorkerPoolError }): void {
    const job = slot.job;
    if (!job) return;
    clearTimeout(job.timer);
    slot.job = undefined;
    if ("error" in outcome) job.reject(outcome.error);
    else job.resolve(outcome.reply);
    if (slots.includes(slot)) unrefChild(slot.child);
    pump();
  }

  function retire(slot: Slot<In, Out>): void {
    const index = slots.indexOf(slot);
    if (index >= 0) slots.splice(index, 1);
  }

  function spawnSlot(): Slot<In, Out> {
    const child = spawnWorkerProcess(entryPath, options.memoryLimitMb);
    const slot: Slot<In, Out> = { child };
    child.on("message", (message: { id: number; reply: Out }) => {
      const job = slot.job;
      if (job?.id !== message.id) return;
      if (options.retireAfter?.(job.input, message.reply)) {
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
    unrefChild(child);
    return slot;
  }

  function pump(): void {
    while (queue.length > 0 && !closed) {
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
      taken.job = { ...job, id, timer };
      try {
        taken.child.send({ id, input: job.input });
      } catch {
        retire(taken);
        settle(taken, { error: new WorkerPoolError("crashed") });
        killSlot(taken);
      }
    }
  }

  return {
    run: (input, timeoutMs) =>
      closed
        ? Promise.reject(new WorkerPoolError("unavailable"))
        : new Promise((resolve, reject) => {
            queue.push({ input, timeoutMs, resolve, reject });
            pump();
          }),
    close,
  };
}
