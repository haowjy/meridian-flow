import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import { NO_OVERRIDES } from "@meridian/contracts/threads";
import { describe, expect, it } from "vitest";
import { useRollbackTestDatabase } from "../test-support/drizzle-reset.js";
import { seedThreadProject } from "../test-support/thread-fixtures.js";
import { createDrizzleRepositoriesForTest } from "../test-support/thread-repositories.js";
import { handleReadThreadTranscript } from "./thread-transcript-route.js";

const database = useRollbackTestDatabase();

describe("handleReadThreadTranscript", () => {
  it("404s another owner and serves whole inherited turns from a trashed source", async () => {
    const { id: PROJECT_ID, userId: USER_ID } = await seedThreadProject(database.current);
    const repos = createDrizzleRepositoriesForTest(database.current);
    const source = await repos.threads.create({
      aiWriteMode: "direct",
      id: "00000000-0000-4000-8000-0000000006c1" as ThreadId,
      projectId: PROJECT_ID,
      userId: USER_ID,
      title: "Source transcript",
    });
    const cutoff = await repos.turns.create({
      threadId: source.id as ThreadId,
      role: "user",
      origin: "writer",
      status: "complete",
    });
    const block = await repos.blocks.create({
      turnId: cutoff.id as TurnId,
      blockType: "reasoning",
      sequence: 0,
      content: { text: "hidden provider detail", providerOptions: { private: true } },
    });
    const local = await repos.threads.createDerivedPrimary({
      overrides: NO_OVERRIDES,
      aiWriteMode: "direct",
      id: "00000000-0000-4000-8000-0000000006c2" as ThreadId,
      userId: USER_ID,
      projectId: PROJECT_ID,
      workId: null,
      source,
      originType: "fork",
      originTurnId: cutoff.id as TurnId,
    });
    await repos.turns.create({
      threadId: local.thread.id as ThreadId,
      prevTurnId: cutoff.id as TurnId,
      role: "assistant",
      origin: "assistant",
      status: "complete",
    });
    await repos.transaction(() => repos.threads.setTrashState(source.id as ThreadId, "deleted"), {
      label: "thread.trash",
      projectId: PROJECT_ID,
    });
    const routeDeps = {
      repos,
      threads: repos.threads,
    };

    await expect(
      handleReadThreadTranscript(routeDeps, {
        threadId: local.thread.id,
        userId: "another-writer" as never,
        query: { range: "inherited", unit: "turn", order: "oldest_first" },
      }),
    ).rejects.toMatchObject({ statusCode: 404 });

    const response = await handleReadThreadTranscript(routeDeps, {
      threadId: local.thread.id,
      userId: USER_ID,
      query: { range: "inherited", unit: "turn", order: "oldest_first" },
    });
    expect(response.entries.map((entry) => entry.turn.id)).toEqual([cutoff.id]);
    expect(response.entries[0]?.blocks).toEqual([
      expect.objectContaining({
        id: block.id,
        content: { text: "hidden provider detail" },
      }),
    ]);
    expect(response.owners).toEqual([
      expect.objectContaining({ threadId: source.id, trashed: true }),
    ]);
  });
});
