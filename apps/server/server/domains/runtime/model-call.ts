import { meridianErrorFromSystem } from "@meridian/contracts/errors";
import type { ThreadId, TurnId, Usage } from "@meridian/contracts/runtime";
import type {
  Gateway,
  GenerateRequest,
  GenerateResult,
  ModelInfo,
  StreamEvent,
} from "@meridian-flow/runtime/gateway";
import {
  type ComputedModelCost,
  type CostMargin,
  computeModelCost,
  estimateModelMillicredits,
  type ModelTokenRateSource,
  type PriceSchedule,
} from "./costing/pricing.js";
import { estimateRequestTokens } from "./loop/compaction/estimate.js";

export type ModelDiscovery = Pick<Gateway, "getDefaultModel" | "listModels">;

export interface ModelCallOwner {
  userId: string;
  rootThreadId: string;
  threadId: ThreadId;
  turnId: TurnId;
}

export interface ModelCallCredits {
  canStartTurn(userId: string): Promise<boolean>;
  reserve(
    owner: ModelCallOwner & { usageEventId: string },
    estimate: bigint,
    signal?: AbortSignal,
  ): Promise<((millicredits: string) => Promise<void>) | null>;
}

export const creditsExhaustedError = () =>
  meridianErrorFromSystem(
    "credits_exhausted",
    "Your credits are used up; add credits before starting another model call",
  );

interface ModelCallDeps {
  gateway: Pick<Gateway, "stream">;
  resolveModel(id: string | undefined): { model: ModelInfo; writer: PriceSchedule } | undefined;
  credits: ModelCallCredits;
  rateSource: ModelTokenRateSource;
  margin: CostMargin;
}

export function createModelCall(deps: ModelCallDeps) {
  return async (input: {
    owner: ModelCallOwner;
    request: GenerateRequest;
    responseId: string;
    beforeDispatch?: () => Promise<void>;
    observe?: (event: StreamEvent) => Promise<void>;
  }) => {
    const { request } = input;
    const route = deps.resolveModel(request.model);
    if (!route) {
      return {
        kind: "unavailable",
        error: {
          type: "error",
          code: "invalid_request",
          message: `Unknown model: ${request.model ?? "(default)"}`,
          retryable: false,
        },
      } as const;
    }
    const { model, writer } = route;
    const inputTokens =
      Math.min(
        estimateRequestTokens({ request, baseline: null, tokenizer: model.tokenizer }),
        model.contextWindow,
      ) + 1024;
    const estimate = estimateModelMillicredits(
      writer,
      inputTokens,
      model.maxOutputTokens,
      deps.margin,
    );
    const settle = await deps.credits.reserve(
      { ...input.owner, usageEventId: input.responseId },
      estimate,
      request.signal,
    );
    if (!settle) return { kind: "credits_exhausted" } as const;

    let provider = model.provider;
    let modelId = model.id;
    let usage: Usage | undefined;
    let result: GenerateResult | undefined;
    let error: Extract<StreamEvent, { type: "error" }> | undefined;
    let cost: ComputedModelCost | undefined;
    let failure: { cause: unknown } | undefined;
    try {
      await input.beforeDispatch?.();
      request.signal?.throwIfAborted();
      try {
        for await (const event of deps.gateway.stream(request)) {
          if (event.type === "start") ({ provider, model: modelId } = event);
          if (event.type === "usage") usage = event.usage;
          if (event.type === "end") result = event.result;
          if (event.type === "error") {
            result = event.result;
            error = event;
          }
          await input.observe?.(event);
        }
      } catch (cause) {
        failure = { cause };
      }
      if (result) ({ provider, model: modelId } = result);
      if (result && !result.meteringStatus) usage = result.usage;
      cost = computeModelCost({
        provider,
        model: modelId,
        usage: usage ?? { inputTokens: 0, outputTokens: 0 },
        meteringStatus: usage ? undefined : "missing_usage",
        rateSource: deps.rateSource,
        margin: deps.margin,
      });
      return {
        kind: "dispatched",
        responseId: input.responseId,
        result,
        error,
        failure,
        provider,
        model: modelId,
        usage: usage ?? { inputTokens: 0, outputTokens: 0 },
        cost,
      } as const;
    } finally {
      await settle(cost?.millicredits ?? "0");
    }
  };
}

export type ModelCall = ReturnType<typeof createModelCall>;
