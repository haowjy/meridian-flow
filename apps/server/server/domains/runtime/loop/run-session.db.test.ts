import { numberedView } from "@meridian/agent-edit";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { Gateway } from "@meridian-flow/runtime/gateway";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { useCommittedThreadDatabase } from "../../../test-support/drizzle-reset.js";
import { seedThreadProject } from "../../../test-support/thread-fixtures.js";
import { createDrizzleRepositoriesForTest } from "../../../test-support/thread-repositories.js";
import { createInMemoryEventSink } from "../../observability/index.js";
import { createDrizzleEventJournalReader } from "../../threads/adapters/drizzle/event-reader.js";
import { createConversationSummarizer } from "../summary/conversation-summarizer.js";
import { createToolRegistry } from "../tools/index.js";
import { createRuntimeHarness } from "./__tests__/runtime-harness.js";
import { createInertGateway } from "./__tests__/test-gateway.js";
import { keepOpenInstructions } from "./compaction/important-files.js";
import type { OrchestratorDeps } from "./orchestrator.js";
import { DEFAULT_LEASE_TTL_MS } from "./ports.js";
import { sweepWakes } from "./sweep-wakes.js";

const db = useCommittedThreadDatabase();

async function fixture(configure?: (deps: OrchestratorDeps, gateway: Gateway) => void) {
  const repos = createDrizzleRepositoriesForTest(db);
  const { id: projectId, userId } = await seedThreadProject(db);
  const journal = createDrizzleEventJournalReader(db);
  const sink = createInMemoryEventSink();
  let calls = 0;
  const requests: string[] = [];
  const thread = await repos.threads.create({
    aiWriteMode: "direct",
    userId,
    projectId,
  });
  const boundThreadIds = new Set([thread.id]);
  const harness = createRuntimeHarness(db, {
    repos,
    gateway: createInertGateway("gpt-5.6-luna"),
    eventSink: sink,
    headSeq: (id) => journal.headSeq(id),
    boundThreads: () => [...boundThreadIds],
  });
  const deps = harness.deps;

  await deps.creditLedger.grant({
    userId: thread.userId,
    source: "manual",
    amountMillicredits: "1000000",
    reason: "session",
  });
  harness.rawGateway.stream = async function* (request) {
    calls++;
    requests.push(JSON.stringify(request.messages));
    yield {
      type: "end",
      result: {
        content: [{ type: "text", text: "done" }],
        toolCalls: [],
        finishReason: "end_turn",
        usage: { inputTokens: 0, outputTokens: 0 },
        model: "gpt-5.6-luna",
        provider: "openai",
      },
    };
  };
  configure?.(deps, harness.rawGateway);
  const runtime = harness.orchestrator;
  return {
    runtime,
    repos,
    deps,
    delivery: harness.delivery,
    backgroundTasks: harness.backgroundTasks,
    thread,
    boundThreadIds,
    journal,
    sink,
    calls: () => calls,
    requests,
    prepare: () => runtime.prepare({ threadId: thread.id, userText: "hello" }),
  };
}

