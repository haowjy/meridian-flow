import type { ProjectId, ThreadId, TurnId, UserId } from "@meridian/contracts";
import type {
  BashFileChange,
  BashResult,
  BashTaskStatus,
  BashTaskToolResult,
} from "@meridian/contracts/threads";
import { SandboxEndedError } from "@meridian-flow/runtime/sandbox";
import type { ResultEvidence } from "../../../shared/model-evidence.js";
import type { PreExpiryWakeScheduler } from "../loop/lifecycle/pre-expiry-wake.js";
import { systemUpdate } from "../loop/system-update.js";
import type { ChatLease } from "./sandbox-host.js";
import { resolveSandboxTaskPolicy, type SandboxTaskPolicy } from "./task-policy.js";

const OUTPUT_CAP_BYTES = 256 * 1024;
const TAIL_MAX_CHARS = 4_000;
const STOP_WAIT_MS = 5_000;
const ABORT_WAIT_MS = 2_000;
const MAX_RETAINED_COMPLETED_TASKS = 64;
const LIVE_TAIL_CHARS = 16_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export class BoundedOutput {
  private readonly chunks: string[] = [];
  private bytes = 0;
  private truncatedBytes = 0;

  append(text: string): void {
    if (!text) return;
    const len = encoder.encode(text).byteLength;
    if (this.bytes >= OUTPUT_CAP_BYTES) {
      this.truncatedBytes += len;
      return;
    }
    if (this.bytes + len <= OUTPUT_CAP_BYTES) {
      this.chunks.push(text);
      this.bytes += len;
      return;
    }
    const bytes = encoder.encode(text);
    let cut = OUTPUT_CAP_BYTES - this.bytes;
    // Back up to a UTF-8 character boundary so the kept text never ends in half a character.
    while (cut > 0 && ((bytes[cut] ?? 0) & 0xc0) === 0x80) cut -= 1;
    this.chunks.push(decoder.decode(bytes.subarray(0, cut)));
    this.bytes += cut;
    this.truncatedBytes += len - cut;
  }

  appendLine(text: string): void {
    if (!text) return;
    this.append(this.bytes > 0 ? `\n${text}` : text);
  }

  toString(): string {
    const joined = this.chunks.join("");
    if (this.truncatedBytes <= 0) return joined;
    return `${joined}\n[... truncated ${this.truncatedBytes} bytes; narrow the command or redirect to a file ...]`;
  }

  tail(maxChars = TAIL_MAX_CHARS): string {
    const full = this.toString();
    if (full.length <= maxChars) return full;
    let start = full.length - maxChars;
    if (/[\udc00-\udfff]/.test(full[start] ?? "")) start += 1;
    return `...\n${full.slice(start)}`;
  }
}

export interface SandboxTaskAuth {
  readonly writerId: UserId;
  readonly threadId?: ThreadId;
}

export interface SandboxTaskSyncOutcome {
  readonly files: BashFileChange[];
  readonly stderrAppend?: string;
  readonly evidence?: ResultEvidence;
}

export interface StartSandboxTaskInput {
  readonly writerId: UserId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly turnId: TurnId;
  readonly toolCallId: string;
  readonly command: string;
  readonly execCommand: string;
  readonly lease: ChatLease;
  readonly syncOut: (signal?: AbortSignal) => Promise<SandboxTaskSyncOutcome>;
  readonly background?: boolean;
  readonly monitor?: boolean;
  readonly syncWaitMs?: number;
  readonly signal?: AbortSignal;
}

export type StartSandboxTaskResult =
  | {
      readonly ok: true;
      readonly detached: false;
      readonly output: BashResult;
      readonly evidence?: ResultEvidence;
    }
  | {
      readonly ok: true;
      readonly detached: true;
      readonly output: BashResult;
    }
  | {
      readonly ok: false;
      readonly reason: "aborted" | "concurrency_limit";
      readonly message: string;
    };

