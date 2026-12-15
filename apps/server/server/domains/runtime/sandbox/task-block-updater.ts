import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { BashResult, JsonObject, JsonValue } from "@meridian/contracts/threads";
import { contentForBlockInput } from "../loop/block-helpers.js";
import { type PersistenceDeps, persistAndAppendEvents } from "../loop/persistence.js";
import { renderBashResult } from "../tools/bash-result.js";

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

export function createSandboxToolResultUpdater(deps: PersistenceDeps) {
  return async (input: {
    threadId: ThreadId;
    turnId: TurnId;
    toolCallId: string;
    result: BashResult;
    terminal: boolean;
  }): Promise<void> => {
    const maxAttempts = input.terminal ? TERMINAL_RETRY_DELAYS_MS.length + 1 : 1;
    let target = null;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const blocks = await deps.repos.blocks.listByTurn(input.turnId);
      target =
        blocks.find((block) => {
          if (block.blockType !== "tool_result") return false;
          const record = asRecord(block.content);
          return record?.toolCallId === input.toolCallId;
        }) ?? null;
      if (target) break;
      const delay = TERMINAL_RETRY_DELAYS_MS[attempt];
      if (delay !== undefined) await sleep(delay);
    }

    if (!target) return;

    const existing = asRecord(target.content) ?? {};
    const resultJson = input.result as unknown as JsonValue;
    const updatedContent: JsonObject = {
      ...(existing as JsonObject),
      toolCallId: input.toolCallId,
      content: [{ type: "text", text: renderBashResult(resultJson) }],
      result: resultJson,
      isError: false,
    };

    const block = contentForBlockInput({
      id: target.id,
      turnId: target.turnId,
      blockType: "tool_result",
      sequence: target.sequence,
      content: updatedContent,
      status: "complete",
    });

    await persistAndAppendEvents(deps, input.threadId, async () => ({
      result: null,
      events: [{ type: "block.updated", block }],
    }));
  };
}
