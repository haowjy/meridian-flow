import type { ThreadId } from "@meridian/contracts/runtime";
import type { TreeBudget } from "@meridian/contracts/spawn";
import type {
  Block,
  JsonObject,
  ModelResponseReceivedRow,
  OrchestratorEvent,
  Thread,
  Turn,
} from "@meridian/contracts/threads";
import type { GenerateResult } from "@meridian-flow/runtime/gateway";
import { testHook } from "../../../shared/test-hooks.js";
import { isCacheReset } from "../../threads/index.js";
import { jsonContent, textContent } from "../tools/tool-content.js";
import { contentForBlockInput, localBlockFromEvent } from "./block-helpers.js";
import { modelResponseTimingFields } from "./model-response-timing.js";
import type { OrchestratorDeps } from "./orchestrator.js";
import { persistAndAppendEvents } from "./persistence.js";
import type { Lease } from "./ports.js";
import type { PrefixCacheState } from "./prefix-cache-state.js";
import type { RunLoopInput } from "./run-turn-port.js";
import { collectToolCalls, contentPartToBlockInput, toJsonValue } from "./streaming.js";
import type { TurnAccounting } from "./turn-accounting.js";

function addCostUsd(a: string, b: string): string {
  return (Number(a) + Number(b)).toFixed(6);
}

function addOptionalInteger(current: number | null | undefined, delta: number | null | undefined) {
  return delta != null ? (current ?? 0) + delta : current;
}

function addMillicredits(
  current: string | null | undefined,
  delta: string | null | undefined,
): string | undefined {
  if (delta == null) return current ?? undefined;
  return (BigInt(current ?? "0") + BigInt(delta)).toString();
}

function applyResponseToTurnSnapshot(turn: Turn, response: ModelResponseReceivedRow): Turn {
  const inputTokens = turn.inputTokens + (response.inputTokens ?? 0);
  const outputTokens = turn.outputTokens + (response.outputTokens ?? 0);
  const reasoningTokens = addOptionalInteger(turn.reasoningTokens, response.reasoningTokens);
  const cacheReadTokens = addOptionalInteger(turn.cacheReadTokens, response.cacheReadTokens);
  const cacheWriteTokens = addOptionalInteger(turn.cacheWriteTokens, response.cacheWriteTokens);
  const totalCostUsd = addCostUsd(turn.totalCostUsd, response.costUsd ?? "0");
  const totalMillicredits = addMillicredits(turn.totalMillicredits, response.millicredits ?? null);
  const responseCount = turn.responseCount + 1;
  return {
    ...turn,
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalCostUsd,
    totalMillicredits,
    responseCount,
    model: response.model ?? turn.model,
    provider: response.provider ?? turn.provider,
    usage: {
      inputTokens,
      outputTokens,
      reasoningTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalCostUsd,
      totalMillicredits,
      responseCount,
    },
  };
}

export async function persistModelResponse(input: {
  deps: OrchestratorDeps;
  runInput: RunLoopInput;
  thread: Thread;
  currentTurn: Turn;
  result: GenerateResult;
  requestMessageCount: number;
  predictedCacheState: PrefixCacheState;
  treeBudget: TreeBudget;
  turnAccounting: TurnAccounting;
  blockSeq: number;
  inboxAckIds: string[];
}): Promise<{
  responseId: string;
  updatedTurn: Turn;
  createdBlocks: Block[];
  toolCalls: ReturnType<typeof collectToolCalls>;
  nextBlockSeq: number;
}> {
  const { deps, runInput, thread, currentTurn, result, treeBudget, turnAccounting } = input;
  let blockSeq = input.blockSeq;
  const responseSeq = currentTurn.responseCount;
  const toolCalls = collectToolCalls(result);
  await testHook("response.beforeStore");
  const persistedResponse = await deps.delivery.ackWithResponse(
    runInput.lease,
    input.inboxAckIds,
    currentTurn,
    () =>
      persistAndAppendEvents(deps, runInput.threadId, async () => {
        const responseId = crypto.randomUUID();
        const computedCost = await turnAccounting.computeAndDebit(
          result,
          thread,
          runInput.threadId,
          currentTurn.id,
          treeBudget,
          responseId,
        );
        const costUsd = computedCost.costUsd;
        const cacheResetContext = await deps.repos.modelResponses.cacheResetContext(
          runInput.threadId,
        );
        const response: ModelResponseReceivedRow = {
          id: responseId,
          turnId: currentTurn.id,
          sequence: responseSeq,
          provider: result.provider,
          model: result.model,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          reasoningTokens: result.usage.reasoningTokens ?? null,
          cacheReadTokens: result.usage.cacheReadTokens ?? null,
          cacheWriteTokens: result.usage.cacheWriteTokens ?? null,
          cacheReset: isCacheReset({
            ...cacheResetContext,
            currentCacheReadTokens: result.usage.cacheReadTokens ?? null,
          }),
          costUsd,
          millicredits: computedCost.millicredits,
          priceSource: computedCost.priceSource,
          pricingSnapshot: computedCost.pricingSnapshot,
          finishReason: result.finishReason,
          ...modelResponseTimingFields(result),
          rawUsage: toJsonValue(result.usage),
          requestMessageCount: input.requestMessageCount,
          predictedCacheState: input.predictedCacheState.state,
          predictedCacheReason: input.predictedCacheState.reason,
        };
        const updatedTurn = applyResponseToTurnSnapshot(currentTurn, response);

        const createdBlocks: Block[] = [];
        const events: OrchestratorEvent[] = [{ type: "model.response_received", response }];
        for (const part of result.content) {
          const blockInput = contentPartToBlockInput(
            part,
            updatedTurn.id,
            blockSeq++,
            response.id,
            result.provider,
          );
          if (blockInput) {
            const block = contentForBlockInput(blockInput);
            createdBlocks.push(localBlockFromEvent(block));
            events.push({ type: "block.upserted", block });
          }
        }

        events.push({
          type: "usage",
          responseId: response.id,
          turnId: updatedTurn.id as string,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          reasoningTokens: result.usage.reasoningTokens ?? null,
          cacheReadTokens: result.usage.cacheReadTokens ?? null,
          cacheWriteTokens: result.usage.cacheWriteTokens ?? null,
          costUsd,
          turnCostUsd: updatedTurn.totalCostUsd,
          model: result.model,
          provider: result.provider,
        });

        return {
          result: { responseId, updatedTurn, createdBlocks },
          events,
        };
      }),
  );

  return {
    responseId: persistedResponse.result.responseId,
    updatedTurn: persistedResponse.result.updatedTurn,
    createdBlocks: persistedResponse.result.createdBlocks,
    toolCalls,
    nextBlockSeq: blockSeq,
  };
}

