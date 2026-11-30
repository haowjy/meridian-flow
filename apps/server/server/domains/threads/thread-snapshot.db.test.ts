import type { ThreadId } from "@meridian/contracts/runtime";
import { describe, expect, it } from "vitest";
import { useRollbackTestDatabase } from "../../test-support/drizzle-reset.js";
import { EMPTY_RUN_STATE } from "../../test-support/run-state.js";
import { seedThreadProject } from "../../test-support/thread-fixtures.js";
import { createDrizzleRepositoriesForTest } from "../../test-support/thread-repositories.js";
import type { ThreadEventHub } from "./thread-event-hub.js";
import { buildThreadSnapshot } from "./thread-snapshot.js";

const database = useRollbackTestDatabase();

function stubHub(): ThreadEventHub {
  return {
    async headSeq() {
      return 0n;
    },
    async readModelProjectionWatermark() {
      return 0n;
    },
  } as unknown as ThreadEventHub;
}

describe("buildThreadSnapshot ancestors", () => {
  it("aggregates all billed calls and reflects the next persisted response in a fresh snapshot", async () => {
    const project = await seedThreadProject(database.current);
    const repos = createDrizzleRepositoriesForTest(database.current);
    const thread = await repos.threads.create({
      aiWriteMode: "direct",
      userId: project.userId,
      projectId: project.id,
      title: "Muse chat",
    });
    const firstTurn = await repos.turns.create({
      threadId: thread.id as ThreadId,
      role: "assistant",
      origin: "assistant",
      status: "complete",
    });
    await repos.modelResponses.create({
      turnId: firstTurn.id,
      sequence: 0,
      provider: "test",
      model: "m",
      priceSource: "unknown",
      requestMessageCount: 1,
      predictedCacheState: "cold",
      predictedCacheReason: "facts_unavailable",
      inputTokens: 100,
      cacheReadTokens: 40,
      cacheWriteTokens: 10,
      outputTokens: 12,
    });
    const build = () =>
      buildThreadSnapshot(
        repos,
        stubHub(),
        {
          read: async () => ({ kind: "asleep" as const }),
          readRunningTurnId: async () => null,
          readMany: async () => new Map(),
          readRunState: async () => EMPTY_RUN_STATE,
        },
        thread.id as ThreadId,
      );
    expect((await build()).threadUsage).toEqual({
      inputTokens: 100,
      cacheReadTokens: 40,
      cacheReportedInputTokens: 100,
      cacheReportedCalls: 1,
      cacheWriteTokens: 10,
      outputTokens: 12,
      cacheResets: 0,
    });

    const branchedTurn = await repos.turns.create({
      threadId: thread.id as ThreadId,
      prevTurnId: firstTurn.id,
      role: "assistant",
      origin: "assistant",
      status: "complete",
    });
    await repos.modelResponses.create({
      turnId: branchedTurn.id,
      sequence: 0,
      provider: "test",
      model: "m",
      priceSource: "unknown",
      requestMessageCount: 1,
      predictedCacheState: "cold",
      predictedCacheReason: "facts_unavailable",
      inputTokens: 300,
      cacheReadTokens: 40,
      outputTokens: 20,
      cacheReset: true,
    });
    await repos.modelResponses.create({
      turnId: branchedTurn.id,
      sequence: 1,
      provider: "provider-without-cache-reporting",
      model: "m",
      priceSource: "unknown",
      requestMessageCount: 1,
      predictedCacheState: "cold",
      predictedCacheReason: "facts_unavailable",
      inputTokens: 100,
      outputTokens: 4,
      cacheReadTokens: null,
    });
    expect((await build()).threadUsage).toEqual({
      inputTokens: 500,
      cacheReadTokens: 80,
      cacheReportedInputTokens: 400,
      cacheReportedCalls: 2,
      cacheWriteTokens: 10,
      outputTokens: 36,
      cacheResets: 1,
    });

    const child = await repos.threads.createSubagent({
      aiWriteMode: "direct",
      userId: project.userId,
      projectId: project.id,
      parentThreadId: thread.id as ThreadId,
      rootThreadId: thread.id as ThreadId,
      spawnDepth: 1,
      title: "Child",
      originTurnId: branchedTurn.id,
    });
    const childTurn = await repos.turns.create({
      threadId: child.id as ThreadId,
      role: "assistant",
      origin: "assistant",
      status: "complete",
    });
    await repos.modelResponses.create({
      turnId: childTurn.id,
      sequence: 0,
      provider: "test",
      model: "m",
      priceSource: "unknown",
      requestMessageCount: 1,
      predictedCacheState: "cold",
      predictedCacheReason: "facts_unavailable",
      inputTokens: 50,
      cacheReadTokens: 20,
      outputTokens: 5,
    });
    expect((await build()).threadUsage).toMatchObject({ inputTokens: 500, cacheResets: 1 });
  });
});
