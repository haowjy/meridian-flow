import { numberedView } from "@meridian/agent-edit";
import type { Block, Turn } from "@meridian/contracts/threads";
import type {
  Gateway,
  GenerateRequest,
  GenerateResult,
  ModelInfo,
  StreamEvent,
} from "@meridian-flow/runtime/gateway";
import { describe, expect, it, vi } from "vitest";
import { createInMemoryEventSink } from "../../observability/index.js";
import { keepOpenInstructions } from "../loop/compaction/important-files.js";
import { estimateRequestTokens } from "../loop/compaction/index.js";
import { createModelCall } from "../model-call.js";
import { createInMemoryModelRequestDebugStore } from "../model-request-debug/index.js";
import { createToolRegistry } from "../tools/index.js";
import { jsonContent } from "../tools/tool-content.js";
import { createConversationSummarizer } from "./conversation-summarizer.js";

const threadModel: ModelInfo = {
  id: "writer-model",
  provider: "writer-provider",
  tokenizer: "anthropic",
  displayName: "Writer",
  contextWindow: 10000,
  maxOutputTokens: 1000,
  promptCache: { kind: "explicit", shortTtlSeconds: 60 * 60, longTtlSeconds: 60 * 60 },
  reasoning: { efforts: ["low", "medium", "high", "max"] },
  wire: "openai",
  inputModalities: ["text"],
};
const cheapModel = {
  ...threadModel,
  id: "cheap-model",
  provider: "cheap-provider",
  tokenizer: "deepseek" as const,
  contextWindow: 3400,
  maxOutputTokens: 300,
};
function reply(text = "Kept facts", changes: Partial<GenerateResult> = {}): GenerateResult {
  return {
    content: [{ type: "text", text }],
    toolCalls: [],
    finishReason: "end_turn",
    usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 80 },
    model: cheapModel.id,
    provider: cheapModel.provider,
    ...changes,
  };
}
function projection(texts: string[]) {
  return {
    turns: texts.map(
      (_, i) => ({ id: `t${i}`, role: "user", origin: "writer", position: i }) as Turn,
    ),
    blocks: texts.map(
      (text, i) =>
        ({ turnId: `t${i}`, blockType: "text", sequence: 0, textContent: text }) as Block,
    ),
  };
}

function setup(
  options: {
    warm?: boolean;
    models?: ModelInfo[];
    summarizerModelId?: string;
    events?: (request: GenerateRequest, call: number) => AsyncIterable<StreamEvent>;
  } = {},
) {
  const requests: GenerateRequest[] = [];
  const gateway: Gateway = {
    getDefaultModel: () => threadModel.id,
    listModels: () => options.models ?? [threadModel, cheapModel],
    async *stream(request) {
      requests.push(request);
      if (options.events) yield* options.events(request, requests.length);
      else yield { type: "end", result: reply() };
    },
  };
  const prefixCacheStateFor = vi.fn(async () =>
    options.warm
      ? { state: "warm" as const, reason: "reusable_prefix" as const }
      : { state: "cold" as const, reason: "ttl_expired" as const },
  );
  const modelRequestDebug = createInMemoryModelRequestDebugStore();
  const eventSink = createInMemoryEventSink();
  const flowBackedProviders = new Set(gateway.listModels().map((model) => model.provider));
  const service = createConversationSummarizer({
    keepOpenInstructions: keepOpenInstructions(numberedView),
    gateway,
    flowBackedProviders,
    modelCall: createModelCall({
      gateway,
      openrouterGateway: gateway,
      flowBackedProviders,
      providerCredentials: {
        decryptApiKey: async () => null,
        markStatusIfVersion: async () => false,
      },
      resolveModel(id) {
        const model = gateway.listModels().find((entry) => entry.id === id);
        return model ? { model, writer: { input: 0, output: 0 } } : undefined;
      },
      credits: {
        reserve: async () => async () => {},
      },
      rateSource: {
        findRate(provider, model) {
          return {
            provider,
            model,
            writer: { input: 0, output: 0 },
            writerSource: "fixture",
            sourceLayer: "override",
          };
        },
      },
      margin: { numerator: 1n, denominator: 1n },
    }),
    eventSink,
    prefixCacheStateFor,
    modelRequestDebug,
    toolRegistry: createToolRegistry(),
    compactionPolicyFor: () => ({
      budgetTokens: 400_000,
      outputReserveCeilingTokens: 65_536,
      wrapUpRoomFraction: 0.5,
    }),
    config: { model: options.summarizerModelId ?? cheapModel.id },
  });
  const input: Parameters<typeof service.summarize>[0] = {
    owner: { userId: "writer", rootThreadId: "root", threadId: "thread", turnId: "summary" },
    source: { threadId: "thread" },
    instruction: "compaction",
    funding: "writer_credits",
    requestInHand: {
      model: threadModel.id,
      promptCacheRetention: "short",
      messages: [{ role: "user", content: [{ type: "text", text: "Task" }] }],
    },
    projection: projection(["Facts"]),
    signal: new AbortController().signal,
  };
  return { service, input, requests, prefixCacheStateFor, modelRequestDebug, eventSink };
}

