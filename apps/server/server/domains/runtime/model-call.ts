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
import { isModelUsableForWriter } from "../../shared/model-availability.js";
import type { ModelUsageOwner } from "../../shared/usage-owner.js";
import {
  byoModelCost,
  type ComputedModelCost,
  type CostMargin,
  computeModelCost,
  estimateModelMillicredits,
  type ModelTokenRateSource,
  type PriceSchedule,
  type UsageMeteringStatus,
} from "./costing/pricing.js";

export type ModelCallFunding = "writer_credits" | "byo" | "flow_sponsored";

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
  flowBackedProviders?: ReadonlySet<string>;
  credits: ModelCallCredits;
  rateSource: ModelTokenRateSource;
  margin: CostMargin;
}

function hasNonEmptyByoCredential(request: GenerateRequest, provider: string): boolean {
  const credential = request.auth?.[provider];
  if (!credential) return false;
  if ("apiKey" in credential) return credential.apiKey.trim().length > 0;
  return typeof credential.accessToken === "function";
}

export type ModelCallDispatched =
  | {
      readonly kind: "dispatched";
      readonly error: Extract<StreamEvent, { type: "error" }>;
      readonly result: undefined;
      readonly cost: undefined;
    }
  | {
      readonly kind: "dispatched";
      readonly responseId: string;
      readonly result: undefined;
      readonly error: Extract<StreamEvent, { type: "error" }> | undefined;
      readonly provider: string;
      readonly model: string;
      readonly usage: Usage;
      readonly cost: ComputedModelCost | undefined;
    }
  | {
      readonly kind: "dispatched";
      readonly responseId: string;
      readonly result: GenerateResult;
      readonly error: Extract<StreamEvent, { type: "error" }> | undefined;
      readonly provider: string;
      readonly model: string;
      readonly usage: Usage;
      readonly cost: ComputedModelCost;
    };

export type ModelCallCreditsExhausted = { readonly kind: "credits_exhausted" };

export type ModelCallByoUnavailable = {
  readonly kind: "byo_unavailable";
  readonly responseId: string;
  readonly provider: string;
  readonly model: string;
  readonly message: string;
};

export type ModelCallOutcome<F extends ModelCallFunding = ModelCallFunding> =
  | ModelCallDispatched
  | ([Extract<F, "writer_credits">] extends [never] ? never : ModelCallCreditsExhausted)
  | ([Extract<F, "byo">] extends [never] ? never : ModelCallByoUnavailable);

export interface ModelCallInput<F extends ModelCallFunding = ModelCallFunding> {
  owner: ModelUsageOwner;
  request: GenerateRequest;
  responseId: string;
  funding: F;
  beforeDispatch?: () => Promise<void>;
  observe?: (event: StreamEvent) => Promise<void>;
}

export type ModelCall = <F extends ModelCallFunding>(
  input: ModelCallInput<F>,
) => Promise<ModelCallOutcome<F>>;

