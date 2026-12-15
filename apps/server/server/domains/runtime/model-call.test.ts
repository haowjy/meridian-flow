import type { ProviderCredentialId } from "@meridian/contracts/providers";
import type { GenerateRequest, ModelInfo, StreamEvent } from "@meridian-flow/runtime/gateway";
import { describe, expect, it } from "vitest";
import { createLayeredTokenRateSource } from "./costing/pricing.js";
import { createModelCall } from "./model-call.js";

const ANTHROPIC_MODEL: ModelInfo = {
  id: "claude-sonnet-4-5",
  provider: "anthropic",
  wire: "anthropic",
  displayName: "sonnet",
  tokenizer: "anthropic",
  contextWindow: 200_000,
  maxOutputTokens: 8_192,
  reasoning: { efforts: [] },
  inputModalities: ["text"],
  promptCache: { kind: "explicit", shortTtlSeconds: 300, longTtlSeconds: 3600 },
};

const OPENAI_MODEL: ModelInfo = {
  ...ANTHROPIC_MODEL,
  id: "gpt-5",
  provider: "openai",
  wire: "openai",
  displayName: "gpt-5",
};

const RATE_SOURCE = createLayeredTokenRateSource({
  pinnedRates: [
    {
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      writer: { input: 9, output: 45, cache_read: 0.9, cache_write: 11.25, cache_write_long: 18 },
      writerSource: "Flow writer price (model-catalog.json)",
      providerCost: {
        host: "anthropic",
        hostModel: "claude-sonnet-4-5",
        schedule: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75, cache_write_long: 6 },
        source: "models.dev anthropic/claude-sonnet-4-5",
      },
    },
    {
      provider: "openai",
      model: "gpt-5",
      writer: { input: 2, output: 8 },
      writerSource: "Flow writer price (model-catalog.json)",
    },
  ],
});

const OWNER = {
  userId: "00000000-0000-0000-0000-000000000001" as never,
  projectId: "00000000-0000-0000-0000-000000000002" as never,
  rootThreadId: "00000000-0000-0000-0000-000000000003" as never,
  threadId: "00000000-0000-0000-0000-000000000003" as never,
  turnId: "00000000-0000-0000-0000-000000000004" as never,
};

const CREDENTIAL_ID = "00000000-0000-0000-0000-000000000099" as ProviderCredentialId;

function makeHarness(
  model: ModelInfo,
  decrypted: { apiKey: string; version: number; status: "accepted" | "unchecked" } | null = null,
) {
  let dispatchedRequest: GenerateRequest | undefined;
  let creditReserved = false;
  const gateway = {
    async *stream(request: GenerateRequest): AsyncIterable<StreamEvent> {
      dispatchedRequest = request;
      yield { type: "start", model: model.id, provider: model.provider };
      yield { type: "usage", usage: { inputTokens: 1_000_000, outputTokens: 100_000 } };
      yield {
        type: "end",
        result: {
          provider: model.provider,
          model: model.id,
          content: [{ type: "text", text: "ok" }],
          toolCalls: [],
          finishReason: "end_turn",
          usage: { inputTokens: 1_000_000, outputTokens: 100_000 },
        },
      };
    },
  };
  const modelCall = createModelCall({
    gateway,
    openrouterGateway: gateway,
    resolveModel: () => ({ model, writer: { input: 3, output: 15 } }),
    flowBackedProviders: new Set(["anthropic", "openai"]),
    providerCredentials: {
      decryptApiKey: async () => decrypted,
      markStatusIfVersion: async () => true,
    },
    credits: {
      async reserve() {
        creditReserved = true;
        return async () => {};
      },
    },
    rateSource: RATE_SOURCE,
    margin: { numerator: 13n, denominator: 10n },
  });
  return {
    modelCall,
    dispatchedRequest: () => dispatchedRequest,
    wasGatewayDispatched: () => dispatchedRequest !== undefined,
    wasCreditReserved: () => creditReserved,
  };
}

