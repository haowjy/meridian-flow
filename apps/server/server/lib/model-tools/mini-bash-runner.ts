import { Worker } from "node:worker_threads";
import type { BashRun, BashRunner, FlowTree } from "./mini-bash-fs.js";
import type { BashWorkerData, TreeCall, TreeReply, WorkerMessage } from "./mini-bash-worker.js";

const MAX_CONCURRENT = 8;
const NOTHING_RAN: BashRun = {
  run: { exitCode: 0, stdout: "", stderr: "" },
  plan: { steps: [], writes: [], deletes: [] },
};

function timedOut(timeoutMs: number): BashRun {
  return {
    ...NOTHING_RAN,
    run: {
      exitCode: 124,
      stdout: "",
      stderr: `bash: timed out after ${timeoutMs / 1000}s; nothing this command changed was saved.\n`,
    },
  };
}

/**
 * Runs each command in a fresh worker thread, so a command's computation never holds the server's
 * event loop and its deadline or Stop can end it at once: `terminate()` drops everything it staged.
 */
export function createWorkerBashRunner(): BashRunner {
  let free = MAX_CONCURRENT;
  const waiting: (() => void)[] = [];
  const acquire = (
    signal: AbortSignal,
    waitMs: number,
  ): Promise<"acquired" | "aborted" | "timed_out"> => {
    if (signal.aborted) return Promise.resolve("aborted");
    if (waitMs <= 0) return Promise.resolve("timed_out");
    if (free > 0) {
      free--;
      return Promise.resolve("acquired");
    }
    return new Promise((resolve) => {
      const remove = () => {
        const at = waiting.indexOf(turn);
        if (at !== -1) waiting.splice(at, 1);
      };
      const turn = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        resolve("acquired");
      };
      const onAbort = () => {
        clearTimeout(timer);
        remove();
        resolve("aborted");
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        remove();
        resolve("timed_out");
      }, waitMs);
      waiting.push(turn);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  };
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else free++;
  };

  return {
    async run(tree, command, { signal, timeoutMs }) {
      const deadlineAt = performance.now() + timeoutMs;
      const slot = await acquire(signal, timeoutMs);
      if (slot === "aborted") return NOTHING_RAN;
      if (slot === "timed_out") return timedOut(timeoutMs);
      try {
        if (signal.aborted) return NOTHING_RAN;
        const remainingMs = deadlineAt - performance.now();
        if (remainingMs <= 0) return timedOut(timeoutMs);
        return await runInWorker(tree, command, signal, remainingMs, timeoutMs);
      } finally {
        release();
      }
    },
  };
}

function runInWorker(
  tree: FlowTree,
  command: string,
  signal: AbortSignal,
  remainingMs: number,
  timeoutMs: number,
): Promise<BashRun> {
  const worker = new Worker(new URL("./mini-bash-worker.ts", import.meta.url), {
    workerData: { command } satisfies BashWorkerData,
    resourceLimits: { maxYoungGenerationSizeMb: 16, maxOldGenerationSizeMb: 256 },
  });
  return new Promise<BashRun>((resolve, reject) => {
    let over = false;
    const end = (outcome: { result: BashRun } | { error: Error }) => {
      if (over) return;
      over = true;
      clearTimeout(deadline);
      signal.removeEventListener("abort", stop);
      void worker.terminate();
      if ("error" in outcome) reject(outcome.error);
      else resolve(outcome.result);
    };
    const deadline = setTimeout(() => end({ result: timedOut(timeoutMs) }), remainingMs);
    const stop = () => end({ result: NOTHING_RAN });
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();

    const answer = async ({ id, method, args }: TreeCall) => {
      let reply: TreeReply;
      try {
        const value = await (tree[method] as (...input: typeof args) => unknown)(...args);
        reply = { id, value };
      } catch (cause) {
        const error = cause instanceof Error ? cause : new Error(String(cause));
        const code = (error as { code?: unknown }).code;
        reply = {
          id,
          error: { message: error.message, ...(typeof code === "string" ? { code } : {}) },
        };
      }
      if (!over) worker.postMessage(reply);
    };
    worker.on("message", (message: WorkerMessage) => {
      if (over) return;
      if (message.type === "done") end({ result: message.result });
      else void answer(message);
    });
    worker.on("error", (error) =>
      end({ error: error instanceof Error ? error : new Error(String(error)) }),
    );
    worker.on("exit", (code) => end({ error: new Error(`the bash worker exited with ${code}`) }));
  });
}
