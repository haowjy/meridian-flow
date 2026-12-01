import { NO_OVERRIDES } from "@meridian/contracts/threads";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDrizzleGivenAddresses } from "../../../runtime/index.js";
import {
  resetThreadWorkRaceFixture,
  THREAD_WORK_RACE,
} from "../../test-support/thread-work-postgres-harness.js";

const RUN = process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true";
const DATABASE_URL = process.env.DATABASE_URL;
if (!RUN || !DATABASE_URL) describe.skip("thread root persistence (postgres)", () => {});
else
  describe("thread root persistence (postgres)", async () => {
    const { createDb } = await import("@meridian/database");
    const schema = await import("@meridian/database/schema");
    const { eq } = await import("drizzle-orm");
    const { createDrizzleRepositoriesForTest } = await import(
      "../../../../test-support/thread-repositories.js"
    );
    const { createDrizzleTopPrimaryChatResolver } = await import("./top-primary-chat.js");
    const db = createDb(DATABASE_URL, { max: 4 });
    const repos = createDrizzleRepositoriesForTest(db);
    const ids = THREAD_WORK_RACE;
    let originTurnId = "";

    beforeEach(async () => {
      await resetThreadWorkRaceFixture(db);
      originTurnId = (
        await repos.turns.create({
          threadId: ids.threadId,
          role: "assistant",
          origin: "assistant",
          status: "complete",
        })
      ).id;
    });
    afterAll(() => db.close());

    async function persistedRoot(threadId: string) {
      const [row] = await db
        .select({ rootThreadId: schema.threads.rootThreadId })
        .from(schema.threads)
        .where(eq(schema.threads.id, threadId));
      return row?.rootThreadId ?? null;
    }

    it("roots an organic primary at itself", async () => {
      const created = await repos.threads.create({
        aiWriteMode: "direct",
        userId: ids.userId,
        projectId: ids.projectId,
        title: "Organic root",
      });
      expect(await persistedRoot(created.id)).toBe(created.id);
    });

    it("persists a fork in the source's lineage and a handoff in its own", async () => {
      const subagent = await repos.threads.createSubagent({
        aiWriteMode: "direct",
        userId: ids.userId,
        projectId: ids.projectId,
        workId: ids.noWorkId,
        parentThreadId: ids.threadId,
        rootThreadId: ids.threadId,
        originTurnId: originTurnId as never,
        spawnDepth: 2,
      });
      const sourceTurn = await repos.turns.create({
        threadId: subagent.id,
        role: "assistant",
        origin: "assistant",
        status: "complete",
      });
      const { thread: fork } = await repos.threads.createDerivedPrimary({
        overrides: NO_OVERRIDES,
        aiWriteMode: "direct",
        id: crypto.randomUUID() as never,
        userId: ids.userId,
        projectId: ids.projectId,
        workId: ids.noWorkId,
        source: subagent,
        originType: "fork",
        originTurnId: sourceTurn.id,
      });
      expect(fork.parentThreadId).toBe(subagent.parentThreadId);
      expect(fork.spawnDepth).toBe(subagent.spawnDepth);
      expect(await persistedRoot(fork.id)).toBe(ids.threadId);

      await db.update(schema.threads).set({ ref: "c1" }).where(eq(schema.threads.id, ids.threadId));
      const resolver = createDrizzleTopPrimaryChatResolver(db);
      expect(await resolver.resolveTopPrimaryChat(subagent.id)).toEqual({
        chatId: ids.threadId,
        chatRef: "c1",
      });
      expect((await resolver.resolveTopPrimaryChat(fork.id))?.chatId).toBe(fork.id);

      const { thread: handoff } = await repos.threads.createDerivedPrimary({
        overrides: NO_OVERRIDES,
        aiWriteMode: "direct",
        id: crypto.randomUUID() as never,
        userId: ids.userId,
        projectId: ids.projectId,
        workId: ids.noWorkId,
        source: subagent,
        originType: "handoff",
        originTurnId: sourceTurn.id,
      });
      expect(handoff.parentThreadId).toBe(subagent.parentThreadId);
      expect(await persistedRoot(handoff.id)).toBe(handoff.id);

      const address = "https://example.net/A?x=%3a";
      await createDrizzleGivenAddresses(db).add(subagent.id, ["HTTPS://EXAMPLE.NET/A?x=%3a#given"]);
      const reopened = createDrizzleGivenAddresses(db);
      expect(await reopened.find(ids.threadId, address)).toBe(address);
      expect(await reopened.find(fork.id, address)).toBe(address);
      expect(await reopened.find(handoff.id, address)).toBeNull();
      expect(await reopened.find(fork.id, "https://example.net/A?x=%3A")).toBeNull();
    });
  });
