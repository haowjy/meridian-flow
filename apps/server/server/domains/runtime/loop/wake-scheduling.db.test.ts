import type { ThreadId } from "@meridian/contracts/runtime";
import type { Gateway } from "@meridian-flow/runtime/gateway";
import { describe, expect, it } from "vitest";
import { useCommittedThreadDatabase } from "../../../test-support/drizzle-reset.js";
import { listLocalConversationTurns } from "../../../test-support/thread-repositories.js";
import { runtimeScenario } from "./__tests__/runtime-harness.js";
import { gatewayStubDefaults } from "./__tests__/test-gateway.js";
import type { MessageDraft } from "./ports.js";

const db = useCommittedThreadDatabase();

function textResult() {
  return {
    content: [{ type: "text" as const, text: "done" }],
    toolCalls: [],
    finishReason: "end_turn" as const,
    usage: { inputTokens: 1000000, outputTokens: 1000000 },
    model: "gpt-5.6-luna",
    provider: "openai",
  };
}

function textGateway(): Gateway {
  return {
    ...gatewayStubDefaults,
    async *stream() {
      yield { type: "end" as const, result: textResult() };
    },
  };
}

function message(key: string, threadId: ThreadId, actorId: string): MessageDraft {
  return {
    threadId,
    intent: "message",
    provenance: { kind: "writer", actorId },
    body: { kind: "text", text: key },
    idempotencyKey: key,
  };
}

describe("wake run", () => {
  it("rereads after an empty run when a message arrives under its claim", async () => {
    const rig = await runtimeScenario(db, { gateway: textGateway() });
    const settle = rig.delivery.settleStaleExecution.bind(rig.delivery);
    let injected = false;
    rig.delivery.settleStaleExecution = async (threadId) => {
      await settle(threadId);
      if (injected) return;
      injected = true;
      await rig.inbox.enqueue(message("arrived during empty run", rig.thread.id, rig.userId));
    };
    await expect(rig.startDrain(rig.thread.id)).resolves.toBeUndefined();
    await rig.untilSettled();
    expect(await listLocalConversationTurns(rig.repos, rig.thread.id)).toHaveLength(2);
    expect(await rig.inbox.selectPending(rig.thread.id)).toEqual([]);
  });
  it("does not reread after a real setup error", async () => {
    const rig = await runtimeScenario(db, { gateway: textGateway() });
    const messageRow = await rig.inbox.enqueue(
      message("wait for recovery", rig.thread.id, rig.userId),
    );
    const startExecution = rig.runClaim.startExecution.bind(rig.runClaim);
    let starts = 0;
    rig.runClaim.startExecution = async (...args) => {
      starts += 1;
      return startExecution(...args);
    };
    rig.delivery.settleStaleExecution = async () => {
      throw new Error("orphan repair unavailable");
    };
    await expect(rig.startDrain(rig.thread.id)).rejects.toThrow("orphan repair unavailable");
    expect(starts).toBe(1);
    expect(await rig.inbox.selectPending(rig.thread.id)).toMatchObject([{ id: messageRow.id }]);
    expect(await rig.runClaim.holder(rig.thread.id)).toBeNull();
  });
});
