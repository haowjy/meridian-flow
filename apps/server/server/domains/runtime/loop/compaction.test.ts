import type { ThreadId } from "@meridian/contracts/runtime";
import type { Block, JsonObject, Thread, Turn } from "@meridian/contracts/threads";
import { describe, expect, it } from "vitest";
import { compactionPolicyFor } from "../../../lib/gateway/model-catalog.js";
import { MODEL_REGISTRY } from "../../../lib/gateway/registry.js";
import { compactionTurnMetadata } from "../../threads/index.js";
import { decideCompaction } from "./compaction/decision.js";
import {
  CJK_CODE_POINT_TOKEN_RATES,
  type CompactionPolicy,
  estimateRequestTokens,
  planCompaction,
  projectActiveHistoryWithBakes,
  resolveCompactionTrigger,
} from "./compaction/index.js";
import { buildContext } from "./context-builder.js";
import { messageTurnFor } from "./inbox-context.js";
import type { InboxMessage } from "./ports.js";

const noPromptBakes = { findById: async () => null };

const THREAD_ID = "thread-1" as ThreadId;

function turn(id: string, position: number, role: Turn["role"], extra: Partial<Turn> = {}): Turn {
  return {
    id,
    threadId: THREAD_ID,
    position,
    prevTurnId: null,
    parentTurnId: null,
    role,
    origin: role === "user" ? "writer" : role === "assistant" ? "assistant" : "system",
    writeMode: null,
    status: "complete",
    promptBakeId: null,
    finishReason: role === "assistant" ? "end_turn" : null,
    inputTokens: 0,
    outputTokens: 0,
    totalCostUsd: "0",
    responseCount: 0,
    usage: null,
    error: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:00:00.000Z",
    blocks: [],
    executionId: null,
    reservedForUserTurnIds: [],
    delivery: null,
    forgottenBy: null,
    siblingIds: [],
    responses: [],
    ...extra,
  };
}