export async function settleCancelledResponse(input: {
  deps: OrchestratorDeps;
  runInput: RunLoopInput;
  thread: Thread;
  currentTurn: Turn;
  treeBudget: TreeBudget;
  turnAccounting: TurnAccounting;
  blockSeq: number;
  allBlocks: Block[];
  result: GenerateResult | undefined;
  requestMessageCount: number;
  predictedCacheState: PrefixCacheState;
}): Promise<Turn> {
  let currentTurn = input.currentTurn;
  if (input.result) {
    const persistedResponse = await persistModelResponse({
      deps: input.deps,
      runInput: input.runInput,
      thread: input.thread,
      currentTurn,
      result: input.result,
      requestMessageCount: input.requestMessageCount,
      predictedCacheState: input.predictedCacheState,
      treeBudget: input.treeBudget,
      turnAccounting: input.turnAccounting,
      blockSeq: input.blockSeq,
      inboxAckIds: [],
    });
    currentTurn = persistedResponse.updatedTurn;
    input.allBlocks.push(...persistedResponse.createdBlocks);
  }
  return currentTurn;
}

export async function persistToolOutcome(input: {
  deps: OrchestratorDeps;
  lease: Lease;
  threadId: ThreadId;
  turn: Turn;
  call: ReturnType<typeof collectToolCalls>[number];
  outcome: { kind: "permission_denied"; reason: string } | { kind: "notes_held" };
  blockSeq: number;
}): Promise<{ block: Block; nextBlockSeq: number }> {
  let blockSeq = input.blockSeq;
  const denied = input.outcome.kind === "permission_denied";
  const result: JsonObject =
    input.outcome.kind === "permission_denied"
      ? { error: "permission_denied", reason: input.outcome.reason }
      : { refusal: "notes_step" };
  const content = denied
    ? jsonContent(result)
    : textContent(
        "Not run: before compaction only Scratch operations execute. This call will not be replayed. Finish this step without tools to start the summary.",
      );
  const extraEvents: OrchestratorEvent[] =
    input.outcome.kind === "permission_denied"
      ? [
          {
            type: "permission.denied",
            toolCallId: input.call.id,
            toolName: input.call.name,
            category: "tool_denied",
            reason: input.outcome.reason,
          },
        ]
      : [];
  const persistedRejection = await input.deps.delivery.storeUnderLease(input.lease, () =>
    persistAndAppendEvents(input.deps, input.threadId, async () => {
      const block = contentForBlockInput({
        turnId: input.turn.id,
        blockType: "tool_result",
        sequence: blockSeq++,
        content: {
          toolCallId: input.call.id,
          content,
          result,
          isError: denied,
        },
        status: "complete",
      });
      return {
        result: localBlockFromEvent(block),
        events: [
          { type: "block.upserted", block },
          ...extraEvents,
          {
            type: "tool.result",
            toolCallId: input.call.id,
            content,
            result,
            isError: denied,
          },
        ],
      };
    }),
  );
  return {
    block: persistedRejection.result,
    nextBlockSeq: blockSeq,
  };
}
