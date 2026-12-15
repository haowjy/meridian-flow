import type { ThreadId } from "@meridian/contracts/runtime";
import type { Block, Turn } from "@meridian/contracts/threads";
import { ToolCallPairing } from "@meridian-flow/runtime/gateway";
import { flowMcpResponseId, modelEditIds } from "../../../../shared/model-edit-ids.js";
import { testHook } from "../../../../shared/test-hooks.js";
import type { CommandResolver } from "../../ports/command-resolver.js";
import { didNotRunResult, type ToolRegistry } from "../../tools/index.js";
import { LOOP_RUNNER } from "../controls/thread-setup.js";
import { persistToolResult } from "../execution/request-settlement.js";
import type { PersistenceDeps } from "../persistence.js";

export function createCommandRecovery(deps: {
  repos: PersistenceDeps["repos"];
  eventWriter: PersistenceDeps["eventWriter"];
  toolRegistry: Pick<ToolRegistry, "getRegistration">;
  commands: CommandResolver;
}) {
  return async (threadId: ThreadId, turn: Turn): Promise<void> => {
    const blocks = await deps.repos.blocks.listByTurn(turn.id);
    const calls = new ToolCallPairing<Block>();
    for (const block of [...blocks].sort((a, b) => a.sequence - b.sequence)) {
      const { toolCallId } = block.content as { toolCallId?: string };
      if (toolCallId === undefined) continue;
      if (block.blockType === "tool_use") calls.call(toolCallId, block);
      else if (block.blockType === "tool_result") calls.answer(toolCallId);
    }
    const isLoopTurn = (turn.runnerKind ?? LOOP_RUNNER) === LOOP_RUNNER;
    const mcpResponseId = isLoopTurn ? undefined : flowMcpResponseId(turn.id);
    const open = calls.unanswered().flatMap((block) => {
      const { toolCallId, toolName } = block.content as { toolCallId: string; toolName: string };
      if (!deps.toolRegistry.getRegistration(toolName)?.documentCommand) return [];
      const responseId = mcpResponseId ?? block.responseId;
      if (!responseId) return [];
      return [{ key: { responseId, toolCallId }, toolCallId }];
    });
    if (open.length === 0) return;
    const thread = await deps.repos.threads.findByIdIncludingDeleted(threadId);
    if (!thread) throw new Error(`Thread not found: ${threadId}`);
    let sequence = Math.max(...blocks.map((block) => block.sequence)) + 1;
    for (const { key: callKey, toolCallId } of open) {
      const key = {
        ...callKey,
        threadId,
        accountId: thread.userId,
        projectId: thread.projectId,
      };
      await testHook("recovery.beforeResolve");
      const outcome = await deps.commands.resolveCommand(key);
      const toolResult =
        outcome.status === "never" ? didNotRunResult(toolCallId) : outcome.result.toolResult;
      const persisted = await persistToolResult({
        deps,
        threadId,
        turnId: turn.id,
        sequence,
        blockId: modelEditIds(key).blockId,
        toolCallId,
        content: toolResult.content,
        result: toolResult.result,
        isError: toolResult.isError,
        metadata: toolResult.metadata,
      });
      sequence = persisted.nextSequence;
    }
  };
}
