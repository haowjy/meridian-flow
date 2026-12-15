import type { UserId } from "@meridian/contracts";
import { meridianErrorFromSystem } from "@meridian/contracts/errors";
import type {
  AiProviderId,
  ProviderCredentialId,
  ProviderCredentialStatus,
} from "@meridian/contracts/providers";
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
import { gatewayProviderForByo, isModelUsableForWriter } from "../../shared/model-availability.js";
import type { ModelUsageOwner } from "../../shared/usage-owner.js";
import {
  classifyByoError,
  type ProviderCredentialsService,
  type ProviderErrorSummary,
  providerDisplayName,
  sanitizeByoError,
} from "../providers/index.js";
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

export type ModelCallByoFunding = {
  readonly kind: "byo";
  readonly provider: AiProviderId;
  readonly credentialId: ProviderCredentialId;
};

export type ModelCallFunding = "writer_credits" | "flow_sponsored" | ModelCallByoFunding;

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
  openrouterGateway?: Pick<Gateway, "stream">;
  resolveModel(id: string | undefined): { model: ModelInfo; writer: PriceSchedule } | undefined;
  flowBackedProviders: ReadonlySet<string>;
  providerCredentials: Pick<ProviderCredentialsService, "decryptApiKey" | "markStatusIfVersion">;
  credits: ModelCallCredits;
  rateSource: ModelTokenRateSource;
  margin: CostMargin;
}

export type ModelCallDispatched =
  | {
      readonly kind: "dispatched";
      readonly result: undefined;
      readonly error: Extract<StreamEvent, { type: "error" }> | undefined;
      readonly cost: undefined;
      readonly credentialVersion?: number;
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
      readonly credentialVersion?: number;
    };

export type ModelCallCreditsExhausted = { readonly kind: "credits_exhausted" };

export type ModelCallByoFailure = {
  readonly kind:
    | "byo_unavailable"
    | "byo_auth_failed"
    | "byo_credits_exhausted"
    | "byo_limit_reached";
  readonly responseId: string;
  readonly provider: string;
  readonly model: string;
  readonly message: string;
  readonly providerError?: ProviderErrorSummary;
  readonly credentialVersion?: number;
  readonly result?: GenerateResult;
  readonly cost?: ComputedModelCost;
};

