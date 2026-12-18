import type { ThreadId } from "@meridian/contracts/runtime";
import type { Thread, ThreadWorkBinding } from "@meridian/contracts/threads";
import type { ThreadRepositories } from "../../threads/index.js";
import type { ToolExecutionContext } from "../tools/index.js";
import type { ChildRunCoordinator, ChildRunRequest } from "./child-run-coordinator.js";
import { readModelThreadReport } from "./model-thread-report.js";
import type { SpawnTranscript } from "./spawn-transcript.js";

export type SpawnCapabilities = Pick<
  ToolExecutionContext,
  "spawn" | "threadMessage" | "threadReport"
>;

/**
 * The spawn, message and report closures for one tool call, built from whatever stands in for
 * the parent turn: a Flow run's turn and lease, or an MCP call's external turn.
 */
export function spawnCapabilities(input: {
  coordinator: ChildRunCoordinator;
  repos: Pick<ThreadRepositories, "threads" | "turns" | "executionReports" | "readSnapshot">;
  toolName: string;
  toolCallId: string;
  caller: Thread;
  parentTurnId: string;
  parentExecutionId: string;
  workBinding?: ThreadWorkBinding;
  /** Absent on a read path, which builds only `threadReport`. */
  transcript?: SpawnTranscript;
  signal?: AbortSignal;
  /** Runs before anything that can write to the transcript, so streamed output lands first. */
  flushOutput?: () => Promise<void>;
}): SpawnCapabilities {
  const { caller, parentTurnId, toolCallId, transcript } = input;
  const flush = input.flushOutput ?? (async () => {});

  if (input.toolName === "spawn") {
    return {
      spawn: async (spawnInput) => {
        await flush();
        const request: ChildRunRequest = {
          kind: "spawn",
          parentThread: caller,
          parentWorkId: input.workBinding?.workId,
          workBinding: input.workBinding,
          parentTurnId,
          parentExecutionId: input.parentExecutionId,
          agentSlug: spawnInput.agent,
          prompt: spawnInput.prompt,
          from: spawnInput.from,
          name: spawnInput.name,
          draft: spawnInput.draft,
          ...(spawnInput.append_system_prompt !== undefined
            ? { appendSystemPrompt: spawnInput.append_system_prompt }
            : {}),
          ...(spawnInput.overrides !== undefined ? { overrides: spawnInput.overrides } : {}),
          reportCorrelation: {
            callerThreadId: caller.id,
            callerTurnId: parentTurnId,
            toolCallId,
            cardBlockId: null,
            origin: "spawn",
            deliveryMode: spawnInput.mode === "background" ? "background_notification" : "direct",
          },
          signal: input.signal,
        };
        return input.coordinator.runChild(request, { mode: spawnInput.mode, transcript });
      },
    };
  }

  if (input.toolName === "thread_message") {
    return {
      threadMessage: async (messageInput) => {
        if (messageInput.mode === "foreground") await flush();
        const request: ChildRunRequest = {
          kind: "message",
          parentThread: caller,
          parentTurnId,
          parentExecutionId: input.parentExecutionId,
          ref: messageInput.ref,
          prompt: messageInput.message,
          toolCallId,
          signal: input.signal,
        };
        return input.coordinator.runChild(request, { mode: messageInput.mode, transcript });
      },
    };
  }

  if (input.toolName === "thread_report") {
    return {
      threadReport: (reportInput) =>
        readModelThreadReport({
          callerThreadId: caller.id as ThreadId,
          ref: reportInput.ref,
          repos: input.repos,
        }),
    };
  }

  return {};
}
