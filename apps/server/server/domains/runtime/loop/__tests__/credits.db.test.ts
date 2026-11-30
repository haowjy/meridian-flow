import type { Gateway, GenerateResult, StreamEvent } from "@meridian-flow/runtime/gateway";
import { describe, expect, it } from "vitest";
import { useCommittedThreadDatabase } from "../../../../test-support/drizzle-reset.js";
import { runtimeScenario } from "./runtime-harness.js";
import { gatewayStubDefaults, scriptedGateway } from "./test-gateway.js";

const db = useCommittedThreadDatabase();

function pricedTextResult(text = "done"): GenerateResult {
  return {
    content: [{ type: "text", text }],
    toolCalls: [],
    finishReason: "end_turn",
    usage: { inputTokens: 100_000, outputTokens: 1_650_000 },
    model: "gpt-5.6-luna",
    provider: "openai",
  };
}

describe("runtime credits", () => {
  it("records a drain's credit refusal without creating a reply, then clears it on start", async () => {
    let allowed = false;
    const rig = await runtimeScenario(db, {
      gateway: scriptedGateway(),
      billingUsage: {
        async canStartTurn() {
          return allowed;
        },
        async canContinueModelCall() {
          return true;
        },
        async reserveModelCall() {
          return { release() {} };
        },
        async debit() {
          return { transactionId: "debit" };
        },
      },
    });
    const row = await rig.inbox.enqueue({
      threadId: rig.thread.id,
      intent: "message",
      provenance: { kind: "writer", actorId: rig.userId },
      body: { kind: "text", text: "kept" },
      idempotencyKey: "kept",
    });
    await expect(
      rig.orchestrator.prepare({ threadId: rig.thread.id, drain: true }),
    ).rejects.toMatchObject({ code: "credits_exhausted" });
    expect((await rig.delivery.readPendingProjection(rig.thread.id)).blocked).toEqual({
      reason: "credits_exhausted",
    });
    expect(
      (await rig.repos.turns.listByThread(rig.thread.id)).filter(
        (turn) => turn.role === "assistant",
      ),
    ).toHaveLength(0);
    allowed = true;
    const run = await rig.orchestrator.prepare({ threadId: rig.thread.id, drain: true });
    expect((await rig.delivery.readPendingProjection(rig.thread.id)).blocked).toBeUndefined();
    expect((await rig.delivery.selectPending(rig.thread.id)).map((item) => item.id)).toContain(
      row.id,
    );
    await run.execute();
  });
  it("refuses a new reply after billing has pushed the balance below zero", async () => {
    const gateway: Gateway = {
      ...gatewayStubDefaults,
      async *stream(): AsyncGenerator<StreamEvent> {
        yield { type: "end", result: pricedTextResult() };
      },
    };
    const { userId, thread, creditLedger, orchestrator } = await runtimeScenario(db, {
      gateway,
      creditsMillicredits: "200000",
    });

    const completed = await (
      await orchestrator.prepare({ threadId: thread.id, userText: "first" })
    ).execute();
    expect(completed.status).toBe("complete");
    expect(await creditLedger.getBalance({ userId })).toBe("170000");

    const second = await (
      await orchestrator.prepare({ threadId: thread.id, userText: "second" })
    ).execute();
    expect(second.status).toBe("complete");
    expect(await creditLedger.getBalance({ userId })).toBe("-60000");

    await expect(
      orchestrator.prepare({ threadId: thread.id, userText: "third" }),
    ).rejects.toMatchObject({
      code: "credits_exhausted",
      retryable: false,
      source: "system",
    });
  });
});