describe("conversation summarizer", () => {
  it.each([
    ["max_tokens", reply("partial", { finishReason: "max_tokens" })],
    ["provider_error", reply("", { finishReason: "error" })],
    [
      "tool_use",
      reply("", {
        content: [{ type: "tool_use", toolCallId: "call", toolName: "read", input: {} }],
        toolCalls: [{ id: "call", name: "read", arguments: {} }],
      }),
    ],
    ["empty_text", reply("   ")],
  ] as const)("labels rejected summary output as %s", async (reason, result) => {
    const rig = setup({
      async *events() {
        yield { type: "end", result };
      },
    });
    expect(await rig.service.summarize(rig.input)).toMatchObject({
      kind: "failed",
      rejectionReason: reason,
    });
  });

  it("sends the serialized request in hand unchanged plus one instruction", async () => {
    const rig = setup({ warm: true });
    rig.input.requestInHand = {
      model: threadModel.id,
      promptCacheRetention: "short",
      messages: [
        { role: "system", content: [{ type: "text", text: "Frozen" }] },
        { role: "user", content: [{ type: "text", text: "Task" }] },
      ],
      tools: [{ type: "function", name: "read", description: "Read", inputSchema: {} }],
      reasoning: "none",
      promptCacheKey: "owner",
    };
    rig.input.retainedMessages = [{ role: "user", content: [{ type: "text", text: "Task" }] }];
    const before = JSON.stringify(rig.input.requestInHand);
    const result = await rig.service.summarize(rig.input);
    const { signal: _signal, correlation: _correlation, ...sent } = rig.requests[0];
    expect(sent.messages.at(-1)?.content).toMatchObject([
      { type: "text", text: expect.stringContaining('user: "Task"') },
    ]);
    expect(JSON.stringify(sent.messages.at(-1))).toContain("Do not restate");
    expect(sent.messages.at(-1)?.content[0]).toMatchObject({
      type: "text",
      text: expect.stringMatching(/^<system_update>\n[\s\S]*\n<\/system_update>$/),
    });
    expect(JSON.stringify(sent.messages.at(-1))).not.toContain(
      "immediately before this system update",
    );

    expect(JSON.stringify({ ...sent, messages: sent.messages.slice(0, -1) })).toBe(before);
    expect(JSON.stringify(rig.input.requestInHand)).toBe(before);
    expect(sent.messages.at(-1)?.content).toMatchObject([
      { type: "text", text: expect.stringContaining("Style directions") },
    ]);
    expect(result).toMatchObject({
      kind: "complete",
      summarizer: { path: "branch", segments: 1 },
      modelResponses: [
        {
          predictedCacheState: "warm",
          predictedCacheReason: "reusable_prefix",
          requestMessageCount: 3,
          cacheReadTokens: 80,
        },
      ],
    });
  });

  it("compacts a Sonnet 4.6 assistant turn with four 100 KB document results on a 128k summarizer", async () => {
    const sonnet = { ...threadModel, id: "claude-sonnet-5-5", contextWindow: 1_000_000 };
    const rig = setup({ models: [sonnet, { ...cheapModel, contextWindow: 128_000 }] });
    rig.input.requestInHand = { model: sonnet.id, messages: [], promptCacheRetention: "short" };
    rig.input.projection = projection(["Check continuity", ""]);
    rig.input.projection.turns[1].role = "assistant";
    rig.input.projection.blocks = [
      rig.input.projection.blocks[0],
      ...Array.from({ length: 4 }, (_, i): Block[] => [
        {
          id: `call-${i}`,
          responseId: null,
          createdAt: new Date(0).toISOString(),
          turnId: "t1",
          blockType: "tool_use",
          sequence: i * 2,
          content: {
            toolCallId: `read${i}`,
            toolName: "read",
            input: { path: `manuscript/chapter-${i}.md` },
          },
        },
        {
          id: `result-${i}`,
          responseId: null,
          createdAt: new Date(0).toISOString(),
          turnId: "t1",
          blockType: "tool_result",
          sequence: i * 2 + 1,
          content: {
            toolCallId: `read${i}`,
            content: jsonContent({
              schema: "meridian.agent-edit.v1",
              command: "read",
              status: "success",
              read: { format: "full" },
              blocks: [
                {
                  extent: "full",
                  relation: "document",
                  items: [{ hash: "abc", body: "jade ".repeat(20_000) }],
                },
              ],
            }),
          },
        },
      ]).flat(),
    ];
    expect(await rig.service.summarize(rig.input)).toMatchObject({ kind: "complete" });
    for (let i = 0; i < 4; i++)
      expect(JSON.stringify(rig.requests)).toContain(`manuscript/chapter-${i}.md`);
    expect(JSON.stringify(rig.requests).length).toBeLessThan(20_000);
  });

  it("preflights block splits with room for a CJK running summary", async () => {
    const rig = setup({
      models: [threadModel, { ...cheapModel, contextWindow: 2500 }],
      async *events() {
        yield { type: "end", result: reply("漢".repeat(100)) };
      },
    });
    rig.input.projection = projection(["start ".repeat(225), "facts ".repeat(250)]);
    rig.input.projection.blocks.push(
      ...rig.input.projection.blocks.map((block) => ({ ...block, sequence: 1 })),
    );
    expect(await rig.service.summarize(rig.input)).toMatchObject({ kind: "complete" });
    expect(rig.requests.length).toBeGreaterThan(1);
  });

  it("does not take the cold fallback after Stop during the warm call", async () => {
    const controller = new AbortController();
    const rig = setup({
      warm: true,
      async *events() {
        const usage = { inputTokens: 42, outputTokens: 3 };
        yield { type: "usage", usage };
        controller.abort();
        yield {
          type: "end",
          result: reply("", {
            model: threadModel.id,
            provider: threadModel.provider,
            content: [],
            finishReason: null,
            usage,
          }),
        };
      },
    });
    rig.input.signal = controller.signal;
    const outcome = await rig.service.summarize(rig.input);
    expect(outcome.kind).toBe("cancelled");
    expect(outcome.modelResponses).toHaveLength(1);
    expect(rig.requests).toHaveLength(1);
  });

  it("segments only at turns and carries the running summary into each bounded request", async () => {
    const narrowWindow = 3_300;
    const rig = setup({
      models: [threadModel, { ...cheapModel, contextWindow: narrowWindow }],
      async *events(_request, call) {
        yield { type: "end", result: reply(`Summary ${call}`) };
      },
    });
    rig.input.projection = projection([
      "FIRST ".repeat(450),
      "SECOND ".repeat(400),
      "THIRD ".repeat(450),
    ]);
    const outcome = await rig.service.summarize(rig.input);
    expect(outcome).toMatchObject({
      kind: "complete",
      text: "Summary 3",
      summarizer: { path: "rolling", segments: 3 },
    });
    expect(outcome.modelResponses).toHaveLength(3);
    rig.requests.forEach((request, index) => {
      expect(
        estimateRequestTokens({ request, baseline: null, tokenizer: cheapModel.tokenizer }),
      ).toBeLessThan(narrowWindow - cheapModel.maxOutputTokens);
      if (index)
        expect(JSON.stringify(request)).toContain(
          `Prior context (running summary):\\nSummary ${index}`,
        );
    });
  });

  it("splits an oversized single block across rolling segments instead of refusing locally", async () => {
    const rig = setup({
      async *events(_request, call) {
        yield { type: "end", result: reply(`Summary ${call}`) };
      },
    });
    rig.input.projection = projection(["Small turn", "huge ".repeat(5000)]);
    const outcome = await rig.service.summarize(rig.input);
    expect(outcome).toMatchObject({
      kind: "complete",
      summarizer: { path: "rolling" },
    });
    expect(outcome.summarizer.segments).toBeGreaterThan(2);
    expect(outcome.modelResponses.length).toBe(outcome.summarizer.segments);
  });

  it("keeps text and logs a warning when a warm branch summary also emits stray tool calls", async () => {
    const rig = setup({
      warm: true,
      async *events() {
        yield {
          type: "end",
          result: reply("Usable summary text.", {
            model: threadModel.id,
            provider: threadModel.provider,
            content: [
              { type: "text", text: "Usable summary text." },
              { type: "tool_use", toolCallId: "stray-1", toolName: "read", input: {} },
            ],
            toolCalls: [{ id: "stray-1", name: "read", arguments: {} }],
            finishReason: "tool_use",
          }),
        };
      },
    });
    const outcome = await rig.service.summarize(rig.input);
    expect(outcome).toMatchObject({
      kind: "complete",
      text: "Usable summary text.",
      summarizer: { path: "branch", segments: 1 },
    });
    expect(rig.requests).toHaveLength(1);
    expect(
      rig.eventSink.events.some(
        (event) => event.level === "warn" && event.name === "summary.stray_tool_use_ignored",
      ),
    ).toBe(true);
  });

  it.each([
    [
      "tool_use",
      async function* (): AsyncIterable<StreamEvent> {
        yield {
          type: "end",
          result: reply("", {
            model: threadModel.id,
            provider: threadModel.provider,
            content: [{ type: "tool_use", toolCallId: "call", toolName: "read", input: {} }],
            toolCalls: [{ id: "call", name: "read", arguments: {} }],
            finishReason: "tool_use",
          }),
        };
      },
    ],
    [
      "request_too_large",
      async function* (): AsyncIterable<StreamEvent> {
        const usage = { inputTokens: 100, outputTokens: 1 };
        yield { type: "usage", usage };
        yield {
          type: "error",
          code: "context_overflow",
          message: "context limit exceeded",
          retryable: false,
          result: reply("", {
            model: threadModel.id,
            provider: threadModel.provider,
            content: [],
            finishReason: "max_tokens",
            usage,
          }),
        };
      },
    ],
    [
      "max_tokens",
      async function* (): AsyncIterable<StreamEvent> {
        yield {
          type: "end",
          result: reply("truncated", {
            model: threadModel.id,
            provider: threadModel.provider,
            finishReason: "max_tokens",
          }),
        };
      },
    ],
  ] as const)(
    "falls back from warm branch to rolling on %s while preserving the billed branch row",
    async (_reason, branchEvents) => {
      const rig = setup({
        warm: true,
        async *events(_request, call) {
          if (call === 1) yield* branchEvents();
          else yield { type: "end", result: reply("Rolling fallback summary.") };
        },
      });
      const outcome = await rig.service.summarize(rig.input);
      expect(outcome).toMatchObject({
        kind: "complete",
        text: "Rolling fallback summary.",
        model: cheapModel.id,
        summarizer: { path: "rolling", segments: 1 },
      });
      expect(rig.requests).toHaveLength(2);
      expect(rig.requests[0].model).toBe(threadModel.id);
      expect(rig.requests[1].model).toBe(cheapModel.id);
      expect(outcome.modelResponses).toHaveLength(2);
      expect(outcome.modelResponses.map((row) => [row.sequence, row.predictedCacheState])).toEqual([
        [0, "warm"],
        [1, "cold"],
      ]);
    },
  );

  it("uses hardFitLimitTokens on the rolling path so large maxOutputTokens is capped rather than double-subtracted", async () => {
    const bigOutputModel: ModelInfo = {
      ...cheapModel,
      id: "big-output-summarizer",
      contextWindow: 128_000,
      maxOutputTokens: 128_000,
    };
    const rig = setup({
      models: [threadModel, bigOutputModel],
      summarizerModelId: bigOutputModel.id,
      async *events() {
        yield { type: "end", result: reply("Compact summary.", { model: bigOutputModel.id }) };
      },
    });
    rig.input.projection = projection(["story ".repeat(500)]);
    expect(await rig.service.summarize(rig.input)).toMatchObject({
      kind: "complete",
      text: "Compact summary.",
      summarizer: { path: "rolling", segments: 1 },
    });
  });

  it("a thrown timeout fails rather than cancelling", async () => {
    const rig = setup({
      async *events() {
        yield { type: "usage", usage: { inputTokens: 42, outputTokens: 3 } };
        throw new DOMException("Timed out", "TimeoutError");
      },
    });
    expect(await rig.service.summarize(rig.input)).toMatchObject({
      kind: "failed",
      error: expect.objectContaining({ name: "TimeoutError" }),
      modelResponses: [],
    });
  });
});