describe("RunSession", () => {
  it("aborts and settles live replies on shutdown, then refuses new starts", async () => {
    let providerStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      providerStarted = resolve;
    });
    let providerSignal: AbortSignal | undefined;
    let streams = 0;
    const f = await fixture((_deps, gateway) => {
      gateway.stream = async function* (request) {
        streams++;
        providerSignal = request.signal;
        providerStarted();
        await new Promise<void>((resolve) => {
          if (request.signal?.aborted) resolve();
          else request.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        yield {
          type: "end",
          result: {
            content: [{ type: "text", text: "partial answer" }],
            toolCalls: [],
            finishReason: "end_turn",
            usage: { inputTokens: 1_000_000, outputTokens: 1_000_000 },
            model: "gpt-5.6-luna",
            provider: "openai",
          },
        };
      };
    });

    const balanceBefore = await f.deps.creditLedger.getBalance({ userId: f.thread.userId });
    const run = await f.prepare();
    const execution = run.execute();
    await started;
    f.runtime.beginShutdown();

    await expect(execution).resolves.toMatchObject({
      status: "error",
      turn: { status: "error", error: "This response failed.", metadata: { reason: "shutdown" } },
    });
    expect(providerSignal?.reason).toBe("shutdown");
    expect(await f.repos.modelResponses.listByTurn(run.executionTurnId)).toHaveLength(1);
    expect(BigInt(await f.deps.creditLedger.getBalance({ userId: f.thread.userId }))).toBeLessThan(
      BigInt(balanceBefore),
    );

    await f.runtime.startDrain(f.thread.id);
    await expect(
      f.runtime.prepare({ threadId: f.thread.id, userText: "after shutdown" }),
    ).rejects.toMatchObject({ name: "RuntimeShuttingDownError" });
    expect(streams).toBe(1);
  });

  it("finalizes fork-context prep failure on the adopted message without a wake retry", async () => {
    const f = await fixture();
    const message = await f.delivery.enqueue({
      threadId: f.thread.id,
      intent: "message",
      provenance: { kind: "writer", actorId: f.thread.userId },
      body: { kind: "text", text: "Keep writing" },
      idempotencyKey: "context-failure",
    });
    const missingCutoff = crypto.randomUUID() as TurnId;
    const findById = f.repos.threads.findById;
    f.repos.threads.findById = async (threadId) => {
      const thread = await findById(threadId);
      return thread?.id === f.thread.id
        ? { ...thread, originType: "fork", originTurnId: missingCutoff }
        : thread;
    };

    const run = await f.runtime.prepare({ threadId: f.thread.id, drain: true });
    expect(await f.repos.turns.findById(message.id as TurnId)).toMatchObject({
      id: message.id,
      role: "user",
      origin: "writer",
    });
    expect(await f.deps.runClaim.holder(f.thread.id)).toBe(run.executionId);

    expect(await run.execute()).toMatchObject({ status: "error", turn: { status: "error" } });
    expect(await f.repos.turns.findById(run.executionTurnId)).toMatchObject({
      status: "error",
      error: "This response failed.",
      metadata: { reason: "missing_cutoff_turn" },
    });
    const terminal = (await f.journal.readAfter(f.thread.id, 0n))
      .map(({ payload }) => payload)
      .find((event) => event.type === "turn.error");
    expect(terminal).toMatchObject({
      type: "turn.error",
      error: {
        code: "runtime_error",
        message: expect.stringMatching(/has no cutoff turn$/),
        source: "system",
        retryable: false,
        details: { reason: "missing_cutoff_turn" },
      },
    });
    expect(f.sink.events).toContainEqual(
      expect.objectContaining({
        level: "warn",
        source: "runtime.orchestrator",
        name: "thread.conversation_context.load_failed",
        correlation: { threadId: f.thread.id },
        payload: {
          threadId: f.thread.id,
          cutoffTurnId: missingCutoff,
          errorCode: "missing_cutoff_turn",
        },
      }),
    );
    expect(await f.deps.runClaim.holder(f.thread.id)).toBeNull();
    expect(await f.delivery.selectPending(f.thread.id)).toEqual([]);
    expect(await f.delivery.pendingMessageThreads(10)).toEqual([]);

    const start = vi.fn(async () => {});
    await sweepWakes({
      delivery: f.delivery,
      authority: f.deps.runClaim,
      runStarter: { start },
      eventSink: f.deps.eventSink,
      limit: 10,
    });
    expect(start).not.toHaveBeenCalled();
  });

  it("abandons, leaving its row open, an execution whose terminal fallback failed; the next start settles it", async () => {
    const f = await fixture();
    const run = await f.prepare();
    const listBlocks = f.deps.repos.blocks.listByThread;
    const transaction = f.deps.repos.transaction;
    f.deps.repos.blocks.listByThread = async () => {
      throw new Error("history unavailable");
    };
    f.deps.repos.transaction = async () => {
      throw new Error("database offline");
    };
    expect(await run.execute()).toMatchObject({ status: "failed" });
    expect(f.sink.events.map((event) => event.name)).toEqual([
      "execution.failed",
      "terminal_fallback.failed",
    ]);
    await f.backgroundTasks.drain();
    expect(f.runtime.getRunningTurn(f.thread.id)).toBeNull();
    expect(await f.deps.runClaim.holder(f.thread.id)).toBeNull();
    const abandoned = await f.deps.runClaim.readOpenExecutionId(f.thread.id);
    expect(abandoned).toEqual(expect.any(String));

    f.deps.repos.blocks.listByThread = listBlocks;
    f.deps.repos.transaction = transaction;
    await (await f.prepare()).execute();
    expect(await f.repos.turns.findById(run.executionTurnId)).toMatchObject({ status: "error" });
    expect(await f.deps.runClaim.readOpenExecutionId(f.thread.id)).toBeNull();
    const failed = await f.repos.turns.findById(run.executionTurnId);
    expect(failed?.error).toEqual(expect.any(String));
    expect(f.requests.length).toBeGreaterThan(0);
    for (const request of f.requests) expect(request).not.toContain(failed?.error as string);
  });

  it("terminalizes admitted setup when post-setup cursor capture fails", async () => {
    let reads = 0;
    const f = await fixture((deps) => {
      deps.headSeq = async () => {
        if (++reads === 2) throw new Error("cursor unavailable");
        return 0n;
      };
    });
    await expect(f.prepare()).rejects.toThrow("cursor unavailable");
    const turns = await f.deps.repos.turns.listByThread(f.thread.id);
    expect(turns.find((turn) => turn.role === "assistant")?.status).toBe("error");
    expect(f.calls()).toBe(0);
    expect(await f.deps.runClaim.holder(f.thread.id)).toBeNull();
  });

  it("retries physical release after terminal release fails", async () => {
    let releases = 0;
    const f = await fixture((deps) => {
      const release = deps.runClaim.release;
      deps.runClaim.release = async (lease) => {
        if (++releases === 1) throw new Error("physical unlock failed");
        return release(lease);
      };
    });
    const run = await f.prepare();
    await run.execute();
    expect(releases).toBeGreaterThanOrEqual(2);
    expect(await f.deps.runClaim.holder(f.thread.id)).toBeNull();
    expect(f.runtime.isThreadRunning(f.thread.id)).toBe(false);
  });

  it("heartbeats a lazy prepared run, observes renewal failure, and stops on release", async () => {
    vi.useFakeTimers();
    try {
      const renew = vi.fn(async () => {
        throw new Error("renew offline");
      });
      const f = await fixture((deps) => {
        deps.runClaim.renew = renew;
      });
      const run = await f.prepare();
      await vi.advanceTimersByTimeAsync(Math.floor(DEFAULT_LEASE_TTL_MS / 3));
      expect(f.sink.events.map((event) => event.name)).toContain("lease_renew.failed");
      await run.execute();
      const calls = renew.mock.calls.length;
      await vi.advanceTimersByTimeAsync(DEFAULT_LEASE_TTL_MS);
      expect(renew).toHaveBeenCalledTimes(calls);
    } finally {
      vi.useRealTimers();
    }
  });
  it("fallback terminalizes its own current turn, never another holder's turn", async () => {
    const f = await fixture();
    const run = await f.prepare();
    const other = await f.repos.turns.create({
      threadId: f.thread.id,
      role: "assistant",
      origin: "assistant",
      status: "streaming",
      prevTurnId: run.executionTurnId,
    });
    f.deps.runClaim.readRunningTurnId = async () => other.id;
    f.deps.repos.blocks.listByThread = async () => {
      throw new Error("history unavailable");
    };
    const outcome = await run.execute();
    expect(outcome).toMatchObject({ status: "error", turn: { id: run.executionTurnId } });
    expect((await f.repos.turns.findById(other.id))?.status).toBe("streaming");
  });

  it("preserves committed terminal truth when only the backstop release fails", async () => {
    let releases = 0;
    const f = await fixture((deps) => {
      const release = deps.runClaim.release;
      deps.runClaim.release = async (lease) => {
        if (++releases === 2) throw new Error("backstop unavailable");
        return release(lease);
      };
    });
    const run = await f.prepare();
    expect(await run.execute()).toMatchObject({
      status: "complete",
      turn: { id: run.executionTurnId },
    });
    expect(f.sink.events.map((event) => event.name)).toContain("lease_release.failed");
    expect(await f.deps.runClaim.holder(f.thread.id)).toBeNull();
  });

  it("keeps a BYO turn pinned across a mid-turn pause with zero Flow credit reservations", async () => {
    const repos = createDrizzleRepositoriesForTest(db);
    const { id: projectId, userId } = await seedThreadProject(db);
    const journal = createDrizzleEventJournalReader(db);
    const sink = createInMemoryEventSink();
    const thread = await repos.threads.create({
      aiWriteMode: "direct",
      userId,
      projectId,
    });
    const claudeGateway = createInertGateway("claude-opus-5-5");
    claudeGateway.listModels = () => [
      {
        id: "claude-opus-5-5",
        provider: "anthropic",
        wire: "anthropic",
        displayName: "Claude Opus",
        tokenizer: "anthropic",
        contextWindow: 200_000,
        maxOutputTokens: 8_192,
        reasoning: { efforts: [] },
        inputModalities: ["text"],
        promptCache: { kind: "explicit", shortTtlSeconds: 300, longTtlSeconds: 3600 },
      },
    ];
    let activeRoute: "api_key" | "flow" = "api_key";
    let toolRan = false;
    const toolRegistry = createToolRegistry();
    toolRegistry.register({
      source: "core",
      definition: {
        type: "function",
        name: "read",
        description: "pauses BYO routing mid-turn",
        inputSchema: { type: "object", properties: {} },
      },
      input: z.object({}),
      execution: {
        type: "server",
        handler: async () => {
          toolRan = true;
          activeRoute = "flow";
          return { content: "paused" };
        },
      },
    });
    const harness = createRuntimeHarness(db, {
      repos,
      gateway: claudeGateway,
      toolRegistry,
      eventSink: sink,
      headSeq: (id) => journal.headSeq(id),
      boundThreads: () => [thread.id],
    });
    const deps = harness.deps;
    // Grant Flow credits so a buggy mid-turn fallback to writer_credits would succeed and debit.
    await deps.creditLedger.grant({
      userId,
      source: "manual",
      amountMillicredits: "1000000",
      reason: "session",
    });

    deps.providerCredentials = {
      readActiveRoute: async () =>
        activeRoute === "api_key"
          ? {
              route: "api_key",
              credential: { id: "cred-1", version: 1, status: "accepted" },
            }
          : { route: "flow" },
      decryptApiKey: async (_u, _p, id) =>
        id === "cred-1" ? { apiKey: "sk-ant-pinned-v1", version: 1, status: "accepted" } : null,
      markStatusIfVersion: vi.fn(async () => true),
    };

    const seenAuthKeys: Array<string | undefined> = [];
    let step = 0;
    harness.rawGateway.stream = async function* (request) {
      step += 1;
      const auth = request.auth?.anthropic;
      seenAuthKeys.push(auth && "apiKey" in auth ? auth.apiKey : undefined);
      if (step === 1) {
        yield {
          type: "end",
          result: {
            content: [
              {
                type: "tool_use",
                toolCallId: "call-1",
                toolName: "read",
                input: {},
              },
            ],
            toolCalls: [{ id: "call-1", name: "read", arguments: {} }],
            finishReason: "tool_use",
            usage: { inputTokens: 100, outputTokens: 20 },
            model: "claude-opus-5-5",
            provider: "anthropic",
          },
        };
        return;
      }
      yield {
        type: "end",
        result: {
          content: [{ type: "text", text: "finished on pinned key" }],
          toolCalls: [],
          finishReason: "end_turn",
          usage: { inputTokens: 120, outputTokens: 25 },
          model: "claude-opus-5-5",
          provider: "anthropic",
        },
      };
    };

    const balanceBefore = await deps.creditLedger.getBalance({ userId });
    const run = await harness.orchestrator.prepare({ threadId: thread.id, userText: "hello" });
    const outcome = await run.execute();
    const balanceAfter = await deps.creditLedger.getBalance({ userId });

    expect(toolRan).toBe(true);
    expect(outcome.status).toBe("complete");
    expect(seenAuthKeys).toEqual(["sk-ant-pinned-v1", "sk-ant-pinned-v1"]);
    expect(balanceAfter).toEqual(balanceBefore);
  });

  it("continues on the new key (with zero Flow debits) when BYO key is replaced mid-turn, and fails with byo_unavailable when removed mid-turn", async () => {
    const repos = createDrizzleRepositoriesForTest(db);
    const { id: projectId, userId } = await seedThreadProject(db);
    const journal = createDrizzleEventJournalReader(db);
    const sink = createInMemoryEventSink();
    const thread = await repos.threads.create({
      aiWriteMode: "direct",
      userId,
      projectId,
    });
    const claudeGateway = createInertGateway("claude-opus-5-5");
    claudeGateway.listModels = () => [
      {
        id: "claude-opus-5-5",
        provider: "anthropic",
        wire: "anthropic",
        displayName: "Claude Opus",
        tokenizer: "anthropic",
        contextWindow: 200_000,
        maxOutputTokens: 8_192,
        reasoning: { efforts: [] },
        inputModalities: ["text"],
        promptCache: { kind: "explicit", shortTtlSeconds: 300, longTtlSeconds: 3600 },
      },
    ];
    let currentKey: { apiKey: string; version: number; status: "accepted" } | null = {
      apiKey: "sk-ant-v1",
      version: 1,
      status: "accepted",
    };
    let toolAction: "replace" | "remove" = "replace";
    const toolRegistry = createToolRegistry();
    toolRegistry.register({
      source: "core",
      definition: {
        type: "function",
        name: "read",
        description: "replaces or removes BYO credential mid-turn",
        inputSchema: { type: "object", properties: {} },
      },
      input: z.object({}),
      execution: {
        type: "server",
        handler: async () => {
          currentKey =
            toolAction === "replace"
              ? { apiKey: "sk-ant-v2", version: 2, status: "accepted" }
              : null;
          return { content: toolAction };
        },
      },
    });
    const harness = createRuntimeHarness(db, {
      repos,
      gateway: claudeGateway,
      toolRegistry,
      eventSink: sink,
      headSeq: (id) => journal.headSeq(id),
      boundThreads: () => [thread.id],
    });
    const deps = harness.deps;
    await deps.creditLedger.grant({
      userId,
      source: "manual",
      amountMillicredits: "1000000",
      reason: "session",
    });

    const markStatusIfVersion = vi.fn(async () => true);
    deps.providerCredentials = {
      readActiveRoute: async () =>
        currentKey
          ? {
              route: "api_key",
              credential: { id: "cred-1", version: currentKey.version, status: "accepted" },
            }
          : { route: "flow" },
      decryptApiKey: async (_u, _p, id) => (id === "cred-1" ? currentKey : null),
      markStatusIfVersion,
    };

    const seenAuthKeys: Array<string | undefined> = [];
    let step = 0;
    harness.rawGateway.stream = async function* (request) {
      step += 1;
      const auth = request.auth?.anthropic;
      seenAuthKeys.push(auth && "apiKey" in auth ? auth.apiKey : undefined);
      if (step === 1) {
        yield {
          type: "end",
          result: {
            content: [
              {
                type: "tool_use",
                toolCallId: "call-1",
                toolName: "read",
                input: {},
              },
            ],
            toolCalls: [{ id: "call-1", name: "read", arguments: {} }],
            finishReason: "tool_use",
            usage: { inputTokens: 100, outputTokens: 20 },
            model: "claude-opus-5-5",
            provider: "anthropic",
          },
        };
        return;
      }
      yield {
        type: "end",
        result: {
          content: [{ type: "text", text: "finished on new key" }],
          toolCalls: [],
          finishReason: "end_turn",
          usage: { inputTokens: 120, outputTokens: 25 },
          model: "claude-opus-5-5",
          provider: "anthropic",
        },
      };
    };

    const balanceBefore = await deps.creditLedger.getBalance({ userId });
    const replaceRun = await harness.orchestrator.prepare({
      threadId: thread.id,
      userText: "replace",
    });
    const replaceOutcome = await replaceRun.execute();
    expect(replaceOutcome.status).toBe("complete");
    expect(seenAuthKeys).toEqual(["sk-ant-v1", "sk-ant-v2"]);
    expect(await deps.creditLedger.getBalance({ userId })).toEqual(balanceBefore);

    // Now test removing the key mid-turn: fails with byo_unavailable and zero Flow dispatches.
    toolAction = "remove";
    step = 0;
    seenAuthKeys.length = 0;
    const removeRun = await harness.orchestrator.prepare({
      threadId: thread.id,
      userText: "remove",
    });
    const removeOutcome = await removeRun.execute();
    expect(removeOutcome.status).toBe("error");
    if (removeOutcome.status !== "error") throw new Error("expected error outcome");
    expect((removeOutcome.turn.metadata as { reason?: string } | null)?.reason).toBe(
      "byo_unavailable",
    );
    expect(seenAuthKeys).toEqual(["sk-ant-v2"]);
    expect(markStatusIfVersion).not.toHaveBeenCalled();
    expect(await deps.creditLedger.getBalance({ userId })).toEqual(balanceBefore);
  });

  it("keeps pinned BYO payer across automatic overflow compaction and retry after a mid-turn pause", async () => {
    const repos = createDrizzleRepositoriesForTest(db);
    const { id: projectId, userId } = await seedThreadProject(db);
    const journal = createDrizzleEventJournalReader(db);
    const sink = createInMemoryEventSink();
    const thread = await repos.threads.create({
      aiWriteMode: "direct",
      userId,
      projectId,
    });
    const claudeGateway = createInertGateway("claude-opus-5-5");
    claudeGateway.listModels = () => [
      {
        id: "claude-opus-5-5",
        provider: "anthropic",
        wire: "anthropic",
        displayName: "Claude Opus",
        tokenizer: "anthropic",
        contextWindow: 200_000,
        maxOutputTokens: 8_192,
        reasoning: { efforts: [] },
        inputModalities: ["text"],
        promptCache: { kind: "explicit", shortTtlSeconds: 300, longTtlSeconds: 3600 },
      },
      {
        id: "gpt-5.6-luna",
        provider: "openai",
        wire: "openai",
        displayName: "GPT 5.6 Luna",
        tokenizer: "o200k",
        contextWindow: 128_000,
        maxOutputTokens: 8_192,
        reasoning: { efforts: [] },
        inputModalities: ["text"],
        promptCache: { kind: "automatic", shortTtlSeconds: 300, longTtlSeconds: 3600 },
      },
    ];
    const harness = createRuntimeHarness(db, {
      repos,
      gateway: claudeGateway,
      eventSink: sink,
      headSeq: (id) => journal.headSeq(id),
      boundThreads: () => [thread.id],
    });
    const deps = harness.deps;
    await deps.creditLedger.grant({
      userId,
      source: "manual",
      amountMillicredits: "1000000",
      reason: "session",
    });

    let activeRoute: "api_key" | "flow" = "api_key";
    deps.providerCredentials = {
      readActiveRoute: async () =>
        activeRoute === "api_key"
          ? {
              route: "api_key",
              credential: { id: "cred-1", version: 1, status: "accepted" },
            }
          : { route: "flow" },
      decryptApiKey: async (_u, _p, id) =>
        id === "cred-1" ? { apiKey: "sk-ant-pinned-v1", version: 1, status: "accepted" } : null,
      markStatusIfVersion: vi.fn(async () => true),
    };

    const summaryFundings: string[] = [];
    const realSummarizer = createConversationSummarizer({
      keepOpenInstructions: keepOpenInstructions(numberedView),
      gateway: deps.gateway,
      modelCall: deps.modelCall,
      eventSink: deps.eventSink,
      prefixCacheStateFor: async () => ({ state: "warm", reason: "reusable_prefix" }),
      modelRequestDebug: deps.modelRequestDebug,
      toolRegistry: deps.toolRegistry,
      compactionPolicyFor: deps.compactionPolicyFor,
      config: { model: "claude-opus-5-5" },
    });
    deps.summarizer = {
      ...realSummarizer,
      async summarize(summarizeInput) {
        summaryFundings.push(summarizeInput.funding);
        return realSummarizer.summarize(summarizeInput);
      },
    };

    // Seed two completed exchanges so automatic overflow compaction has earlier history to compact.
    harness.rawGateway.stream = async function* () {
      yield {
        type: "end",
        result: {
          content: [{ type: "text", text: "Earlier chapter draft complete." }],
          toolCalls: [],
          finishReason: "end_turn",
          usage: { inputTokens: 100, outputTokens: 20 },
          model: "claude-opus-5-5",
          provider: "anthropic",
        },
      };
    };
    for (const prompt of ["old history ".repeat(1500), "Draft chapter two."]) {
      const prior = await harness.orchestrator.prepare({
        threadId: thread.id,
        userText: prompt,
      });
      expect((await prior.execute()).status).toBe("complete");
    }

    const seenCalls: Array<{ model: string | undefined; apiKey: string | undefined }> = [];
    let overflowed = false;
    harness.rawGateway.stream = async function* (request) {
      const auth = request.auth?.anthropic;
      seenCalls.push({
        model: request.model,
        apiKey: auth && "apiKey" in auth ? auth.apiKey : undefined,
      });
      if (request.model === "gpt-5.6-luna") {
        yield {
          type: "end",
          result: {
            content: [{ type: "text", text: "Summary of chapter one." }],
            toolCalls: [],
            finishReason: "end_turn",
            usage: { inputTokens: 80, outputTokens: 15 },
            model: "gpt-5.6-luna",
            provider: "openai",
          },
        };
        return;
      }
      if (!overflowed) {
        overflowed = true;
        // Writer pauses their key while the initial BYO call is in flight.
        activeRoute = "flow";
        yield {
          type: "error",
          code: "context_overflow",
          message: "Provider window exceeded",
          retryable: false,
        };
        return;
      }
      yield {
        type: "end",
        result: {
          content: [{ type: "text", text: "Continued after compaction." }],
          toolCalls: [],
          finishReason: "end_turn",
          usage: { inputTokens: 90, outputTokens: 20 },
          model: "claude-opus-5-5",
          provider: "anthropic",
        },
      };
    };

    const balanceBefore = await deps.creditLedger.getBalance({ userId });
    const run = await harness.orchestrator.prepare({
      threadId: thread.id,
      userText: "Continue to chapter two.",
    });
    const outcome = await run.execute();
    const balanceAfter = await deps.creditLedger.getBalance({ userId });

    expect(outcome.status).toBe("complete");
    expect(summaryFundings).toEqual(["flow_sponsored"]);
    expect(seenCalls).toEqual([
      { model: "claude-opus-5-5", apiKey: "sk-ant-pinned-v1" },
      { model: "gpt-5.6-luna", apiKey: undefined },
      { model: "claude-opus-5-5", apiKey: "sk-ant-pinned-v1" },
    ]);
    expect(balanceAfter).toEqual(balanceBefore);
  });

  it("inherits parent BYO payer on Anthropic subagent after parent pauses its key mid-turn", async () => {
    const repos = createDrizzleRepositoriesForTest(db);
    const { id: projectId, userId } = await seedThreadProject(db);
    const journal = createDrizzleEventJournalReader(db);
    const sink = createInMemoryEventSink();
    const parent = await repos.threads.create({
      aiWriteMode: "direct",
      userId,
      projectId,
    });
    const boundThreadIds = new Set<ThreadId>([parent.id]);
    const claudeGateway = createInertGateway("claude-opus-5-5");
    claudeGateway.listModels = () => [
      {
        id: "claude-opus-5-5",
        provider: "anthropic",
        wire: "anthropic",
        displayName: "Claude Opus",
        tokenizer: "anthropic",
        contextWindow: 200_000,
        maxOutputTokens: 8_192,
        reasoning: { efforts: [] },
        inputModalities: ["text"],
        promptCache: { kind: "explicit", shortTtlSeconds: 300, longTtlSeconds: 3600 },
      },
    ];
    const harness = createRuntimeHarness(db, {
      repos,
      gateway: claudeGateway,
      eventSink: sink,
      headSeq: (id) => journal.headSeq(id),
      boundThreads: () => [...boundThreadIds],
    });
    const deps = harness.deps;
    await deps.creditLedger.grant({
      userId,
      source: "manual",
      amountMillicredits: "1000000",
      reason: "session",
    });

    let activeRoute: "api_key" | "flow" = "api_key";
    deps.providerCredentials = {
      readActiveRoute: async () =>
        activeRoute === "api_key"
          ? {
              route: "api_key",
              credential: { id: "cred-1", version: 1, status: "accepted" },
            }
          : { route: "flow" },
      decryptApiKey: async (_u, _p, id) =>
        id === "cred-1" ? { apiKey: "sk-ant-pinned-v1", version: 1, status: "accepted" } : null,
      markStatusIfVersion: vi.fn(async () => true),
    };

    const seenCalls: Array<{ who: "parent" | "child"; apiKey: string | undefined }> = [];
    let childTurnId: TurnId | undefined;
    const balanceBefore = await deps.creditLedger.getBalance({ userId });
    const parentRun = await harness.orchestrator.prepare({
      threadId: parent.id,
      userText: "Spawn a child.",
    });
    const child = await repos.threads.createSubagent({
      id: crypto.randomUUID() as ThreadId,
      userId,
      projectId,
      aiWriteMode: "direct",
      parentThreadId: parent.id,
      rootThreadId: parent.rootThreadId,
      originTurnId: parentRun.executionTurnId,
      spawnDepth: 1,
      title: "Anthropic child",
      spawnStatus: "running",
    });
    boundThreadIds.add(child.id);

    harness.rawGateway.stream = async function* (request) {
      const isParent = request.correlation?.threadId === parent.id;
      const auth = request.auth?.anthropic;
      seenCalls.push({
        who: isParent ? "parent" : "child",
        apiKey: auth && "apiKey" in auth ? auth.apiKey : undefined,
      });
      if (isParent) {
        // Writer pauses key while parent holds its lease, before the child is admitted.
        activeRoute = "flow";
        const childRun = await harness.orchestrator.prepare({
          threadId: child.id,
          userText: "Child work",
          child: {
            parentThreadId: parent.id,
            parentExecutionId: parentRun.executionId,
            background: false,
            origin: "spawn",
            sender: { ref: parent.ref, title: parent.title },
          },
          executionReport: {
            correlation: {
              origin: "spawn",
              deliveryMode: "direct",
              callerThreadId: parent.id,
              callerTurnId: parentRun.executionTurnId,
              toolCallId: "spawn-call-1",
              cardBlockId: null,
            },
          },
        });
        childTurnId = childRun.executionTurnId;
        const childOutcome = await childRun.execute();
        expect(childOutcome.status).toBe("complete");
      }
      yield {
        type: "end",
        result: {
          content: [{ type: "text", text: "done" }],
          toolCalls: [],
          finishReason: "end_turn",
          usage: { inputTokens: 100, outputTokens: 10 },
          model: "claude-opus-5-5",
          provider: "anthropic",
        },
      };
    };

    const parentOutcome = await parentRun.execute();
    const balanceAfter = await deps.creditLedger.getBalance({ userId });
    const childResponses = childTurnId ? await repos.modelResponses.listByTurn(childTurnId) : [];

    expect(parentOutcome.status).toBe("complete");
    expect(seenCalls).toEqual([
      { who: "parent", apiKey: "sk-ant-pinned-v1" },
      { who: "child", apiKey: "sk-ant-pinned-v1" },
    ]);
    expect(childResponses.map((row) => row.millicredits)).toEqual(["0"]);
    expect(balanceAfter).toEqual(balanceBefore);
  });
});
