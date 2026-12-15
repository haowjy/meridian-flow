import type { ThreadId, TurnId, UserId } from "@meridian/contracts";
import type {
  BashFileChange,
  BashResult,
  BashTaskStatus,
  BashTaskToolResult,
} from "@meridian/contracts/threads";
import type { ResultEvidence } from "../../../shared/model-evidence.js";
import type { ChatLease } from "./sandbox-host.js";
import {
  resolveCheckInDelayMs,
  resolveSandboxTaskPolicy,
  type SandboxTaskPolicy,
} from "./task-policy.js";

const OUTPUT_CAP_BYTES = 256 * 1024;
const TAIL_MAX_CHARS = 4_000;
const STOP_WAIT_MS = 5_000;
const MAX_RETAINED_COMPLETED_TASKS = 64;
const encoder = new TextEncoder();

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
    const remaining = OUTPUT_CAP_BYTES - this.bytes;
    const slice = text.slice(0, remaining);
    this.chunks.push(slice);
    const sliceBytes = encoder.encode(slice).byteLength;
    this.bytes += sliceBytes;
    this.truncatedBytes += len - sliceBytes;
  }

  toString(): string {
    const joined = this.chunks.join("");
    if (this.truncatedBytes <= 0) return joined;
    return `${joined}\n[... truncated ${this.truncatedBytes} bytes; narrow the command or redirect to a file ...]`;
  }

  tail(maxChars = TAIL_MAX_CHARS): string {
    const full = this.toString();
    if (full.length <= maxChars) return full;
    return `...\n${full.slice(full.length - maxChars)}`;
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
  updateToolResultBlock?: (input: {
    threadId: ThreadId;
    turnId: TurnId;
    toolCallId: string;
    result: BashResult;
    terminal: boolean;
  }) => Promise<void>;
  enqueueSystemUpdate?: (input: {
    threadId: ThreadId;
    text: string;
    idempotencyKey: string;
  }) => Promise<void>;
  isThreadRunning?: (threadId: ThreadId) => Promise<boolean>;
  resolveKvCacheTtlSeconds?: (threadId: ThreadId) => Promise<number | null>;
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
  listForThread(threadId: ThreadId, writerId: UserId): BashTaskToolResult[];
  stopAllForWriter(writerId: UserId): Promise<void>;
  close(): Promise<void>;
}

interface TaskEntry {
  readonly id: string;
  readonly writerId: UserId;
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
  readonly startedAt: string;
  endedAtMs: number | null;
  endedAt: string | undefined;
  lastOutputAtMs: number;
  status: BashTaskStatus;
  monitor: boolean;
  exitCode: number | undefined;
  files: BashFileChange[];
  checkIns: number;
  detached: boolean;
  stoppedByUser: boolean;
  timedOut: boolean;
  runtimeTimer: ReturnType<typeof setTimeout> | null;
  checkInTimer: ReturnType<typeof setTimeout> | null;
  streamFlushTimer: ReturnType<typeof setTimeout> | null;
  blockUpdateChain: Promise<void>;
  readonly donePromise: Promise<void>;
  readonly doneResolve: () => void;
}