it("C7b warm brief preserves the source request and tools, correlating rows to the owner", async () => {
  const rig = setup({ warm: true });
  const requestInHand = rig.input.requestInHand;
  if (!requestInHand) throw new Error("Expected a source request");
  const sourceRequest = {
    ...requestInHand,
    tools: [
      {
        type: "function" as const,
        name: "read",
        description: "Read",
        inputSchema: { type: "object" },
      },
    ],
  };
  const outcome = await rig.service.summarize({
    ...rig.input,
    owner: { userId: "writer", rootThreadId: "root", threadId: "destination", turnId: "seed" },
    source: { threadId: "thread", throughTurnId: "cutoff" },
    instruction: "handoff",
    incomingAgentName: "Editor",
    changedDocuments: ["manuscript/chapter-12.md"],
    requestInHand: sourceRequest,
  });
  const request = rig.requests[0];
  expect(request.messages.slice(0, -1)).toEqual(sourceRequest.messages);
  expect(request.tools).toEqual(sourceRequest.tools);
  expect(request.messages).toHaveLength(sourceRequest.messages.length + 1);
  expect(JSON.stringify(request.messages.at(-1))).toContain("Editor");
  expect(JSON.stringify(request.messages.at(-1))).toContain(
    "The user message immediately before this system update is unanswered and is the open request to report; do not answer it.",
  );
  expect(JSON.stringify(request.messages.at(-1))).toContain("<system_update>\\n");
  expect(JSON.stringify(request.messages.at(-1))).toContain("\\n</system_update>");
  expect(request.messages.slice(0, -1)).toEqual(sourceRequest.messages);
  expect(JSON.stringify(request.messages.slice(0, -1))).toBe(
    JSON.stringify(sourceRequest.messages),
  );
  expect(JSON.stringify(request.messages.at(-1))).not.toContain("thread_history");
  expect(request.correlation).toMatchObject({
    threadId: "destination",
    turnId: "seed",
    gatewayCallId: expect.any(String),
    iteration: 0,
  });
  expect(outcome.modelResponses[0].turnId).toBe("seed");
  expect(rig.prefixCacheStateFor).toHaveBeenCalledWith(
    expect.objectContaining({ threadId: "thread", throughTurnId: "cutoff" }),
  );
});