export function createModelCall(deps: ModelCallDeps): ModelCall {
  return async <F extends ModelCallFunding>(
    input: ModelCallInput<F>,
  ): Promise<ModelCallOutcome<F>> => {
    const { request, funding } = input;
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
    async function refuseBeforeDispatch(
      code: Extract<StreamEvent, { type: "error" }>["code"],
      message: string,
    ) {
      const error: Extract<StreamEvent, { type: "error" }> = {
        type: "error",
        code,
        message,
        retryable: false,
      };
      await input.observe?.(error);
      return {
        kind: "dispatched",
        responseId: input.responseId,
        error,
        result: undefined,
        provider: model.provider,
        model: model.id,
        usage: { inputTokens: 0, outputTokens: 0 },
        cost: undefined,
      } as const;
    }

    // Refuse dispatching Flow-funded calls to a provider registered without Flow credentials (BYO-only).
    if (
      funding !== "byo" &&
      deps.flowBackedProviders &&
      !isModelUsableForWriter(model, deps.flowBackedProviders)
    ) {
      return refuseBeforeDispatch(
        "invalid_request",
        `The model ${model.id} isn't available without your own API key.`,
      );
    }

    // Flow-sponsored maintenance (compaction, handoff) on a BYO turn must never dispatch to Anthropic on Flow's key.
    if (funding === "flow_sponsored" && model.provider === "anthropic") {
      return refuseBeforeDispatch(
        "invalid_request",
        "Flow-sponsored maintenance cannot dispatch to Anthropic.",
      );
    }

    // Guard against @meridian-flow/runtime/gateway's clientForRequest falling back to Flow's
    // own provider client when request.auth[provider] is missing or has an empty apiKey.
    if (
      funding === "byo" &&
      (model.provider !== "anthropic" || !hasNonEmptyByoCredential(request, model.provider))
    ) {
      return {
        kind: "byo_unavailable",
        responseId: input.responseId,
        provider: model.provider,
        model: model.id,
        message: "Your Anthropic API key isn't available for this model.",
      } as ModelCallOutcome<F>;
    }

    let cachedEstimatedInputTokens: number | undefined;
    const getEstimatedInputTokens = () =>
      (cachedEstimatedInputTokens ??= Math.min(
        estimateRequestTokens({ request, baseline: null, tokenizer: model.tokenizer }),
        model.contextWindow,
      ));

    let settle: ((millicredits: string) => Promise<void>) | null = null;
    if (funding === "writer_credits") {
      const estimate = estimateModelMillicredits(
        writer,
        getEstimatedInputTokens() + 1024,
        model.maxOutputTokens,
        deps.margin,
      );
      settle = await deps.credits.reserve(
        { ...input.owner, usageEventId: input.responseId },
        estimate,
        request.signal,
      );
      if (!settle) return { kind: "credits_exhausted" } as ModelCallOutcome<F>;
    }

    let provider = model.provider;
    let modelId = model.id;
    let usage: Usage | undefined;
    let result: GenerateResult | undefined;
    let error: Extract<StreamEvent, { type: "error" }> | undefined;
    let cost: ComputedModelCost | undefined;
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
        let meteringStatus: UsageMeteringStatus | undefined;
        if (result) {
          ({ provider, model: modelId } = result);
          const { content } = result;
          const streamedOutputTokens = () => estimateOutputTokens(content, model.tokenizer);
          if (result.meteringStatus === "missing_usage") {
            usage = {
              inputTokens: getEstimatedInputTokens(),
              outputTokens: streamedOutputTokens(),
            };
            meteringStatus = "estimated";
          } else if (result.outputUsageIncomplete) {
            usage = {
              ...result.usage,
              outputTokens: Math.max(result.usage.outputTokens, streamedOutputTokens()),
            };
            meteringStatus = "estimated_output";
          } else {
            usage = result.usage;
          }
          result = { ...result, usage };
        }
        if (usage) {
          if (funding === "byo") {
            cost = byoModelCost({
              provider,
              model: modelId,
              usage,
              meteringStatus,
              rateSource: deps.rateSource,
            });
          } else {
            const base = computeModelCost({
              provider,
              model: modelId,
              usage,
              meteringStatus,
              rateSource: deps.rateSource,
              margin: deps.margin,
            });
            cost =
              funding === "flow_sponsored"
                ? {
                    ...base,
                    millicredits: "0",
                    pricingSnapshot: { ...base.pricingSnapshot, billing: "flow_sponsored" },
                  }
                : base;
          }
        }
      } finally {
        if (settle) await settle(cost?.millicredits ?? "0");
      }
    }
    return result && cost
      ? ({
          kind: "dispatched",
          responseId: input.responseId,
          result,
          error,
          provider,
          model: modelId,
          usage: result.usage,
          cost,
        } as const)
      : ({
          kind: "dispatched",
          responseId: input.responseId,
          result: undefined,
          error,
          provider,
          model: modelId,
          usage: usage ?? { inputTokens: 0, outputTokens: 0 },
          cost,
        } as const);
  };
}