export interface CreateSandboxTaskManagerOptions {
  policy?: Partial<SandboxTaskPolicy>;
  preExpiryWake?: PreExpiryWakeScheduler;
  updateToolResultBlock?: (input: {
    threadId: ThreadId;
    turnId: TurnId;
    toolCallId: string;
    result: BashResult;
    terminal: boolean;
    /** What a detached task's push wrote, stored against its tool result as a call's would be. */
    evidence?: { projectId: ProjectId; evidence: ResultEvidence };
  }) => Promise<void>;
  enqueueSystemUpdate?: (input: {
    threadId: ThreadId;
    text: string;
    idempotencyKey: string;
  }) => Promise<void>;
  now?: () => number;
  onError?: (
    error: unknown,
    context: { taskId?: string; threadId: ThreadId; phase: string },
  ) => void;
}

export interface SandboxTaskManager {
  readonly policy: SandboxTaskPolicy;
  withChatSyncLock<T>(chatId: ThreadId, fn: () => Promise<T>): Promise<T>;
  start(input: StartSandboxTaskInput): Promise<StartSandboxTaskResult>;
  status(taskId: string, auth: SandboxTaskAuth): BashTaskToolResult | null;
  wait(
    taskId: string,
    auth: SandboxTaskAuth,
    waitMs?: number,
    signal?: AbortSignal,
  ): Promise<BashTaskToolResult | null>;
  stop(taskId: string, auth: SandboxTaskAuth): Promise<BashTaskToolResult | null>;
  setMonitor(
    taskId: string,
    auth: SandboxTaskAuth,
    monitor: boolean,
  ): Promise<BashTaskToolResult | null>;
  close(): Promise<void>;
}

interface TaskEntry {
  readonly id: string;
  readonly writerId: UserId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly turnId: TurnId;
  readonly toolCallId: string;
  readonly command: string;
  readonly lease: ChatLease;
  readonly syncOut: (signal?: AbortSignal) => Promise<SandboxTaskSyncOutcome>;
  readonly abortController: AbortController;
  readonly stdoutBuf: BoundedOutput;
  readonly stderrBuf: BoundedOutput;
  readonly startedAtMs: number;
  endedAtMs: number | null;
  lastOutputAtMs: number;
  status: BashTaskStatus;
  monitor: boolean;
  exitCode: number | undefined;
  files: BashFileChange[];
  evidence?: ResultEvidence;
  checkIns: number;
  detached: boolean;
  stoppedByUser: boolean;
  timedOut: boolean;
  runtimeTimer: ReturnType<typeof setTimeout> | null;
  streamFlushTimer: ReturnType<typeof setTimeout> | null;
  blockUpdateChain: Promise<void>;
  readonly donePromise: Promise<void>;
  readonly doneResolve: () => void;
}

function createTaskId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return `bg_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  (timer as { unref?: () => void }).unref?.();
}

function clearTimer(timer: ReturnType<typeof setTimeout> | null): null {
  if (timer !== null) clearTimeout(timer);
  return null;
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.message.toLowerCase().includes("abort"))
  );
}

function waitFor(
  promise: Promise<unknown>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<"done" | "timeout" | "aborted"> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onAbort = () => finish("aborted");
    const finish = (outcome: "done" | "timeout" | "aborted") => {
      if (settled) return;
      settled = true;
      timer = clearTimer(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(outcome);
    };

    if (signal?.aborted) {
      finish("aborted");
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => finish("timeout"), timeoutMs);
    unrefTimer(timer);
    void promise.then(
      () => finish("done"),
      () => finish("done"),
    );
  });
}

function formatCheckInSnippet(entry: TaskEntry, nowMs: number): string {
  const elapsedSec = Math.max(0, Math.round((nowMs - entry.startedAtMs) / 1_000));
  const silentSec = Math.max(0, Math.round((nowMs - entry.lastOutputAtMs) / 1_000));
  const stdoutTail = entry.stdoutBuf.tail(1_500).trim();
  const stderrTail = entry.stderrBuf.tail(1_500).trim();
  const lines = [
    `Background bash task ${entry.id} is still running (elapsed: ${elapsedSec}s, no new output for: ${silentSec}s).`,
    `Command: ${entry.command}`,
  ];
  if (stdoutTail) lines.push(`Recent stdout:\n${stdoutTail}`);
  if (stderrTail) lines.push(`Recent stderr:\n${stderrTail}`);
  lines.push(
    `Call \`bash_task\` with taskId "${entry.id}" to \`wait\`, \`stop\` (if stuck), or \`unmonitor\` (if it is a long-running server you do not need check-ins for).`,
  );
  return lines.join("\n");
}

