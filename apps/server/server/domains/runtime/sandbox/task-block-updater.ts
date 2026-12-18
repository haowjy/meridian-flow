import type { ProjectId, TurnBlockId } from "@meridian/contracts";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { BashResult, JsonObject, JsonValue } from "@meridian/contracts/threads";
import type { ResultEvidence } from "../../../shared/model-evidence.js";
import { contentForBlockInput } from "../loop/block-helpers.js";
import {
  type FrontierRecordingDeps,
  recordStoredResult,
} from "../loop/lifecycle/frontier-recording.js";
import { type PersistenceDeps, persistAndAppendEvents } from "../loop/persistence.js";

const TERMINAL_RETRY_DELAYS_MS = [50, 100, 200, 400, 800];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    (timer as { unref?: () => void }).unref?.();
  });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

type TargetBlock = { id: string; turnId: string; sequence: number; content: JsonObject };

export function createSandboxToolResultUpdater(
  deps: PersistenceDeps & { evidence: FrontierRecordingDeps },
) {
  const targets = new Map<string, TargetBlock>();

  async function findTarget(turnId: TurnId, toolCallId: string): Promise<TargetBlock | null> {
    const cached = targets.get(toolCallId);
    if (cached) return cached;
    const blocks = await deps.repos.blocks.listByTurn(turnId);
    const block = blocks.find(
      (candidate) =>
        candidate.blockType === "tool_result" &&
        asRecord(candidate.content)?.toolCallId === toolCallId,
    );
    if (!block) return null;
    const target = {
      id: block.id,
      turnId: block.turnId,
      sequence: block.sequence,
      content: (asRecord(block.content) ?? {}) as JsonObject,
    };
    targets.set(toolCallId, target);
    return target;
  }

  return async (input: {
    threadId: ThreadId;
    turnId: TurnId;
    toolCallId: string;
    result: BashResult;
    terminal: boolean;
    evidence?: { projectId: ProjectId; evidence: ResultEvidence };
  }): Promise<void> => {
    const maxAttempts = input.terminal ? TERMINAL_RETRY_DELAYS_MS.length + 1 : 1;
    let target: TargetBlock | null = null;
    try {
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        target = await findTarget(input.turnId, input.toolCallId);
        if (target) break;
        const delay = TERMINAL_RETRY_DELAYS_MS[attempt];
        if (delay !== undefined) await sleep(delay);
      }
      if (!target) return;

      // Only `result` (what the chat card renders) changes. The model-facing `content` stays as
      // the model first saw it: rewriting an earlier tool result would invalidate the prompt
      // cache from that point on every later call. The model learns the outcome from the
      // completion <system_update> or `bash_task`.
      const block = contentForBlockInput({
        id: target.id,
        turnId: target.turnId,
        blockType: "tool_result",
        sequence: target.sequence,
        content: { ...target.content, result: input.result as unknown as JsonValue },
        status: "complete",
      });

      await persistAndAppendEvents(deps, input.threadId, async () => ({
        result: null,
        events: [{ type: "block.updated", block }],
      }));
      if (input.evidence)
        await recordStoredResult(
          deps.evidence,
          {
            projectId: input.evidence.projectId,
            threadId: input.threadId,
            turnId: input.turnId,
          },
          target.id as TurnBlockId,
          input.evidence.evidence,
        );
    } finally {
      if (input.terminal) targets.delete(input.toolCallId);
    }
  };
}