it("flow_sponsored maintenance skips Anthropic even when warm and COMPACTION_SUMMARIZER_MODEL is Claude", async () => {
  const claudeModel: ModelInfo = {
    ...threadModel,
    id: "claude-opus-5-5",
    provider: "anthropic",
    wire: "anthropic",
    displayName: "Claude Opus",
  };
  const requests: GenerateRequest[] = [];
  const gateway = {
    getDefaultModel: () => cheapModel.id,
    listModels: () => [claudeModel, cheapModel],
  };
  const service = createConversationSummarizer({
    keepOpenInstructions: () => [],
    gateway,
    modelCall: (async ({
      request,
      responseId,
    }: {
      request: GenerateRequest;
      responseId: string;
    }) => {
      requests.push(request);
      return {
        kind: "dispatched" as const,
        responseId,
        error: undefined,
        provider: cheapModel.provider,
        model: request.model ?? cheapModel.id,
        usage: { inputTokens: 10, outputTokens: 5 },
        cost: {
          costUsd: "0.000100",
          millicredits: "0",
          priceSource: "computed",
          pricingSnapshot: { billing: "flow_sponsored" },
        },
        result: {
          content: [{ type: "text", text: "## Objective\nKeep going" }],
          toolCalls: [],
          finishReason: "end_turn",
          usage: { inputTokens: 10, outputTokens: 5 },
          provider: cheapModel.provider,
          model: request.model ?? cheapModel.id,
        },
      };
    }) as Parameters<typeof createConversationSummarizer>[0]["modelCall"],
    eventSink: createInMemoryEventSink(),
    prefixCacheStateFor: vi.fn(async () => ({ state: "warm", reason: "reusable_prefix" }) as const),
    modelRequestDebug: createInMemoryModelRequestDebugStore(),
    toolRegistry: createToolRegistry(),
    compactionPolicyFor: () => ({
      budgetTokens: 400_000,
      outputReserveCeilingTokens: 65_536,
      wrapUpRoomFraction: 0.5,
    }),
    flowBackedProviders: new Set([cheapModel.provider]),
    config: { model: claudeModel.id },
  });

  const outcome = await service.summarize({
    owner: { userId: "writer", rootThreadId: "root", threadId: "thread", turnId: "summary" },
    source: { threadId: "thread" },
    instruction: "handoff",
    funding: "flow_sponsored",
    requestInHand: {
      model: claudeModel.id,
      promptCacheRetention: "short",
      messages: [{ role: "user", content: [{ type: "text", text: "Task" }] }],
    },
    projection: projection(["Facts"]),
    signal: new AbortController().signal,
  });

  expect(outcome.kind).toBe("complete");
  expect(requests).toHaveLength(1);
  expect(requests[0]?.model).toBe(cheapModel.id);
});
