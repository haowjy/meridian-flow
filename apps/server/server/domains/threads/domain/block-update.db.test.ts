import { describe, expect, it } from "vitest";
import { useRollbackTestDatabase } from "../../../test-support/drizzle-reset.js";
import { seedThreadProject } from "../../../test-support/thread-fixtures.js";
import { createDrizzleRepositoriesForTest } from "../../../test-support/thread-repositories.js";
import { projectReadModelEvent } from "./read-model-projector.js";

const database = useRollbackTestDatabase();

describe("block.updated", () => {
  it("preserves card placement and rejects a missing target", async () => {
    const repos = createDrizzleRepositoriesForTest(database.current);
    const { id: projectId, userId } = await seedThreadProject(database.current);
    const thread = await repos.threads.create({
      aiWriteMode: "direct",
      userId,
      projectId,
    });
    const turn = await repos.turns.create({
      threadId: thread.id,
      role: "assistant",
      origin: "assistant",
    });
    const card = await repos.blocks.create({
      turnId: turn.id,
      blockType: "custom",
      sequence: 3,
      content: { status: "running" },
    });
    const block = {
      id: card.id,
      turnId: turn.id,
      sequence: 3,
      blockType: "custom" as const,
      content: { status: "completed" },
      status: "complete" as const,
    };
    await projectReadModelEvent(repos, { type: "block.updated", block });
    expect(await repos.blocks.findById(card.id)).toMatchObject({
      id: card.id,
      turnId: turn.id,
      sequence: 3,
      content: { status: "completed" },
    });
    await expect(
      projectReadModelEvent(repos, {
        type: "block.updated",
        block: { ...block, id: crypto.randomUUID() },
      }),
    ).rejects.toThrow("Cannot replace missing block");
    expect(await repos.blocks.listByTurn(turn.id)).toHaveLength(1);
  });
});
