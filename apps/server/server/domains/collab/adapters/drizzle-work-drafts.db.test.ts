import type { DraftId, ThreadId, WorkId } from "@meridian/contracts";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import { drafts, projects, threads, users } from "@meridian/database/schema";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { runInDrizzleTransaction } from "../../../shared/drizzle-transaction.js";
import { deleteDrizzleRows, useRollbackTestDatabase } from "../../../test-support/drizzle-reset.js";
import { insertWorks } from "../../../test-support/work-rows.js";
import { createDrizzleWorkDrafts } from "./drizzle-work-drafts.js";

const RUN_DB_TESTS = process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true";
const DATABASE_URL = process.env.DATABASE_URL;

function must<T>(value: T | null | undefined): T {
  expect(value).not.toBeNull();
  expect(value).toBeDefined();
  return value as T;
}

if (!RUN_DB_TESTS || !DATABASE_URL) {
  describe.skip("drizzle work drafts delete and undo (postgres)", () => {});
} else {
  describe("drizzle work drafts delete and undo (postgres)", () => {
    const userId = "00000000-0000-4000-8000-00000000d100";
    const projectId = "00000000-0000-4000-8000-00000000d101";
    const workId = "00000000-0000-4000-8000-00000000d102" as WorkId;
    const manuscript = "00000000-0000-4000-8000-00000000d103";
    const mainDraft = "workdraftm01" as DraftId;
    const chatA = "00000000-0000-4000-8000-00000000d110" as ThreadId;
    const chatB = "00000000-0000-4000-8000-00000000d111" as ThreadId;

    const database = useRollbackTestDatabase(DATABASE_URL, {
      prepareSuite: (db) => deleteDrizzleRows(db, [users]),
    });

    function createStore() {
      return createDrizzleWorkDrafts(database.current, {
        workProjection: {
          mutate: (set, run) =>
            runInDrizzleTransaction(
              database.current,
              { label: "test.work.mutate", writeKeys: { projects: set.projects } },
              run,
            ),
          recountAtCommit: () => undefined,
          liveChangedUnder: () => undefined,
        },
        treeLists: {
          read: async () => {
            throw new Error("unused");
          },
          submit: async () => {
            throw new Error("unused");
          },
        },
        endRooms: async () => undefined,
      });
    }

    async function chatDraft(id: ThreadId) {
      const [row] = await database.current
        .select({ draftId: threads.draftId })
        .from(threads)
        .where(eq(threads.id, id));
      return row?.draftId ?? null;
    }

    async function insertChat(id: ThreadId, draftId: DraftId) {
      await database.current.insert(threads).values({
        id,
        projectId,
        rootThreadId: id,
        draftId,
        createdByUserId: userId,
      });
    }

    beforeEach(async () => {
      const db = database.current;
      await db.insert(users).values(conformanceUserValues(userId, "work-drafts"));
      await db
        .insert(projects)
        .values({ id: projectId, treeListId: manuscript, userId, name: "Serial" });
      await insertWorks(db, [
        {
          id: workId,
          projectId,
          createdByUserId: userId,
          name: "Book 1",
          handle: "w1",
          draftId: mainDraft,
        },
      ]);
    });

    it("ignores stale Undo after plain restore + second Delete, after another Undo, or after purge", async () => {
      const store = createStore();
      const draft2 = must(await store.create({ projectId, workId, name: "Draft 2", userId }));
      await insertChat(chatA, draft2.id);

      const d1 = must(await store.remove({ projectId, workId, draftId: draft2.id, userId }));
      // Plain restore leaves chatA on mainDraft.
      const plain = await store.restore({ projectId, workId, draftId: draft2.id });
      expect(plain?.id).toBe(draft2.id);
      expect(await chatDraft(chatA)).toBe(mainDraft);

      // Re-delete D2 with a later deleted_at.
      await database.current
        .update(drafts)
        .set({ deletedAt: new Date(Date.now() + 60_000) })
        .where(eq(drafts.id, draft2.id));
      // Undo of D1 must not match D2's deleted_at or move chatA back.
      expect(await store.restore({ projectId, workId, draftId: draft2.id, undo: d1 })).toBeNull();
      expect(await chatDraft(chatA)).toBe(mainDraft);

      // Undo of an already-undone delete changes nothing.
      const draft3 = must(await store.create({ projectId, workId, name: "Draft 3", userId }));
      await insertChat(chatB, draft3.id);
      const d3 = must(await store.remove({ projectId, workId, draftId: draft3.id, userId }));
      expect((await store.restore({ projectId, workId, draftId: draft3.id, undo: d3 }))?.id).toBe(
        draft3.id,
      );
      expect(await store.restore({ projectId, workId, draftId: draft3.id, undo: d3 })).toBeNull();

      // Undo after purge returns null and never touches threads.
      const d3Again = must(await store.remove({ projectId, workId, draftId: draft3.id, userId }));
      await database.current.delete(drafts).where(eq(drafts.id, draft3.id));
      expect(
        await store.restore({ projectId, workId, draftId: draft3.id, undo: d3Again }),
      ).toBeNull();
      expect(await chatDraft(chatB)).toBe(mainDraft);
    });
  });
}
