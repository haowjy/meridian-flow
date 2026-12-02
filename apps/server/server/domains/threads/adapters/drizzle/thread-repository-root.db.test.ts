import { NO_OVERRIDES } from "@meridian/contracts/threads";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { runInDrizzleTransaction } from "../../../../shared/drizzle-transaction.js";
import { createProjectRepositoryForTest } from "../../../projects/test-support/project-repository.js";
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

    it("assigns sequential cN refs and resolves only live same-project chats", async () => {
      const userId = "93b1f764-1234-f678-0712-123456789ae0";
      await db
        .insert(schema.users)
        .values({ id: userId, externalId: "chat-handles", email: "chat-handles@example.com" });
      const repo = createProjectRepositoryForTest({ db });
      const project = await repo.create({ userId, title: "Chat handles" });
      const another = await repo.create({ userId, title: "Another" });
      const chats = repos.threads;
      const first = await chats.create({ aiWriteMode: "direct", projectId: project.id, userId });
      const second = await chats.create({ aiWriteMode: "direct", projectId: project.id, userId });
      expect(first.ref).toBe("c1");
      expect(second.ref).toBe("c2");
      expect(await chats.findLiveByProjectRef(project.id, "c1")).toMatchObject({
        id: first.id,
      });
      expect(await chats.findLiveByProjectRef(another.id, "c1")).toBeNull();
      await runInDrizzleTransaction(
        db,
        { label: "thread.trash", writeKeys: { projects: [project.id] } },
        () => chats.setTrashState(first.id, "deleted"),
      );
      expect(await chats.findLiveByProjectRef(project.id, "c1")).toBeNull();
      expect(
        (await chats.create({ aiWriteMode: "direct", projectId: project.id, userId })).ref,
      ).toBe("c3");
      await runInDrizzleTransaction(
        db,
        { label: "thread.restore", writeKeys: { projects: [project.id] } },
        () => chats.setTrashState(first.id, "visible"),
      );
      expect(await chats.findLiveByProjectRef(project.id, "c1")).toMatchObject({
        id: first.id,
      });
      const spawnTurn = await db
        .insert(schema.turns)
        .values({
          threadId: first.id,
          position: 1,
          role: "assistant",
          origin: "assistant",
          status: "complete",
        })
        .returning({ id: schema.turns.id });
      const child = await chats.createSubagent({
        aiWriteMode: "direct",
        userId,
        projectId: project.id,
        parentThreadId: first.id,
        rootThreadId: first.id,
        originTurnId: spawnTurn[0].id,
        spawnDepth: 1,
      });
      expect(child.ref).toBe("p4");
      expect(await chats.findLiveByProjectRef(project.id, "p4")).toMatchObject({
        id: child.id,
      });
      await repo.softDelete(project.id);
      expect(await chats.findLiveByProjectRef(project.id, "c1")).toBeNull();
      expect(await chats.findLiveByProjectRef(project.id, "p4")).toBeNull();
    });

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
