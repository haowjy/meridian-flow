import { inspect } from "node:util";
import { getProcessEventSink } from "./observability.js";
import { PROCESS_SHUTDOWN_DEADLINE_MS } from "./shutdown-deadlines.js";

type Cleanup = () => Promise<void> | void;
const cleanups: Cleanup[] = [];
let stopping: Promise<boolean> | undefined;

export function isProcessStopping(): boolean {
  return stopping !== undefined;
}

export function registerProcessShutdownCallback(cleanup: Cleanup): void {
  if (isProcessStopping()) throw new Error("Server is shutting down");
  cleanups.push(cleanup);
}

export async function settleCleanups(operations: readonly Cleanup[]): Promise<void> {
  const results = await Promise.allSettled(
    operations.map((cleanup) => Promise.resolve().then(cleanup)),
  );
  const failures = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  if (failures.length) throw new AggregateError(failures, "Cleanup failed");
}

export function stopProcess(deadlineMs = PROCESS_SHUTDOWN_DEADLINE_MS): Promise<boolean> {
  if (stopping) return stopping;
  const work = (async () => {
    let clean = true;
    try {
      await settleCleanups(cleanups);
    } catch (error) {
      clean = false;
      process.stderr.write(`Server shutdown failed: ${inspect(error, { depth: 3 })}\n`);
    }
    try {
      await getProcessEventSink().flush();
    } catch (error) {
      clean = false;
      process.stderr.write(`Server event sink flush failed: ${inspect(error)}\n`);
    }
    return clean;
  })();
  let timer: ReturnType<typeof setTimeout>;
  const expired = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      process.stderr.write(`Server shutdown deadline expired after ${deadlineMs} ms\n`);
      resolve(false);
    }, deadlineMs);
  });
  stopping = Promise.race([work, expired]).finally(() => clearTimeout(timer));
  return stopping;
}

export function installProcessSignalHandlers(deadlineMs = PROCESS_SHUTDOWN_DEADLINE_MS): void {
  let signalReceived = false;
  const shutdown = () => {
    if (signalReceived) {
      process.stderr.write("Server shutdown interrupted by a second signal\n");
      process.exit(1);
    }
    signalReceived = true;
    void stopProcess(deadlineMs).then((clean) => process.exit(clean ? 0 : 1));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