function block(
  id: string,
  turnId: string,
  sequence: number,
  blockType: Block["blockType"],
  content: Block["content"],
  textContent?: string,
): Block {
  return {
    id,
    turnId,
    responseId: null,
    blockType,
    sequence,
    content,
    textContent,
    status: "complete",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function thread(ref: string | null = "c12"): Thread {
  return {
    id: THREAD_ID,
    projectId: "project-1",
    workId: null,
    draftId: "lineagedrft1",
    aiWriteMode: "direct",
    effectiveAiWriteMode: "direct",
    userId: "user-1",
    kind: "primary",
    title: null,
    ref,
    initialPromptBakeId: null,
    agentDefinitionRevisionId: null,
    agentName: null,
    overrides: { model: null, effort: null },
    nextSeq: "0",
    activeLeafTurnId: null,
    parentThreadId: null,
    originType: null,
    originTurnId: null,
    rootThreadId: THREAD_ID,
    spawnDepth: 0,
    spawnStatus: null,
    totalCostUsd: "0",
    turnCount: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    lastActivityAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
  };
}

function inboxMessage(
  id: string,
  provenance: InboxMessage["provenance"],
  body: InboxMessage["body"] = { kind: "text", text: id },
): InboxMessage {
  return {
    id,
    threadId: THREAD_ID,
    seq: 1,
    intent: "message",
    provenance,
    body,
    idempotencyKey: `idem-${id}`,
    enqueuedAt: "2026-01-01T00:00:00.000Z",
    deliveredAt: null,
  };
}

function compactionTurn(
  id: string,
  position: number,
  cutTurnId: string,
  pinnedRequestTurnId: string,
  status: Turn["status"] = "complete",
  extra: Partial<Turn> = {},
): Turn {
  return turn(id, position, "compaction", {
    origin: "system",
    status,
    metadata: compactionTurnMetadata({
      compactedThrough: { turnId: cutTurnId },
      pinnedRequestTurnIds: [pinnedRequestTurnId],
    }),
    ...extra,
  });
}

function compactionBlock(
  id: string,
  turnId: string,
  summary = "The heroine exposed the forged record.",
): Block {
  return block(id, turnId, 0, "custom", {
    kind: "compaction",
    props: {
      summary,
      excludedTurnCount: 3,
      tokensBefore: 900,
      tokensAfter: 80,
      model: "fixture-model",
    },
  });
}

const DEFAULT_POLICY: CompactionPolicy = {
  budgetTokens: 400_000,
  outputReserveCeilingTokens: 65_536,
  wrapUpRoomFraction: 0.5,
};

describe("resolveCompactionTrigger", () => {
  it("computes warn, compact, and hard-fit thresholds from the policy without double subtraction", () => {
    expect(
      resolveCompactionTrigger({
        contextWindow: 1_000_000,
        maxOutputTokens: 128_000,
        policy: DEFAULT_POLICY,
      }),
    ).toEqual({
      warnThresholdTokens: 301_696,
      compactThresholdTokens: 334_464,
      hardFitLimitTokens: 934_464,
      outputReserveTokens: 65_536,
    });

    expect(
      resolveCompactionTrigger({
        contextWindow: 272_000,
        maxOutputTokens: 128_000,
        policy: DEFAULT_POLICY,
      }),
    ).toEqual({
      warnThresholdTokens: 173_696,
      compactThresholdTokens: 206_464,
      hardFitLimitTokens: 206_464,
      outputReserveTokens: 65_536,
    });

    expect(
      resolveCompactionTrigger({
        contextWindow: 200_000,
        maxOutputTokens: 65_536,
        policy: DEFAULT_POLICY,
      }),
    ).toEqual({
      warnThresholdTokens: 101_696,
      compactThresholdTokens: 134_464,
      hardFitLimitTokens: 134_464,
      outputReserveTokens: 65_536,
    });

    expect(
      resolveCompactionTrigger({
        contextWindow: 128_000,
        maxOutputTokens: 16_384,
        policy: DEFAULT_POLICY,
      }),
    ).toEqual({
      warnThresholdTokens: 103_424,
      compactThresholdTokens: 111_616,
      hardFitLimitTokens: 111_616,
      outputReserveTokens: 16_384,
    });

    expect(
      resolveCompactionTrigger({
        contextWindow: 4_000,
        maxOutputTokens: 8_000,
        policy: DEFAULT_POLICY,
      }),
    ).toEqual({
      warnThresholdTokens: 0,
      compactThresholdTokens: 0,
      hardFitLimitTokens: 0,
      outputReserveTokens: 8_000,
    });
  });

  it("leaves wrap-up room and hard-fit headroom on every registry model", () => {
    for (const { model } of MODEL_REGISTRY.providers.flatMap((p) => p.offerings)) {
      const policy = compactionPolicyFor(model.id);
      const trigger = resolveCompactionTrigger({
        contextWindow: model.contextWindow,
        maxOutputTokens: model.maxOutputTokens,
        policy,
      });
      const reserve = Math.min(model.maxOutputTokens, policy.outputReserveCeilingTokens);
      expect(trigger.outputReserveTokens, model.id).toBe(reserve);
      expect(trigger.hardFitLimitTokens, model.id).toBe(Math.max(0, model.contextWindow - reserve));
      expect(trigger.warnThresholdTokens, model.id).toBeGreaterThan(0);
      expect(trigger.compactThresholdTokens - trigger.warnThresholdTokens, model.id).toBe(
        Math.floor(reserve * policy.wrapUpRoomFraction),
      );
      expect(trigger.compactThresholdTokens, model.id).toBeLessThanOrEqual(
        trigger.hardFitLimitTokens,
      );
    }
  });
});

describe("decideCompaction repeated-compaction guard", () => {
  it("skips automatic compaction unless minimal tail leaves a full wrap-up room below warn, then compacts at hard fit", () => {
    const request = turn("req-1", 1, "user");
    const answer = turn("ans-1", 2, "assistant");
    const pinned = turn("req-2", 3, "user");
    const turns = [request, answer, pinned];
    const blocks = [
      block("b1", request.id, 0, "text", { text: "old ".repeat(200) }, "old ".repeat(200)),
      block("b2", answer.id, 0, "text", { text: "reply ".repeat(200) }, "reply ".repeat(200)),
      block("b3", pinned.id, 0, "text", { text: "pinned ".repeat(500) }, "pinned ".repeat(500)),
    ];
    const generateRequest = {
      ...buildContext({
        thread: thread(),
        turns,
        blocks,
        systemPrompt: "System prompt.",
      }),
      promptCacheRetention: "long" as const,
    };
    const tokensBefore = estimateRequestTokens({
      request: generateRequest,
      baseline: null,
      tokenizer: "anthropic",
    });

    // minimalTailTokens is ~1,800: below warn (2,000), but inside the 400-token wrap-up margin (2,000 - 400 = 1,600)
    const skippedNearWarn = decideCompaction({
      request: generateRequest,
      turns,
      activeHistory: { turns, blocks },
      blocks,
      triggerTokens: 2_000,
      tailBudgetBaseTokens: 2_400,
      fitLimitTokens: 10_000,
      mode: { kind: "auto", wrapUpDue: false },
      tokenizer: "anthropic",
      tokensBefore,
    });
    expect(skippedNearWarn).toEqual({ kind: "generate" });

    // Once tokensBefore reaches hardFit, compaction runs even when minimalTail exceeds hardFit
    const forcedAtHardFit = decideCompaction({
      request: generateRequest,
      turns,
      activeHistory: { turns, blocks },
      blocks,
      triggerTokens: 2_000,
      tailBudgetBaseTokens: 2_400,
      fitLimitTokens: 1_500,
      mode: { kind: "auto", wrapUpDue: false },
      tokenizer: "anthropic",
      tokensBefore: 2_500,
    });
    expect(forcedAtHardFit).toMatchObject({ kind: "compact", trigger: "auto" });

    // When a wrap-up marker was committed on the prior run, wrapUpDue compacts even inside the headroom margin
    const wrapUpDueCompacts = decideCompaction({
      request: generateRequest,
      turns,
      activeHistory: { turns, blocks },
      blocks,
      triggerTokens: 2_000,
      tailBudgetBaseTokens: 2_400,
      fitLimitTokens: 10_000,
      mode: { kind: "auto", wrapUpDue: true },
      tokenizer: "anthropic",
      tokensBefore: 1_500,
    });
    expect(wrapUpDueCompacts).toMatchObject({ kind: "compact", trigger: "auto" });

    // When nothing prior can be compacted, automatic turns still generate (never self-block on estimate)
    const singleTurnGenerate = decideCompaction({
      request: generateRequest,
      turns: [pinned],
      activeHistory: { turns: [pinned], blocks: [blocks[2]] },
      blocks: [blocks[2]],
      triggerTokens: 1_000,
      tailBudgetBaseTokens: 1_200,
      fitLimitTokens: 1_500,
      mode: { kind: "auto", wrapUpDue: false },
      tokenizer: "anthropic",
      tokensBefore: 2_500,
    });
    expect(singleTurnGenerate).toEqual({ kind: "generate" });

    // Only when the provider itself already returned context_overflow and nothing remains to compact do we return too_large
    const providerOverflowUncompactable = decideCompaction({
      request: generateRequest,
      turns: [pinned],
      activeHistory: { turns: [pinned], blocks: [blocks[2]] },
      blocks: [blocks[2]],
      triggerTokens: 1_000,
      tailBudgetBaseTokens: 1_200,
      fitLimitTokens: 1_500,
      mode: { kind: "overflow" },
      tokenizer: "anthropic",
      tokensBefore: 2_500,
    });
    expect(providerOverflowUncompactable).toMatchObject({ kind: "too_large" });

    // Manual /compact is never refused with context_too_large just because minimalTail exceeds fitLimit
    const manualAboveFit = decideCompaction({
      request: generateRequest,
      turns,
      activeHistory: { turns, blocks },
      blocks,
      triggerTokens: 2_000,
      tailBudgetBaseTokens: 2_400,
      fitLimitTokens: 1_500,
      mode: { kind: "manual", controlMessageId: "ctrl-1" },
      tokenizer: "anthropic",
      tokensBefore: 2_500,
    });
    expect(manualAboveFit).toMatchObject({ kind: "compact", trigger: "manual" });
    expect("refusal" in manualAboveFit ? manualAboveFit.refusal : undefined).toBeUndefined();
  });
});

describe("estimateRequestTokens", () => {
  it("applies the CJK family rate to reasoning and nested tool input/output strings", () => {
    const text = "中".repeat(100);
    const estimated = estimateRequestTokens({
      request: {
        messages: [
          {
            role: "assistant",
            content: [
              { type: "reasoning", text },
              {
                type: "tool_use",
                toolCallId: "call-1",
                toolName: "read",
                input: { chapter: text },
              },
            ],
          },
          {
            role: "tool",
            content: [
              {
                type: "tool_result",
                toolCallId: "call-1",
                content: [{ type: "text", text: JSON.stringify({ chapter: text }) }],
              },
            ],
          },
        ],
      },
      baseline: null,
      tokenizer: "deepseek",
    });
    expect(estimated).toBeGreaterThanOrEqual(
      3 * text.length * CJK_CODE_POINT_TOKEN_RATES.deepseek.han,
    );
  });
});

describe("planCompaction", () => {
  const estimate = (_turn: Turn, blocks: readonly Block[]) =>
    blocks.reduce((sum, entry) => {
      const content = entry.content as { tokens?: number } | null;
      return sum + (content?.tokens ?? 0);
    }, 0);

  it("cuts inside an assistant turn after a complete tool group and pins the request", () => {
    const request = turn("request", 1, "user", { blocks: [] });
    const assistantTurn = turn("assistant", 2, "assistant");
    const blocks = [
      block("old-text", assistantTurn.id, 0, "text", { tokens: 50 }, "earlier prose"),
      block("tool-use-1", assistantTurn.id, 1, "tool_use", { toolCallId: "call-1", tokens: 2 }),
      block("tool-result-1", assistantTurn.id, 2, "tool_result", {
        toolCallId: "call-1",
        tokens: 3,
      }),
      block("tool-use-2", assistantTurn.id, 3, "tool_use", { toolCallId: "call-2", tokens: 2 }),
      block("tool-result-2", assistantTurn.id, 4, "tool_result", {
        toolCallId: "call-2",
        tokens: 3,
      }),
      block("new-text", assistantTurn.id, 5, "text", { tokens: 5 }, "the latest continuation"),
    ];
    const plan = planCompaction({
      turns: [request, assistantTurn],
      blocks,
      fitLimitTokens: 100,
      tailBudgetBaseTokens: 100,
      fixedOverheadTokens: 0,
      tokenizer: "anthropic",
      estimateTurnTokens: estimate,
    });

    expect(plan.compactedThrough).toEqual({ turnId: assistantTurn.id, blockSequence: 2 });
    expect(plan.pinnedRequests.at(-1)?.id).toBe(request.id);
    expect(plan.retainedSuffix.map(({ blocks: kept }) => kept.map(({ id }) => id))).toEqual([
      [],
      ["tool-use-2", "tool-result-2", "new-text"],
    ]);
    expect(plan.minimalTailTokens).toBeLessThan(100);
  });

  it("includes system prompt and tool-schema overhead in minimalTailTokens", () => {
    const request = turn("request", 1, "user");
    const answer = turn("answer", 2, "assistant");
    const blocks = [
      block("request-text", request.id, 0, "text", { tokens: 8 }, "ask"),
      block("answer-text", answer.id, 0, "text", { tokens: 5 }, "reply"),
    ];
    const plan = planCompaction({
      turns: [request, answer],
      blocks,
      fitLimitTokens: 30,
      tailBudgetBaseTokens: 30,
      fixedOverheadTokens: 20,
      tokenizer: "anthropic",
      estimateTurnTokens: estimate,
    });

    expect(plan.minimalTailTokens).toBeGreaterThanOrEqual(30);
  });

  it("does not let an old tool group make forty later chat exchanges too large", async () => {
    const turns: Turn[] = [];
    const blocks: Block[] = [];
    const oldRequest = messageTurnFor(
      inboxMessage("old-request", { kind: "writer", actorId: "user-1" }),
      null,
      1,
    ).turn;
    const oldAnswer = turn("old-answer", 2, "assistant");
    turns.push(oldRequest, oldAnswer);
    blocks.push(
      block("old-use", oldAnswer.id, 0, "tool_use", { toolCallId: "historical-tool", input: {} }),
      block("old-result", oldAnswer.id, 1, "tool_result", {
        toolCallId: "historical-tool",
        content: [{ type: "text", text: "finished" }],
      }),
      block("old-answer-text", oldAnswer.id, 2, "text", { text: "old answer" }, "old answer"),
    );
    let position = 3;
    for (let exchange = 1; exchange <= 40; exchange++) {
      const request = messageTurnFor(
        inboxMessage(
          `request-${exchange}`,
          { kind: "writer", actorId: "user-1" },
          {
            kind: "text",
            text: `Writer request ${exchange}: continue the chapter with a concise beat.`,
          },
        ),
        null,
        position++,
      ).turn;
      const answer = turn(`answer-${exchange}`, position++, "assistant");
      turns.push(request, answer);
      blocks.push(
        block(
          `request-block-${exchange}`,
          request.id,
          0,
          "text",
          { text: `request ${exchange}` },
          `request ${exchange}`,
        ),
        block(
          `answer-block-${exchange}`,
          answer.id,
          0,
          "text",
          { text: `answer ${exchange}` },
          `answer ${exchange}`,
        ),
      );
    }
    const plan = planCompaction({
      turns,
      blocks,
      fitLimitTokens: 20_000,
      tailBudgetBaseTokens: 20_000,
      fixedOverheadTokens: 500,
      tokenizer: "anthropic",
    });
    expect(plan.minimalTailTokens).toBeLessThan(20_000);

    const compaction = compactionTurn(
      "old-tool-compaction",
      position,
      plan.compactedThrough?.turnId ?? oldAnswer.id,
      plan.pinnedRequests.at(-1)?.id ?? turns.at(-2)?.id ?? oldRequest.id,
    );
    const projected = await projectActiveHistoryWithBakes(
      [...turns, compaction],
      [...blocks, compactionBlock("summary", compaction.id)],
      "c20",
      noPromptBakes,
    );
    const context = buildContext({ thread: thread("c20"), ...projected });
    expect(context.messages.at(-1)?.role).toBe("assistant");
    expect(
      context.messages.every(
        (message, index, messages) =>
          !(message.role === "assistant" && messages[index - 1]?.role === "assistant"),
      ),
    ).toBe(true);
  });

  it("pins the last request across 2,000 default-estimated turns", () => {
    const turns: Turn[] = [];
    const blocks: Block[] = [];
    for (let index = 0; index < 2_000; index++) {
      const isRequest = index % 2 === 0;
      const item = turn(`turn-${index}`, index + 1, isRequest ? "user" : "assistant");
      turns.push(item);
      blocks.push(
        block(
          `block-${index}`,
          item.id,
          0,
          "text",
          { text: `content ${index}` },
          `content ${index}`,
        ),
      );
    }
    const plan = planCompaction({
      turns,
      blocks,
      fitLimitTokens: 1_000_000,
      tailBudgetBaseTokens: 1_000_000,
      fixedOverheadTokens: 5_000,
      tokenizer: "anthropic",
    });
    expect(plan.pinnedRequests.at(-1)?.id).toBe("turn-1998");
  });

  it("plans a second compaction only after the active compaction cut", async () => {
    const firstRequest = turn("first-request", 1, "user");
    const firstAnswer = turn("first-answer", 2, "assistant");
    const secondRequest = turn("second-request", 3, "user");
    const secondAnswer = turn("second-answer", 4, "assistant");
    const firstCompaction = compactionTurn("first-compaction", 5, firstAnswer.id, secondRequest.id);
    const turns = [firstRequest, firstAnswer, secondRequest, secondAnswer, firstCompaction];
    const blocks = [
      block("first-request-text", firstRequest.id, 0, "text", { text: "first" }, "first"),
      block("first-answer-text", firstAnswer.id, 0, "text", { text: "answer" }, "answer"),
      block("second-request-text", secondRequest.id, 0, "text", { text: "second" }, "second"),
      block("second-answer-text", secondAnswer.id, 0, "text", { text: "reply" }, "reply"),
      compactionBlock("first-summary", firstCompaction.id),
    ];
    const plan = planCompaction({
      turns,
      blocks,
      fitLimitTokens: 10_000,
      tailBudgetBaseTokens: 10_000,
      fixedOverheadTokens: 100,
      tokenizer: "anthropic",
    });
    expect(plan.outcome).toBe("planned");
    if (plan.outcome !== "planned") return;
    expect(plan.compactedThrough.turnId).not.toBe(firstAnswer.id);
    expect(plan.retainedSuffix.map(({ turn: retained }) => retained.id)).not.toContain(
      firstRequest.id,
    );
    expect(plan.retainedSuffix.map(({ turn: retained }) => retained.id)).not.toContain(
      firstAnswer.id,
    );

    const secondCompaction = compactionTurn(
      "second-compaction",
      6,
      plan.compactedThrough.turnId,
      (plan.pinnedRequests.at(-1) as Turn).id,
    );
    await expect(
      projectActiveHistoryWithBakes(
        [...turns, secondCompaction],
        [...blocks, compactionBlock("second-summary", secondCompaction.id)],
        "c100",
        noPromptBakes,
      ),
    ).resolves.toHaveProperty("turns");
  });
});

describe("projectActiveHistoryWithBakes", () => {
  it("throws instead of hiding malformed completed compactions", async () => {
    const malformed = compactionTurn("broken", 3, "request", "request", "complete", {
      metadata: { malformed: true } as JsonObject,
    });
    await expect(
      projectActiveHistoryWithBakes(
        [malformed],
        [compactionBlock("bad-props", malformed.id)],
        "c12",
        noPromptBakes,
      ),
    ).rejects.toThrow();

    const validMetadata = compactionTurn("bad-block", 3, "request", "request");
    const badProps = block("bad-props", validMetadata.id, 0, "custom", {
      kind: "compaction",
      props: { summary: "missing fields" },
    });
    await expect(
      projectActiveHistoryWithBakes([validMetadata], [badProps], "c12", noPromptBakes),
    ).rejects.toThrow();
  });

  it("projects a compaction whose pin and cut were handed back", async () => {
    const earlier = turn("earlier", 1, "user");
    const answer = turn("answer", 2, "assistant");
    const compaction = compactionTurn("c", 4, "gone", "gone", "complete", { prevTurnId: "gone" });
    const after = turn("after", 5, "user");
    const projected = await projectActiveHistoryWithBakes(
      [earlier, answer, compaction, after],
      [compactionBlock("summary", compaction.id)],
      "c12",
      noPromptBakes,
    );
    expect(projected.turns.map((projectedTurn) => projectedTurn.id)).toEqual([
      "c:summary",
      "after",
    ]);

    const alone = compactionTurn("c2", 4, "gone", "gone", "complete", { prevTurnId: "gone" });
    const emptied = await projectActiveHistoryWithBakes(
      [alone, turn("after2", 5, "user")],
      [compactionBlock("summary2", alone.id)],
      "c12",
      noPromptBakes,
    );
    expect(emptied.turns.map((projectedTurn) => projectedTurn.id)).toEqual([
      "c2:summary",
      "after2",
    ]);
  });
});

describe("compaction-owned elisions", () => {
  it("substitutes only the active complete C retained tail, never later blocks", async () => {
    const old = turn("old", 0, "user");
    const pin = turn("pin", 1, "user");
    const reply = turn("reply", 2, "assistant");
    const c = compactionTurn("c", 3, "old", "pin");
    const late = turn("late", 4, "assistant");
    const raw = {
      toolCallId: "call",
      toolName: "write",
      content: [{ type: "text", text: "STALE" }],
    };
    const replacement = { ...raw, content: [{ type: "text", text: "FROZEN STUB" }] };
    c.metadata = {
      ...(c.metadata as JsonObject),
      elisions: [
        {
          blockId: "read",
          treatment: "stale_read",
          uris: ["manuscript/chapter"],
          content: replacement,
        },
        { blockId: "late-read", treatment: "stale_read", uris: [], content: replacement },
      ],
    };
    const reshown = {
      type: "reference",
      kind: "document",
      text: "manuscript/chapter",
      documentId: "00000000-0000-4000-8000-000000000001",
      uri: "manuscript/chapter",
      read: { result: "CURRENT CHAPTER", revision: "r1" },
    };
    const blocks = [
      block("read", "reply", 0, "tool_result", raw),
      block("late-read", "late", 0, "tool_result", raw),
      compactionBlock("summary", c.id, "Summary"),
      { ...block("reshown", c.id, 1, "text", reshown), textContent: "manuscript/chapter" },
    ];
    const projected = await projectActiveHistoryWithBakes(
      [old, pin, reply, c, late],
      blocks,
      "c1",
      noPromptBakes,
    );
    expect(projected.blocks.find((b) => b.id === "read")?.content).toEqual(replacement);
    expect(projected.blocks.find((b) => b.id === "late-read")?.content).toEqual(raw);
    expect([...projected.creditedBlockIds].sort()).toEqual(["late-read", "reshown"]);
    expect(projected.blocks.find((b) => b.id === "reshown")?.turnId).toBe("c:summary");
    expect(JSON.stringify(buildContext({ thread: thread("c1"), ...projected }).messages)).toContain(
      JSON.stringify(
        'Read result for {"path":"manuscript/chapter"}, re-shown after the summary:\nCURRENT CHAPTER',
      ).slice(1, -1),
    );
    for (const status of ["pending", "error", "cancelled"] as const) {
      const uncompacted = await projectActiveHistoryWithBakes(
        [old, pin, reply, { ...c, status }, late],
        blocks,
        "c1",
        noPromptBakes,
      );
      expect(uncompacted.blocks).toEqual(blocks);
      expect(uncompacted.creditedBlockIds).toEqual(new Set(blocks.map((b) => b.id)));
    }
    const next = compactionTurn("next", 6, "old", "pin");
    expect(
      (
        await projectActiveHistoryWithBakes(
          [old, pin, reply, c, late, next],
          [...blocks, compactionBlock("next-summary", next.id, "Next summary")],
          "c1",
          noPromptBakes,
        )
      ).blocks.find((b) => b.id === "read")?.content,
    ).toEqual(raw);
  });
});