export type ModelCallOutcome<F extends ModelCallFunding = ModelCallFunding> =
  | ModelCallDispatched
  | ([Extract<F, "writer_credits">] extends [never] ? never : ModelCallCreditsExhausted)
  | ([Extract<F, ModelCallByoFunding>] extends [never] ? never : ModelCallByoFailure);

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
    const isByo = typeof funding === "object";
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
      return { kind: "dispatched", error, result: undefined, cost: undefined } as const;
    }

    // Refuse dispatching Flow-funded calls to a provider registered without Flow credentials (BYO-only).
    if (!isByo && !isModelUsableForWriter(model, deps.flowBackedProviders)) {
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

    const userId = input.owner.userId as UserId;
    let dispatchGateway = deps.gateway;
    let dispatchRequest = request;
    let byoCredential: {
      provider: AiProviderId;
      id: ProviderCredentialId;
      version: number;
      status: ProviderCredentialStatus;
    } | null = null;

    if (isByo) {
      const byoProvider = funding.provider;
      const providerLabel = providerDisplayName(byoProvider);
      if (byoProvider === "openrouter") {
        if (!deps.openrouterGateway) {
          return {
            kind: "byo_unavailable",
            responseId: input.responseId,
            provider: "openrouter",
            model: model.id,
            message: "Your OpenRouter API key isn't available for this model.",
          } as ModelCallOutcome<F>;
        }
        const decrypted = funding.credentialId
          ? await deps.providerCredentials.decryptApiKey(userId, "openrouter", funding.credentialId)
          : null;
        if (!decrypted) {
          return {
            kind: "byo_unavailable",
            responseId: input.responseId,
            provider: "openrouter",
            model: model.id,
            message: "Your OpenRouter API key isn't available for this model.",
          } as ModelCallOutcome<F>;
        }
        byoCredential = {
          provider: "openrouter",
          id: funding.credentialId,
          version: decrypted.version,
          status: decrypted.status,
        };
        dispatchGateway = deps.openrouterGateway;
        dispatchRequest = { ...request, auth: { openrouter: { apiKey: decrypted.apiKey } } };
      } else {
        const expectedGatewayProvider = gatewayProviderForByo(byoProvider);
        if (model.provider !== expectedGatewayProvider) {
          return {
            kind: "byo_unavailable",
            responseId: input.responseId,
            provider: model.provider,
            model: model.id,
            message: `Your ${providerLabel} API key isn't available for this model.`,
          } as ModelCallOutcome<F>;
        }
        // Decrypt writer key strictly at exec time on a shallow copy; caller's request stays secret-free.
        const decrypted = funding.credentialId
          ? await deps.providerCredentials.decryptApiKey(userId, byoProvider, funding.credentialId)
          : null;
        if (!decrypted) {
          return {
            kind: "byo_unavailable",
            responseId: input.responseId,
            provider: model.provider,
            model: model.id,
            message: `Your ${providerLabel} API key isn't available for this model.`,
          } as ModelCallOutcome<F>;
        }
        byoCredential = {
          provider: byoProvider,
          id: funding.credentialId,
          version: decrypted.version,
          status: decrypted.status,
        };
        dispatchRequest = {
          ...request,
          auth: { [model.provider]: { apiKey: decrypted.apiKey } },
        };
      }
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

    let result: GenerateResult | undefined;
    let error: Extract<StreamEvent, { type: "error" }> | undefined;
    let cost: ComputedModelCost | undefined;
    try {
      await input.beforeDispatch?.();
      request.signal?.throwIfAborted();
      for await (const event of dispatchGateway.stream(dispatchRequest)) {
        if (event.type === "end") result = event.result;
        if (event.type === "error") {
          result = event.result;
          error = event;
        }
        await input.observe?.(event);
      }
    } finally {
      try {
        // A call that ends without a result is charged nothing and leaves no row: the gateway
        // attaches a result whenever the provider streamed output or reported usage.
        if (result) {
          const { provider, model: modelId, content } = result;
          const streamedOutputTokens = () => estimateOutputTokens(content, model.tokenizer);
          let usage = result.usage;
          let meteringStatus: UsageMeteringStatus | undefined;
          if (result.meteringStatus === "missing_usage") {
            usage = {
              inputTokens: getEstimatedInputTokens(),
              outputTokens: streamedOutputTokens(),
            };
            meteringStatus = "estimated";
          } else if (result.outputUsageIncomplete) {
            usage = {
              ...usage,
              outputTokens: Math.max(usage.outputTokens, streamedOutputTokens()),
            };
            meteringStatus = "estimated_output";
          }
          result = { ...result, usage };
          if (isByo) {
            cost = byoModelCost({
              provider: byoCredential?.provider === "openrouter" ? model.provider : provider,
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

    if (isByo && byoCredential && !request.signal?.aborted) {
      if (error) {
        if (error.code !== "context_overflow") {
          const classified = classifyByoError(byoCredential.provider, error);
          if (classified) {
            if (classified.nextStatus) {
              await deps.providerCredentials
                .markStatusIfVersion(
                  userId,
                  byoCredential.id,
                  byoCredential.version,
                  classified.nextStatus.status,
                  classified.nextStatus.reason,
                )
                .catch(() => {});
            }
            return {
              kind: classified.kind,
              responseId: input.responseId,
              provider: result?.provider ?? model.provider,
              model: result?.model ?? model.id,
              message: classified.message,
              ...(classified.providerError ? { providerError: classified.providerError } : {}),
              credentialVersion: byoCredential.version,
              ...(result && cost ? { result, cost } : {}),
            } as ModelCallOutcome<F>;
          }
          error = sanitizeByoError(byoCredential.provider, error);
        }
      } else if (result && result.finishReason !== "error" && byoCredential.status !== "accepted") {
        await deps.providerCredentials
          .markStatusIfVersion(userId, byoCredential.id, byoCredential.version, "accepted", null)
          .catch(() => {});
      }
    }

    const versionField = byoCredential ? { credentialVersion: byoCredential.version } : {};
    return result && cost
      ? ({
          kind: "dispatched",
          responseId: input.responseId,
          result,
          error,
          provider: result.provider,
          model: result.model,
          usage: result.usage,
          cost,
          ...versionField,
        } as const)
      : ({
          kind: "dispatched",
          error,
          result: undefined,
          cost: undefined,
          ...versionField,
        } as const);
  };
}
