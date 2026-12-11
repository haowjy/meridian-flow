import type { ToolPolicyRefusal } from "@meridian/contracts/agents";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type {
  Block,
  JsonObject,
  JsonValue,
  ModelResponse,
  ModelResponseReceivedRow,
  OrchestratorEvent,
  ToolContentPart,
  Turn,
} from "@meridian/contracts/threads";
import type { GenerateResult } from "@meridian-flow/runtime/gateway";
import { testHook } from "../../../shared/test-hooks.js";
import { type EventSink, emitEvent, unknownToEventPayload } from "../../observability/index.js";
import { isCacheReset, sumThreadUsage } from "../../threads/index.js";
import type { ComputedModelCost } from "../costing/pricing.js";
import { jsonContent } from "../tools/tool-content.js";
import type { ToolCallInput } from "../tools/types.js";
import { contentForBlockInput, localBlockFromEvent } from "./block-helpers.js";
import type { RunLoopDelivery } from "./delivery/runtime-delivery.js";
import { modelResponseTimingFields } from "./model-response-timing.js";
import type { OrchestratorDeps } from "./orchestrator.js";
import { type PersistenceDeps, persistAndAppendEvents } from "./persistence.js";
import type { Lease, RunClaim, ThreadPhase } from "./ports.js";
import type { PrefixCacheState } from "./prefix-cache-state.js";
import type { RunLoopInput } from "./run-turn-port.js";
import { collectToolCalls, contentPartToBlockInput, toJsonValue } from "./streaming.js";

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
  currentTurn: Turn;
  result: GenerateResult;
  requestMessageCount: number;
  requestParams: JsonObject;
  predictedCacheState: PrefixCacheState;
  responseId: string;
  computedCost: ComputedModelCost;
  blockSeq: number;
  inboxAckIds: string[];
  wrappedBuiltin?: (call: ToolCallInput) => ToolCallInput | undefined;
}): Promise<{
  responseId: string;
  updatedTurn: Turn;
  createdBlocks: Block[];
  toolCalls: ReturnType<typeof collectToolCalls>;
  wrappedBuiltins: ReadonlyMap<string, ToolCallInput>;
  nextBlockSeq: number;
}> {
  const { deps, runInput, currentTurn, result, responseId, computedCost } = input;
  let blockSeq = input.blockSeq;
  const responseSeq = currentTurn.responseCount;
  const toolCalls = collectToolCalls(result);
  const wrappedBuiltins = new Map<string, ToolCallInput>();
  if (input.wrappedBuiltin) {
    for (const call of toolCalls) {
      const builtin = input.wrappedBuiltin(call);
      if (builtin) wrappedBuiltins.set(call.id, builtin);
    }
  }
  await testHook("response.beforeStore");
  const persistedResponse = await deps.delivery.ackWithResponse(
    runInput.lease,
    input.inboxAckIds,
    currentTurn,
    () =>
      persistAndAppendEvents(deps, runInput.threadId, async () => {
        const costUsd = computedCost.costUsd;
        const [cacheResetContext, existingResponses] = await Promise.all([
          deps.repos.modelResponses.cacheResetContext(runInput.threadId),
          deps.repos.modelResponses.listByThread(runInput.threadId),
        ]);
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
          requestParams: input.requestParams,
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
            part.type === "tool_use" ? wrappedBuiltins.get(part.toolCallId)?.name : undefined,
          );
          if (blockInput) {
            const block = contentForBlockInput(blockInput);
            createdBlocks.push(localBlockFromEvent(block));
            events.push({ type: "block.upserted", block });
          }
        }

        const threadUsage = sumThreadUsage([...existingResponses, response]);
        const clientResponse: ModelResponse = {
          id: response.id,
          turnId: response.turnId,
          sequence: response.sequence,
          provider: response.provider,
          model: response.model,
          inputTokens: response.inputTokens ?? 0,
          outputTokens: response.outputTokens ?? 0,
          reasoningTokens: response.reasoningTokens ?? null,
          cacheReadTokens: response.cacheReadTokens ?? null,
          cacheWriteTokens: response.cacheWriteTokens ?? null,
          cacheReset: response.cacheReset ?? false,
          costUsd: response.costUsd ?? null,
          millicredits: response.millicredits ?? null,
          priceSource: response.priceSource,
          finishReason: response.finishReason ?? null,
          latencyMs: response.latencyMs ?? null,
          requestMessageCount: response.requestMessageCount,
          requestStartedAt: response.requestStartedAt ?? null,
          timeToFirstTokenMs: response.timeToFirstTokenMs ?? null,
          generationMs: response.generationMs ?? null,
          predictedCacheState: response.predictedCacheState,
          predictedCacheReason: response.predictedCacheReason,
          createdAt: response.requestStartedAt ?? new Date().toISOString(),
        };
        events.push({
          type: "usage",
          response: clientResponse,
          threadUsage,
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
    wrappedBuiltins,
    nextBlockSeq: blockSeq,
  };
}

export async function settleCancelledResponse(input: {
  deps: OrchestratorDeps;
  runInput: RunLoopInput;
  currentTurn: Turn;
  responseId: string;
  computedCost: ComputedModelCost;
  blockSeq: number;
  allBlocks: Block[];
  result: GenerateResult;
  requestMessageCount: number;
  requestParams: JsonObject;
  predictedCacheState: PrefixCacheState;
}): Promise<Turn> {
  const persistedResponse = await persistModelResponse({
    deps: input.deps,
    runInput: input.runInput,
    currentTurn: input.currentTurn,
    result: input.result,
    requestMessageCount: input.requestMessageCount,
    requestParams: input.requestParams,
    predictedCacheState: input.predictedCacheState,
    responseId: input.responseId,
    computedCost: input.computedCost,
    blockSeq: input.blockSeq,
    inboxAckIds: [],
  });
  input.allBlocks.push(...persistedResponse.createdBlocks);
  return persistedResponse.updatedTurn;
}

export async function publishLeasePhase(
  deps: { runClaim: Pick<RunClaim, "publish">; eventSink?: EventSink },
  lease: Lease,
  phase: ThreadPhase,
): Promise<void> {
  try {
    await deps.runClaim.publish(lease, phase);
  } catch (error) {
    if (deps.eventSink) {
      emitEvent(deps.eventSink, {
        level: "warn",
        source: "runtime.run-lease",
        name: "lease.publish_failed",
        correlation: { threadId: lease.threadId, runId: lease.executionId },
        payload: unknownToEventPayload(error),
      });
    }
  }
}

export async function persistToolResult(input: {
  deps: PersistenceDeps;
  delivery?: Pick<RunLoopDelivery, "storeUnderLease">;
  lease?: Lease;
  threadId: ThreadId;
  turnId: TurnId;
  sequence: number;
  blockId?: string;
  toolCallId: string;
  content: ToolContentPart[];
  result?: JsonValue;
  isError?: boolean;
  metadata?: JsonObject;
  extraEvents?: readonly OrchestratorEvent[];
  afterEvents?: () => Promise<void>;
}): Promise<{ block: Block; nextSequence: number }> {
  const persist = () =>
    persistAndAppendEvents(
      input.deps,
      input.threadId,
      async () => {
        const block = contentForBlockInput({
          ...(input.blockId ? { id: input.blockId } : {}),
          turnId: input.turnId,
          blockType: "tool_result",
          sequence: input.sequence,
          content: {
            toolCallId: input.toolCallId,
            content: input.content,
            ...(input.result !== undefined ? { result: input.result } : {}),
            ...(input.isError !== undefined ? { isError: input.isError } : {}),
            ...(input.metadata ? { metadata: input.metadata } : {}),
          },
          status: "complete",
        });
        return {
          result: localBlockFromEvent(block),
          events: [
            { type: "block.upserted", block },
            ...(input.extraEvents ?? []),
            {
              type: "tool.result",
              toolCallId: input.toolCallId,
              content: input.content,
              result: input.result,
              isError: input.isError,
              ...(input.metadata ? { metadata: input.metadata } : {}),
            },
          ],
        };
      },
      input.afterEvents ? { afterEvents: input.afterEvents } : undefined,
    );
  const persisted =
    input.delivery && input.lease
      ? await input.delivery.storeUnderLease(input.lease, persist)
      : await persist();
  return {
    block: persisted.result,
    nextSequence: input.sequence + 1,
  };
}

export async function persistToolOutcome(input: {
  deps: OrchestratorDeps;
  lease: Lease;
  threadId: ThreadId;
  turn: Turn;
  call: ReturnType<typeof collectToolCalls>[number];
  outcome: { kind: "permission_denied"; reason: string; refusal: ToolPolicyRefusal };
  blockSeq: number;
}): Promise<{ block: Block; nextBlockSeq: number }> {
  const modelResult = { error: "permission_denied", reason: input.outcome.reason };
  const result: JsonObject = { ...modelResult, refusal: input.outcome.refusal };
  const content = jsonContent(modelResult);
  const persisted = await persistToolResult({
    deps: input.deps,
    delivery: input.deps.delivery,
    lease: input.lease,
    threadId: input.threadId,
    turnId: input.turn.id,
    sequence: input.blockSeq,
    toolCallId: input.call.id,
    content,
    result,
    isError: true,
    extraEvents: [
      {
        type: "permission.denied",
        toolCallId: input.call.id,
        toolName: input.call.name,
        category: "tool_denied",
        reason: input.outcome.reason,
      },
    ],
  });
  return {
    block: persisted.block,
    nextBlockSeq: persisted.nextSequence,
  };
}
