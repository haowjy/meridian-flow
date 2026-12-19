import { randomUUID } from "node:crypto";
import type { ProjectId, ThreadId, TurnId, UserId } from "@meridian/contracts";
import { SandboxEndedError } from "@meridian-flow/runtime/sandbox";
import type { ChatLease, ToolHandlerContext } from "../../domains/runtime/index.js";
import type { Base } from "./bash-flush.js";
import { shellQuote } from "./sandbox-fs-scripts.js";
import { pullSpaceIntoSandbox, pushSandboxToSpace } from "./sandbox-sync.js";
import {
  isToolError,
  resolveToolCall,
  type ToolCall,
  type ToolWiringDeps,
  toolError,
} from "./tool-context.js";

export interface RunSandboxBashInput {
  command: string;
  timeoutMs?: number;
  background?: boolean;
  monitor?: boolean;
}

export async function runSandboxBash(
  deps: ToolWiringDeps,
  call: ToolCall,
  ctx: ToolHandlerContext,
  input: RunSandboxBashInput,
) {
  const sandboxHost = deps.sandboxHost;
  const taskManager = deps.sandboxTaskManager;
  if (!sandboxHost || !taskManager) {
    throw new Error("runSandboxBash requires sandboxHost and sandboxTaskManager");
  }

  const thread = call.context.resolution.thread;
  const writerId = thread.userId as UserId;
  const chatId = thread.id as ThreadId;
  const projectId = thread.projectId;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    let lease: ChatLease | null = null;
    let leaseOwnedByTaskManager = false;
    let commandRan = false;
    try {
      lease = await sandboxHost.openChat(writerId, chatId, ctx.signal);
      const activeLease = lease;
      const bases = new Map<string, Base>();

      // 1. Sync-In: serialized per chat so concurrent bash calls share one baseline.
      const pulled = await taskManager.withChatSyncLock(chatId, () =>
        pullSpaceIntoSandbox(deps, call, ctx, activeLease, chatId, bases),
      );

      // 2. Run via SandboxTaskManager (takes ownership of releasing lease).
      leaseOwnedByTaskManager = true;
      const started = await taskManager.start({
        writerId,
        projectId: projectId as ProjectId,
        threadId: chatId,
        turnId: ctx.turnId as TurnId,
        toolCallId: ctx.toolCallId ?? randomUUID(),
        command: input.command,
        execCommand: `cd ${shellQuote(activeLease.cwd)} && ${input.command}`,
        lease: activeLease,
        syncOut: async (signal) => {
          commandRan = true;
          const pushed = pulled.push
            ? await pushSandboxToSpace(deps, call, ctx, activeLease, chatId, bases, signal)
            : { files: [] };
          if (!pulled.notice) return pushed;
          const stderrAppend = [pushed.stderrAppend, pulled.notice].filter(Boolean).join("\n");
          return { ...pushed, stderrAppend };
        },
        ...(input.background !== undefined ? { background: input.background } : {}),
        ...(input.monitor !== undefined ? { monitor: input.monitor } : {}),
        ...(input.timeoutMs !== undefined ? { syncWaitMs: input.timeoutMs } : {}),
        signal: ctx.signal,
      });

      if (!started.ok) {
        return toolError({ message: started.message });
      }
      if (started.detached) {
        return { output: started.output };
      }
      return {
        output: started.output,
        ...(started.evidence ? { evidence: started.evidence } : {}),
      };
    } catch (error) {
      if (error instanceof SandboxEndedError && lease) {
        await lease.invalidate();
      }
      const canRetry =
        attempt === 0 && !commandRan && error instanceof SandboxEndedError && !ctx.signal.aborted;
      if (canRetry) {
        if (lease && !leaseOwnedByTaskManager) await lease.release();
        continue;
      }
      if (lease && !leaseOwnedByTaskManager) await lease.release();
      throw error;
    }
  }

  throw new Error("Unreachable: sandbox bash retry loop exhausted");
}

interface BashTaskInput {
  taskId: string;
  action: "status" | "wait" | "stop" | "unmonitor" | "monitor";
  waitMs?: number;
}

export function createBashTaskHandler(deps: ToolWiringDeps) {
  return async (input: unknown, ctx: ToolHandlerContext) => {
    const args = input as BashTaskInput;
    const call = await resolveToolCall(deps, "bash_task", ctx);
    if (isToolError(call)) return call;

    const thread = call.context.resolution.thread;
    const writerId = thread.userId as UserId;
    const threadId = thread.id as ThreadId;

    if (!deps.sandboxTaskManager || !deps.isSubscribed || !(await deps.isSubscribed(writerId))) {
      return toolError({ message: "Background bash tasks require an active sandbox." });
    }

    const auth = { writerId, threadId };
    let snapshot = null;
    switch (args.action) {
      case "status":
        snapshot = deps.sandboxTaskManager.status(args.taskId, auth);
        break;
      case "wait":
        snapshot = await deps.sandboxTaskManager.wait(args.taskId, auth, args.waitMs, ctx.signal);
        break;
      case "stop":
        snapshot = await deps.sandboxTaskManager.stop(args.taskId, auth);
        break;
      case "unmonitor":
        snapshot = await deps.sandboxTaskManager.setMonitor(args.taskId, auth, false);
        break;
      case "monitor":
        snapshot = await deps.sandboxTaskManager.setMonitor(args.taskId, auth, true);
        break;
    }

    if (!snapshot) {
      return toolError({
        message: `No background bash task "${args.taskId}" found in this chat.`,
      });
    }
    return { output: snapshot };
  };
}