function formatCompletionMessage(entry: TaskEntry): string {
  const lines = [
    `Background bash task ${entry.id} finished with status "${entry.status}"${entry.exitCode !== undefined ? ` (exit code ${entry.exitCode})` : ""}.`,
    `Command: ${entry.command}`,
  ];
  if (entry.files.length > 0) {
    const synced = entry.files
      .map((file) =>
        file.failed
          ? `${file.path} (failed: ${file.failed})`
          : file.from
            ? `${file.change}: ${file.from} -> ${file.path}`
            : `${file.change}: ${file.path}`,
      )
      .join(", ");
    lines.push(`Synced files: ${synced}`);
  }
  const stdoutTail = entry.stdoutBuf.tail(2_000).trim();
  const stderrTail = entry.stderrBuf.tail(2_000).trim();
  if (stdoutTail) lines.push(`stdout tail:\n${stdoutTail}`);
  if (stderrTail) lines.push(`stderr tail:\n${stderrTail}`);
  return systemUpdate(lines.join("\n"));
}

export function createSandboxTaskManager(
  options: CreateSandboxTaskManagerOptions = {},
): SandboxTaskManager {
  const policy = resolveSandboxTaskPolicy(options.policy);
  const now = options.now ?? (() => Date.now());
  const tasks = new Map<string, TaskEntry>();
  const completedOrder: string[] = [];
  const chatSyncLocks = new Map<ThreadId, Promise<void>>();
  let closed = false;

  function reportError(
    error: unknown,
    context: { taskId?: string; threadId: ThreadId; phase: string },
  ): void {
    options.onError?.(error, context);
  }

  function clampWaitMs(waitMs?: number): number {
    return Math.min(Math.max(1_000, waitMs ?? policy.detachAfterMs), policy.maxSyncWaitMs);
  }

  function clearEntryTimers(entry: TaskEntry): void {
    entry.runtimeTimer = clearTimer(entry.runtimeTimer);
    entry.streamFlushTimer = clearTimer(entry.streamFlushTimer);
  }

  function abortEntry(entry: TaskEntry): void {
    entry.stoppedByUser = true;
    clearEntryTimers(entry);
    entry.abortController.abort();
  }

  function monitoredTasksForCheckIn(threadId: ThreadId): TaskEntry[] {
    const result: TaskEntry[] = [];
    for (const entry of tasks.values()) {
      if (
        entry.threadId === threadId &&
        entry.detached &&
        entry.status === "running" &&
        entry.monitor &&
        entry.checkIns < policy.maxCheckInsPerTask
      ) {
        result.push(entry);
      }
    }
    return result;
  }

  const unregisterPreExpiryWake = options.preExpiryWake?.register({
    name: "sandbox_tasks",
    hasWork: (threadId) => !closed && monitoredTasksForCheckIn(threadId).length > 0,
    collectUpdate: (threadId, nowMs) => {
      if (closed) return null;
      const eligible = monitoredTasksForCheckIn(threadId);
      if (eligible.length === 0) return null;
      const snippets: string[] = [];
      for (const entry of eligible) {
        entry.checkIns += 1;
        snippets.push(formatCheckInSnippet(entry, nowMs));
      }
      return snippets.join("\n\n");
    },
  });

  async function withChatSyncLock<T>(chatId: ThreadId, fn: () => Promise<T>): Promise<T> {
    const prev = chatSyncLocks.get(chatId) ?? Promise.resolve();
    let releaseLock!: () => void;
    const next = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const chained = prev.then(() => next);
    chatSyncLocks.set(chatId, chained);
    await prev;
    try {
      return await fn();
    } finally {
      releaseLock();
      if (chatSyncLocks.get(chatId) === chained) {
        chatSyncLocks.delete(chatId);
      }
    }
  }

  function authorize(taskId: string, auth: SandboxTaskAuth): TaskEntry | null {
    const entry = tasks.get(taskId);
    if (!entry || entry.writerId !== auth.writerId) return null;
    if (auth.threadId !== undefined && entry.threadId !== auth.threadId) return null;
    return entry;
  }

  // A live update carries only the output tail: each one is a block write plus a journal event,
  // so carrying the whole capped output would make every flush cost grow with the task's age.
  function buildBashResult(entry: TaskEntry, live = false): BashResult {
    return {
      exitCode: entry.exitCode ?? 0,
      stdout: live ? entry.stdoutBuf.tail(LIVE_TAIL_CHARS) : entry.stdoutBuf.toString(),
      stderr: live ? entry.stderrBuf.tail(LIVE_TAIL_CHARS) : entry.stderrBuf.toString(),
      files: entry.files,
      task: {
        id: entry.id,
        status: entry.status,
        monitor: entry.monitor,
        startedAt: new Date(entry.startedAtMs).toISOString(),
        ...(entry.endedAtMs !== null ? { endedAt: new Date(entry.endedAtMs).toISOString() } : {}),
      },
    };
  }

  function toSnapshot(entry: TaskEntry): BashTaskToolResult {
    const refMs = entry.endedAtMs ?? now();
    return {
      taskId: entry.id,
      status: entry.status,
      monitor: entry.monitor,
      command: entry.command,
      elapsedMs: Math.max(0, refMs - entry.startedAtMs),
      silentMs: Math.max(0, refMs - entry.lastOutputAtMs),
      ...(entry.exitCode !== undefined ? { exitCode: entry.exitCode } : {}),
      stdoutTail: entry.stdoutBuf.tail(),
      stderrTail: entry.stderrBuf.tail(),
      files: entry.files,
    };
  }

  function enqueueBlockUpdate(entry: TaskEntry, terminal: boolean): Promise<void> {
    if (!options.updateToolResultBlock) return Promise.resolve();
    const result = buildBashResult(entry, !terminal);
    entry.blockUpdateChain = entry.blockUpdateChain
      .then(() =>
        options.updateToolResultBlock?.({
          threadId: entry.threadId,
          turnId: entry.turnId,
          toolCallId: entry.toolCallId,
          result,
          terminal,
          ...(terminal && entry.evidence
            ? { evidence: { projectId: entry.projectId, evidence: entry.evidence } }
            : {}),
        }),
      )
      .catch((error) => {
        reportError(error, { taskId: entry.id, threadId: entry.threadId, phase: "block_update" });
      });
    return entry.blockUpdateChain;
  }

  function scheduleStreamFlush(entry: TaskEntry): void {
    if (!entry.detached || entry.status !== "running" || !options.updateToolResultBlock) return;
    if (entry.streamFlushTimer !== null) return;
    const timer = setTimeout(() => {
      entry.streamFlushTimer = null;
      if (entry.status !== "running") return;
      void enqueueBlockUpdate(entry, false);
    }, policy.streamFlushIntervalMs);
    unrefTimer(timer);
    entry.streamFlushTimer = timer;
  }

  function pruneCompletedHistory(): void {
    while (completedOrder.length > MAX_RETAINED_COMPLETED_TASKS) {
      const oldest = completedOrder.shift();
      if (oldest) {
        const entry = tasks.get(oldest);
        if (entry && entry.status !== "running") tasks.delete(oldest);
      }
    }
  }

  function runningCountForThread(threadId: ThreadId): number {
    let count = 0;
    for (const task of tasks.values()) {
      if (task.threadId === threadId && task.status === "running") count += 1;
    }
    return count;
  }

  async function finalizeDetached(entry: TaskEntry, execPromise: Promise<void>): Promise<void> {
    try {
      await execPromise;
      entry.endedAtMs = now();
      if (entry.stoppedByUser) {
        entry.status = "stopped";
      } else if (entry.timedOut) {
        entry.status = "timed_out";
        entry.stderrBuf.appendLine(
          `Task exceeded max runtime (${Math.round(policy.maxTaskRuntimeMs / 1_000)}s) and was stopped.`,
        );
      } else {
        entry.status = entry.exitCode === 0 ? "completed" : "failed";
      }

      if (!closed) {
        try {
          const syncOutcome = await withChatSyncLock(entry.threadId, () => entry.syncOut());
          entry.files = syncOutcome.files;
          if (syncOutcome.evidence) entry.evidence = syncOutcome.evidence;
          if (syncOutcome.stderrAppend) entry.stderrBuf.appendLine(syncOutcome.stderrAppend);
        } catch (error) {
          reportError(error, { taskId: entry.id, threadId: entry.threadId, phase: "sync_out" });
          entry.stderrBuf.appendLine(
            `Space sync failed after background task exit: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    } finally {
      options.preExpiryWake?.sync(entry.threadId);
      try {
        await entry.lease.release();
      } catch (error) {
        reportError(error, { taskId: entry.id, threadId: entry.threadId, phase: "lease_release" });
      }
      completedOrder.push(entry.id);
      pruneCompletedHistory();
      // Written on shutdown too: a card left "running" would offer a Stop nothing can answer.
      if (closed) entry.stderrBuf.appendLine("Stopped because the server restarted.");
      await enqueueBlockUpdate(entry, true);
      entry.doneResolve();
      if (!closed && entry.monitor && entry.status !== "stopped" && options.enqueueSystemUpdate) {
        try {
          await options.enqueueSystemUpdate({
            threadId: entry.threadId,
            text: formatCompletionMessage(entry),
            idempotencyKey: `sandbox-task-done:${entry.id}`,
          });
        } catch (error) {
          reportError(error, {
            taskId: entry.id,
            threadId: entry.threadId,
            phase: "completion_wake",
          });
        }
      }
    }
  }

  function detach(entry: TaskEntry, execPromise: Promise<void>): StartSandboxTaskResult {
    entry.detached = true;
    tasks.set(entry.id, entry);
    void finalizeDetached(entry, execPromise);
    options.preExpiryWake?.sync(entry.threadId);
    return { ok: true, detached: true, output: buildBashResult(entry) };
  }

  return {
    policy,
    withChatSyncLock,

    async start(input: StartSandboxTaskInput): Promise<StartSandboxTaskResult> {
      if (closed) {
        await input.lease.release();
        return { ok: false, reason: "aborted", message: "Sandbox task manager is closed." };
      }

      if (runningCountForThread(input.threadId) >= policy.maxConcurrentTasksPerChat) {
        await input.lease.release();
        return {
          ok: false,
          reason: "concurrency_limit",
          message: `Maximum concurrent background bash tasks (${policy.maxConcurrentTasksPerChat}) reached for this chat. Wait for or stop an existing task with bash_task.`,
        };
      }

      const startedAtMs = now();
      let doneResolve!: () => void;
      const donePromise = new Promise<void>((resolve) => {
        doneResolve = resolve;
      });

      const entry: TaskEntry = {
        id: createTaskId(),
        writerId: input.writerId,
        projectId: input.projectId,
        threadId: input.threadId,
        turnId: input.turnId,
        toolCallId: input.toolCallId,
        command: input.command,
        lease: input.lease,
        syncOut: input.syncOut,
        abortController: new AbortController(),
        stdoutBuf: new BoundedOutput(),
        stderrBuf: new BoundedOutput(),
        startedAtMs,
        endedAtMs: null,
        lastOutputAtMs: startedAtMs,
        status: "running",
        monitor: input.monitor ?? true,
        exitCode: undefined,
        files: [],
        checkIns: 0,
        detached: false,
        stoppedByUser: false,
        timedOut: false,
        runtimeTimer: null,
        streamFlushTimer: null,
        blockUpdateChain: Promise.resolve(),
        donePromise,
        doneResolve,
      };

      const maxRuntimeSeconds = Math.max(1, Math.ceil(policy.maxTaskRuntimeMs / 1_000));
      const runtimeTimer = setTimeout(() => {
        entry.runtimeTimer = null;
        if (entry.status !== "running") return;
        entry.timedOut = true;
        entry.abortController.abort();
      }, policy.maxTaskRuntimeMs);
      unrefTimer(runtimeTimer);
      entry.runtimeTimer = runtimeTimer;

      // Start executing immediately; race with syncWaitMs below unless background=true.
      let sawOutput = false;
      let endedBeforeOutput: SandboxEndedError | null = null;
      const execPromise = (async (): Promise<void> => {
        let code = 1;
        let sawExit = false;
        try {
          for await (const chunk of entry.lease.sandbox.exec(
            { command: input.execCommand, timeoutSeconds: maxRuntimeSeconds },
            entry.abortController.signal,
          )) {
            if (chunk.type === "stdout") {
              sawOutput = true;
              entry.stdoutBuf.append(chunk.data);
              entry.lastOutputAtMs = now();
              scheduleStreamFlush(entry);
            } else if (chunk.type === "stderr") {
              sawOutput = true;
              entry.stderrBuf.append(chunk.data);
              entry.lastOutputAtMs = now();
              scheduleStreamFlush(entry);
            } else if (chunk.type === "exit") {
              code = chunk.code;
              sawExit = true;
            }
          }
          entry.exitCode = sawExit ? code : entry.timedOut || entry.stoppedByUser ? 143 : 0;
        } catch (error) {
          if (
            error instanceof SandboxEndedError &&
            !sawOutput &&
            !sawExit &&
            !entry.detached &&
            !entry.stoppedByUser &&
            !entry.timedOut
          ) {
            endedBeforeOutput = error;
          } else if (entry.stoppedByUser || entry.timedOut || isAbortError(error)) {
            entry.exitCode = sawExit ? code : 143;
          } else {
            entry.stderrBuf.appendLine(error instanceof Error ? error.message : String(error));
            entry.exitCode = sawExit ? code : 1;
          }
        } finally {
          clearEntryTimers(entry);
        }
      })();

      if (input.background) return detach(entry, execPromise);

      const raceOutcome = await waitFor(execPromise, clampWaitMs(input.syncWaitMs), input.signal);

      if (raceOutcome === "aborted") {
        abortEntry(entry);
        try {
          await waitFor(execPromise, ABORT_WAIT_MS);
        } finally {
          await entry.lease.release();
          entry.doneResolve();
        }
        return { ok: false, reason: "aborted", message: "bash was stopped." };
      }

      if (raceOutcome === "timeout") return detach(entry, execPromise);

      if (endedBeforeOutput) {
        await entry.lease.release();
        entry.doneResolve();
        throw endedBeforeOutput;
      }

      // Fast path: finished synchronously within clampWaitMs.
      try {
        const syncOutcome = await withChatSyncLock(input.threadId, () =>
          input.syncOut(input.signal),
        );
        if (syncOutcome.stderrAppend) entry.stderrBuf.appendLine(syncOutcome.stderrAppend);
        return {
          ok: true,
          detached: false,
          output: {
            exitCode: entry.exitCode ?? 0,
            stdout: entry.stdoutBuf.toString(),
            stderr: entry.stderrBuf.toString(),
            files: syncOutcome.files,
          },
          ...(syncOutcome.evidence ? { evidence: syncOutcome.evidence } : {}),
        };
      } finally {
        await entry.lease.release();
        entry.doneResolve();
      }
    },

    status(taskId: string, auth: SandboxTaskAuth): BashTaskToolResult | null {
      const entry = authorize(taskId, auth);
      return entry ? toSnapshot(entry) : null;
    },

    async wait(
      taskId: string,
      auth: SandboxTaskAuth,
      waitMs?: number,
      signal?: AbortSignal,
    ): Promise<BashTaskToolResult | null> {
      const entry = authorize(taskId, auth);
      if (!entry) return null;
      if (entry.status === "running") {
        await waitFor(entry.donePromise, clampWaitMs(waitMs), signal);
      }
      return toSnapshot(entry);
    },

    async stop(taskId: string, auth: SandboxTaskAuth): Promise<BashTaskToolResult | null> {
      const entry = authorize(taskId, auth);
      if (!entry) return null;
      if (entry.status !== "running") return toSnapshot(entry);

      abortEntry(entry);
      options.preExpiryWake?.sync(entry.threadId);
      await waitFor(entry.donePromise, STOP_WAIT_MS);
      return toSnapshot(entry);
    },

    async setMonitor(
      taskId: string,
      auth: SandboxTaskAuth,
      monitor: boolean,
    ): Promise<BashTaskToolResult | null> {
      const entry = authorize(taskId, auth);
      if (!entry) return null;
      if (entry.monitor !== monitor) {
        entry.monitor = monitor;
        options.preExpiryWake?.sync(entry.threadId);
        if (entry.detached && !closed && entry.status === "running") {
          await enqueueBlockUpdate(entry, false);
        }
      }
      return toSnapshot(entry);
    },

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      unregisterPreExpiryWake?.();
      const running: TaskEntry[] = [];
      for (const entry of tasks.values()) {
        clearEntryTimers(entry);
        if (entry.status === "running") {
          abortEntry(entry);
          running.push(entry);
        }
      }
      if (running.length > 0) {
        await waitFor(Promise.all(running.map((entry) => entry.donePromise)), STOP_WAIT_MS);
      }
      tasks.clear();
      completedOrder.length = 0;
    },
  };
}