function createTaskId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `bg_${hex}`;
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
    if (!entry) return null;
    if (entry.writerId !== auth.writerId) return null;
    if (auth.threadId !== undefined && entry.threadId !== auth.threadId) return null;
    return entry;
  }

  function buildBashResult(entry: TaskEntry): BashResult {
    return {
      exitCode: entry.exitCode ?? 0,
      stdout: entry.stdoutBuf.toString(),
      stderr: entry.stderrBuf.toString(),
      files: entry.files,
      task: {
        id: entry.id,
        status: entry.status,
        monitor: entry.monitor,
        startedAt: entry.startedAt,
        ...(entry.endedAt ? { endedAt: entry.endedAt } : {}),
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
    const result = buildBashResult(entry);
    entry.blockUpdateChain = entry.blockUpdateChain
      .then(() =>
        options.updateToolResultBlock?.({
          threadId: entry.threadId,
          turnId: entry.turnId,
          toolCallId: entry.toolCallId,
          result,
          terminal,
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
        if (entry && entry.status !== "running") {
          tasks.delete(oldest);
        }
      }
    }
  }

  function formatCheckInMessage(entry: TaskEntry): string {
    const currentMs = now();
    const elapsedSec = Math.max(0, Math.round((currentMs - entry.startedAtMs) / 1_000));
    const silentSec = Math.max(0, Math.round((currentMs - entry.lastOutputAtMs) / 1_000));
    const stdoutTail = entry.stdoutBuf.tail(1_500).trim();
    const stderrTail = entry.stderrBuf.tail(1_500).trim();
    const lines = [
      "<system_update>",
      `Background bash task ${entry.id} is still running (elapsed: ${elapsedSec}s, no new output for: ${silentSec}s).`,
      `Command: ${entry.command}`,
    ];
    if (stdoutTail) lines.push(`Recent stdout:\n${stdoutTail}`);
    if (stderrTail) lines.push(`Recent stderr:\n${stderrTail}`);
    lines.push(
      `Call \`bash_task\` with taskId "${entry.id}" to \`wait\`, \`stop\` (if stuck), or \`unmonitor\` (if it is a long-running server you do not need check-ins for).`,
      "</system_update>",
    );
    return lines.join("\n");
  }

  function formatCompletionMessage(entry: TaskEntry): string {
    const lines = [
      "<system_update>",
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
    lines.push("</system_update>");
    return lines.join("\n");
  }

  async function scheduleCheckIn(entry: TaskEntry): Promise<void> {
    entry.checkInTimer = clearTimer(entry.checkInTimer);
    if (
      closed ||
      !entry.detached ||
      entry.status !== "running" ||
      !entry.monitor ||
      entry.checkIns >= policy.maxCheckInsPerTask ||
      !options.enqueueSystemUpdate
    ) {
      return;
    }

    let kvCacheTtlSeconds: number | null = null;
    if (options.resolveKvCacheTtlSeconds) {
      try {
        kvCacheTtlSeconds = await options.resolveKvCacheTtlSeconds(entry.threadId);
      } catch (error) {
        reportError(error, {
          taskId: entry.id,
          threadId: entry.threadId,
          phase: "resolve_kv_ttl",
        });
      }
    }

    if (closed || entry.status !== "running" || !entry.monitor) return;
    const delayMs = resolveCheckInDelayMs(kvCacheTtlSeconds, policy);
    const timer = setTimeout(() => {
      entry.checkInTimer = null;
      void runCheckIn(entry);
    }, delayMs);
    unrefTimer(timer);
    entry.checkInTimer = timer;
  }

  async function runCheckIn(entry: TaskEntry): Promise<void> {
    if (closed || entry.status !== "running" || !entry.monitor) return;
    if (entry.checkIns >= policy.maxCheckInsPerTask) return;

    try {
      const running = options.isThreadRunning
        ? await options.isThreadRunning(entry.threadId)
        : false;
      if (closed || entry.status !== "running" || !entry.monitor) return;
      if (running) {
        // Thread is already active; cache stays warm, so skip waking and re-arm timer.
        await scheduleCheckIn(entry);
        return;
      }

      entry.checkIns += 1;
      await options.enqueueSystemUpdate?.({
        threadId: entry.threadId,
        text: formatCheckInMessage(entry),
        idempotencyKey: `sandbox-task-checkin:${entry.id}:${entry.checkIns}`,
      });
    } catch (error) {
      reportError(error, { taskId: entry.id, threadId: entry.threadId, phase: "check_in" });
    }

    if (!closed && entry.status === "running" && entry.monitor) {
      await scheduleCheckIn(entry);
    }
  }

  function runningCountForThread(threadId: ThreadId): number {
    let count = 0;
    for (const task of tasks.values()) {
      if (task.threadId === threadId && task.status === "running") count += 1;
    }
    return count;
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
        startedAt: new Date(startedAtMs).toISOString(),
        endedAtMs: null,
        endedAt: undefined,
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
        checkInTimer: null,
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

      // Start executing immediately in the background; race with syncWaitMs below.
      const execPromise = (async (): Promise<void> => {
        let code = 1;
        let sawExit = false;
        try {
          for await (const chunk of entry.lease.sandbox.exec(
            {
              command: input.execCommand,
              timeoutSeconds: maxRuntimeSeconds,
            },
            entry.abortController.signal,
          )) {
            if (chunk.type === "stdout") {
              entry.stdoutBuf.append(chunk.data);
              entry.lastOutputAtMs = now();
              scheduleStreamFlush(entry);
            } else if (chunk.type === "stderr") {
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
          if (entry.stoppedByUser || entry.timedOut || isAbortError(error)) {
            entry.exitCode = sawExit ? code : 143;
          } else {
            const msg = error instanceof Error ? error.message : String(error);
            entry.stderrBuf.append(entry.stderrBuf.toString() ? `\n${msg}` : msg);
            entry.exitCode = sawExit ? code : 1;
          }
        } finally {
          entry.runtimeTimer = clearTimer(entry.runtimeTimer);
          entry.checkInTimer = clearTimer(entry.checkInTimer);
          entry.streamFlushTimer = clearTimer(entry.streamFlushTimer);
        }
      })();

      async function finalizeDetached(): Promise<void> {
        try {
          await execPromise;
          entry.endedAtMs = now();
          entry.endedAt = new Date(entry.endedAtMs).toISOString();
          if (entry.stoppedByUser) {
            entry.status = "stopped";
          } else if (entry.timedOut) {
            entry.status = "timed_out";
            const msg = `Task exceeded max runtime (${Math.round(policy.maxTaskRuntimeMs / 1_000)}s) and was stopped.`;
            entry.stderrBuf.append(entry.stderrBuf.toString() ? `\n${msg}` : msg);
          } else if (entry.exitCode === 0) {
            entry.status = "completed";
          } else {
            entry.status = "failed";
          }

          if (!closed) {
            try {
              const syncOutcome = await withChatSyncLock(entry.threadId, () => entry.syncOut());
              entry.files = syncOutcome.files;
              if (syncOutcome.stderrAppend) {
                entry.stderrBuf.append(
                  entry.stderrBuf.toString()
                    ? `\n${syncOutcome.stderrAppend}`
                    : syncOutcome.stderrAppend,
                );
              }
            } catch (error) {
              reportError(error, {
                taskId: entry.id,
                threadId: entry.threadId,
                phase: "sync_out",
              });
              const msg = `Space sync failed after background task exit: ${error instanceof Error ? error.message : String(error)}`;
              entry.stderrBuf.append(entry.stderrBuf.toString() ? `\n${msg}` : msg);
            }
          }
        } finally {
          try {
            await entry.lease.release();
          } catch (error) {
            reportError(error, {
              taskId: entry.id,
              threadId: entry.threadId,
              phase: "lease_release",
            });
          }
          completedOrder.push(entry.id);
          pruneCompletedHistory();
          if (!closed) {
            await enqueueBlockUpdate(entry, true);
          }
          entry.doneResolve();
          if (
            !closed &&
            entry.monitor &&
            entry.status !== "stopped" &&
            options.enqueueSystemUpdate
          ) {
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

      if (input.background) {
        entry.detached = true;
        tasks.set(entry.id, entry);
        void finalizeDetached();
        void scheduleCheckIn(entry);
        return {
          ok: true,
          detached: true,
          output: buildBashResult(entry),
        };
      }

      const requestedWaitMs = input.syncWaitMs ?? policy.detachAfterMs;
      const clampedWaitMs = Math.min(Math.max(1_000, requestedWaitMs), policy.maxSyncWaitMs);

      type RaceOutcome = "completed" | "detach" | "aborted";
      let detachTimer: ReturnType<typeof setTimeout> | null = null;
      let onCallerAbort: (() => void) | null = null;

      const raceOutcome = await new Promise<RaceOutcome>((resolve) => {
        let settled = false;
        const finish = (outcome: RaceOutcome) => {
          if (settled) return;
          settled = true;
          detachTimer = clearTimer(detachTimer);
          if (onCallerAbort && input.signal) {
            input.signal.removeEventListener("abort", onCallerAbort);
            onCallerAbort = null;
          }
          resolve(outcome);
        };

        if (input.signal?.aborted) {
          finish("aborted");
          return;
        }

        if (input.signal) {
          onCallerAbort = () => finish("aborted");
          input.signal.addEventListener("abort", onCallerAbort, { once: true });
        }

        detachTimer = setTimeout(() => {
          detachTimer = null;
          finish("detach");
        }, clampedWaitMs);
        unrefTimer(detachTimer);

        void execPromise.then(() => finish("completed"));
      });

      if (raceOutcome === "aborted") {
        entry.stoppedByUser = true;
        entry.abortController.abort();
        try {
          await Promise.race([
            execPromise,
            new Promise<void>((resolve) => {
              const t = setTimeout(resolve, 2_000);
              unrefTimer(t);
            }),
          ]);
        } finally {
          await entry.lease.release();
          entry.doneResolve();
        }
        return { ok: false, reason: "aborted", message: "bash was stopped." };
      }

      if (raceOutcome === "detach") {
        entry.detached = true;
        tasks.set(entry.id, entry);
        void finalizeDetached();
        void scheduleCheckIn(entry);
        return {
          ok: true,
          detached: true,
          output: buildBashResult(entry),
        };
      }

      // Fast path: finished synchronously within clampedWaitMs.
      try {
        const syncOutcome = await withChatSyncLock(input.threadId, () =>
          input.syncOut(input.signal),
        );
        if (syncOutcome.stderrAppend) {
          entry.stderrBuf.append(
            entry.stderrBuf.toString() ? `\n${syncOutcome.stderrAppend}` : syncOutcome.stderrAppend,
          );
        }
        const output: BashResult = {
          exitCode: entry.exitCode ?? 0,
          stdout: entry.stdoutBuf.toString(),
          stderr: entry.stderrBuf.toString(),
          files: syncOutcome.files,
        };
        return {
          ok: true,
          detached: false,
          output,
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
      if (entry.status !== "running") return toSnapshot(entry);

      const clampedWaitMs = Math.min(
        Math.max(1_000, waitMs ?? policy.detachAfterMs),
        policy.maxSyncWaitMs,
      );

      await new Promise<void>((resolve) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const onAbort = () => finish();
        const finish = () => {
          if (settled) return;
          settled = true;
          timer = clearTimer(timer);
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };

        if (signal?.aborted) {
          finish();
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
        timer = setTimeout(finish, clampedWaitMs);
        unrefTimer(timer);
        void entry.donePromise.then(finish);
      });

      return toSnapshot(entry);
    },

    async stop(taskId: string, auth: SandboxTaskAuth): Promise<BashTaskToolResult | null> {
      const entry = authorize(taskId, auth);
      if (!entry) return null;
      if (entry.status !== "running") return toSnapshot(entry);

      entry.stoppedByUser = true;
      entry.checkInTimer = clearTimer(entry.checkInTimer);
      entry.runtimeTimer = clearTimer(entry.runtimeTimer);
      entry.streamFlushTimer = clearTimer(entry.streamFlushTimer);
      entry.abortController.abort();

      await Promise.race([
        entry.donePromise,
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, STOP_WAIT_MS);
          unrefTimer(timer);
        }),
      ]);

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
        if (!monitor) {
          entry.checkInTimer = clearTimer(entry.checkInTimer);
        } else if (entry.status === "running") {
          void scheduleCheckIn(entry);
        }
        if (entry.detached && !closed) {
          await enqueueBlockUpdate(entry, entry.status !== "running");
        }
      }
      return toSnapshot(entry);
    },

    listForThread(threadId: ThreadId, writerId: UserId): BashTaskToolResult[] {
      const list: BashTaskToolResult[] = [];
      for (const entry of tasks.values()) {
        if (entry.threadId === threadId && entry.writerId === writerId) {
          list.push(toSnapshot(entry));
        }
      }
      return list;
    },

    async stopAllForWriter(writerId: UserId): Promise<void> {
      const running = [...tasks.values()].filter(
        (entry) => entry.writerId === writerId && entry.status === "running",
      );
      await Promise.all(running.map((entry) => this.stop(entry.id, { writerId: entry.writerId })));
    },

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      const running: TaskEntry[] = [];
      for (const entry of tasks.values()) {
        entry.runtimeTimer = clearTimer(entry.runtimeTimer);
        entry.checkInTimer = clearTimer(entry.checkInTimer);
        entry.streamFlushTimer = clearTimer(entry.streamFlushTimer);
        if (entry.status === "running") {
          entry.stoppedByUser = true;
          entry.abortController.abort();
          running.push(entry);
        }
      }
      if (running.length > 0) {
        await Promise.race([
          Promise.all(running.map((entry) => entry.donePromise)),
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, STOP_WAIT_MS);
            unrefTimer(timer);
          }),
        ]);
      }
      tasks.clear();
      completedOrder.length = 0;
    },
  };
}
