import { meridianErrorFromSystem } from "@meridian/contracts/errors";
import type { Usage } from "@meridian/contracts/runtime";
import {
  estimateOutputTokens,
  estimateRequestTokens,
  type Gateway,
  type GenerateRequest,
  type GenerateResult,
  type ModelInfo,
  type StreamEvent,
} from "@meridian-flow/runtime/gateway";
import type { ModelUsageOwner } from "../../shared/usage-owner.js";
import {
  type CostMargin,
  computeModelCost,
  estimateModelMillicredits,
  type ModelTokenRateSource,
  type PriceSchedule,
  type UsageMeteringStatus,
} from "./costing/pricing.js";

export type ModelDiscovery = Pick<Gateway, "getDefaultModel" | "listModels">;

export interface ModelCallCredits {
  reserve(
    owner: ModelUsageOwner & { usageEventId: string },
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
    owner: ModelUsageOwner;
    request: GenerateRequest;
    responseId: string;
    beforeDispatch?: () => Promise<void>;
    observe?: (event: StreamEvent) => Promise<void>;
  }) => {
    const { request } = input;
    const route = deps.resolveModel(request.model);
    if (!route) {
      const error: Extract<StreamEvent, { type: "error" }> = {
        type: "error",
        code: "invalid_request",
        message: `Unknown model: ${request.model ?? "(default)"}`,
        retryable: false,
      };
      await input.observe?.(error);
      return { kind: "dispatched", error, result: undefined, cost: undefined } as const;
    }
    const { model, writer } = route;
    const estimatedInputTokens = estimateRequestTokens({
      request,
      baseline: null,
      tokenizer: model.tokenizer,
    });
    const holdInputTokens = Math.min(estimatedInputTokens, model.contextWindow) + 1024;
    const estimate = estimateModelMillicredits(
      writer,
      holdInputTokens,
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
    let cost: ReturnType<typeof computeModelCost> | undefined;
    try {
      await input.beforeDispatch?.();
      request.signal?.throwIfAborted();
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
    } finally {
      try {
        if (result) ({ provider, model: modelId } = result);
        let meteringStatus: UsageMeteringStatus | undefined;
        if (result) {
          if (result.meteringStatus === "missing_usage") {
            const estimatedUsage: Usage = {
              inputTokens: estimatedInputTokens,
              outputTokens: estimateOutputTokens(result.content, model.tokenizer),
            };
            usage = estimatedUsage;
            result = { ...result, usage: estimatedUsage };
            meteringStatus = "estimated";
          } else if (result.outputUsageIncomplete) {
            const estimatedOutput = Math.max(
              result.usage.outputTokens,
              estimateOutputTokens(result.content, model.tokenizer),
            );
            const estimatedUsage: Usage = { ...result.usage, outputTokens: estimatedOutput };
            usage = estimatedUsage;
            result = { ...result, usage: estimatedUsage };
            meteringStatus = "estimated_output";
          } else {
            usage = result.usage;
          }
        } else if (!usage) {
          meteringStatus = "missing_usage";
        }
        cost = computeModelCost({
          provider,
          model: modelId,
          usage: usage ?? { inputTokens: 0, outputTokens: 0 },
          meteringStatus,
          rateSource: deps.rateSource,
          margin: deps.margin,
        });
      } finally {
        await settle(cost?.millicredits ?? "0");
      }
    }
    return {
      kind: "dispatched",
      responseId: input.responseId,
      result,
      error,
      provider,
      model: modelId,
      usage: usage ?? { inputTokens: 0, outputTokens: 0 },
      cost,
    } as const;
  };
}

export type ModelCall = ReturnType<typeof createModelCall>;