describe("createModelCall BYO funding guard", () => {
  it("fails before gateway dispatch when funding=byo credential is missing", async () => {
    const h = makeHarness(ANTHROPIC_MODEL, null);
    const observed: StreamEvent[] = [];
    const outcome = await h.modelCall({
      owner: OWNER,
      responseId: "resp-1",
      funding: { kind: "byo", provider: "anthropic", credentialId: CREDENTIAL_ID },
      request: {
        model: ANTHROPIC_MODEL.id,
        promptCacheRetention: "none",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      },
      observe: async (event) => {
        observed.push(event);
      },
    });

    expect(outcome.kind).toBe("byo_unavailable");
    expect(observed).toHaveLength(0);
    expect(h.wasGatewayDispatched()).toBe(false);
    expect(h.wasCreditReserved()).toBe(false);
  });

  it("refuses funding=byo when direct provider key does not match resolved model provider", async () => {
    const h = makeHarness(OPENAI_MODEL, {
      apiKey: "sk-ant-valid-key",
      version: 1,
      status: "accepted",
    });
    const outcome = await h.modelCall({
      owner: OWNER,
      responseId: "resp-2",
      funding: { kind: "byo", provider: "anthropic", credentialId: CREDENTIAL_ID },
      request: {
        model: OPENAI_MODEL.id,
        promptCacheRetention: "none",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      },
    });

    expect(outcome.kind).toBe("byo_unavailable");
    expect(h.wasGatewayDispatched()).toBe(false);
    expect(h.wasCreditReserved()).toBe(false);
  });

  it("dispatches funding=byo with decrypted key without mutating caller request, skips Flow credits, and records list price", async () => {
    const h = makeHarness(ANTHROPIC_MODEL, {
      apiKey: "sk-ant-valid-key",
      version: 2,
      status: "accepted",
    });
    const callerRequest: GenerateRequest = {
      model: ANTHROPIC_MODEL.id,
      promptCacheRetention: "none",
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    };
    const outcome = await h.modelCall({
      owner: OWNER,
      responseId: "resp-3",
      funding: { kind: "byo", provider: "anthropic", credentialId: CREDENTIAL_ID },
      request: callerRequest,
    });

    expect(outcome.kind).toBe("dispatched");
    if (outcome.kind !== "dispatched") throw new Error("unreachable");
    expect(outcome.error).toBeUndefined();
    expect(outcome.credentialVersion).toBe(2);
    expect(h.wasGatewayDispatched()).toBe(true);
    expect(h.dispatchedRequest()?.auth).toEqual({ anthropic: { apiKey: "sk-ant-valid-key" } });
    expect(callerRequest.auth).toBeUndefined();
    expect(h.wasCreditReserved()).toBe(false);
    // 1M input @ $3 + 0.1M output @ $15 = $4.50 provider list price (NOT writer's $9/$45), $0 Flow millicredits
    expect(outcome.cost?.costUsd).toBe("4.500000");
    expect(outcome.cost?.millicredits).toBe("0");
    expect(outcome.cost?.pricingSnapshot).toMatchObject({
      billing: "byo",
      authMode: "api_key",
      estimatedListPriceUsd: "4.500000",
      source: "models.dev anthropic/claude-sonnet-4-5",
    });
  });

  it("skips Flow credits for flow_sponsored compaction", async () => {
    const h = makeHarness(OPENAI_MODEL);
    const outcome = await h.modelCall({
      owner: OWNER,
      responseId: "resp-4",
      funding: "flow_sponsored",
      request: {
        model: OPENAI_MODEL.id,
        promptCacheRetention: "none",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      },
    });

    expect(outcome.kind).toBe("dispatched");
    if (outcome.kind !== "dispatched") throw new Error("unreachable");
    expect(h.wasGatewayDispatched()).toBe(true);
    expect(h.wasCreditReserved()).toBe(false);
    expect(outcome.cost?.millicredits).toBe("0");
    expect(outcome.cost?.pricingSnapshot).toMatchObject({ billing: "flow_sponsored" });
  });

  it("refuses flow_sponsored dispatch to Anthropic before gateway or credit reservation", async () => {
    const h = makeHarness(ANTHROPIC_MODEL);
    const outcome = await h.modelCall({
      owner: OWNER,
      responseId: "resp-5",
      funding: "flow_sponsored",
      request: {
        model: ANTHROPIC_MODEL.id,
        promptCacheRetention: "none",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      },
    });

    expect(outcome.kind).toBe("dispatched");
    if (outcome.kind !== "dispatched") throw new Error("unreachable");
    expect(outcome.error?.code).toBe("invalid_request");
    expect(h.wasGatewayDispatched()).toBe(false);
    expect(h.wasCreditReserved()).toBe(false);
  });
});
