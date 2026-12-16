import { once } from "node:events";
import { createDb } from "@meridian/database";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import { drafts, projects, threads, users, works } from "@meridian/database/schema";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeTestDatabase, deleteDrizzleRows } from "../../../test-support/drizzle-reset.js";
import { createNoopEventSink } from "../../observability/index.js";
import { fileAccessChangeKey } from "../ports/file-access-changes.js";
import { createPgFileAccessChanges } from "./file-access-changes.js";

const url = process.env.RUN_DB_TESTS === "1" && process.env.DATABASE_URL;
if (!url) {
  describe.skip("file access changes (postgres)", () => {});
} else {
  describe("file access changes (postgres)", () => {
    const db = createDb(url);
    beforeEach(() => deleteDrizzleRows(db, [users]));
    afterAll(() => closeTestDatabase(db));

    it("delivers thread, draft and Work trigger keys through the production listener", async () => {
      const userId = crypto.randomUUID();
      const projectId = crypto.randomUUID();
      const rootThreadId = crypto.randomUUID();
      const workId = crypto.randomUUID();
      const draftId = "fileaccess01";
      await db.insert(users).values(conformanceUserValues(userId, "access-changes"));
      await db.insert(projects).values({ id: projectId, userId, name: "Serial" });
      await db
        .insert(works)
        .values({ id: workId, projectId, createdByUserId: userId, name: "Revision", handle: "w1" });
      await db.insert(drafts).values({ id: draftId, projectId, createdBy: userId });
      const changes = createPgFileAccessChanges({ db, eventSink: createNoopEventSink() });
      const { unlisten } = await changes.listen();
      const keyed = new EventTarget();
      const unsubscribe = changes.subscribe((change) =>
        keyed.dispatchEvent(new MessageEvent(fileAccessChangeKey(change), { data: change })),
      );
      const receive = (key: string) =>
        once(keyed, key, { signal: AbortSignal.timeout(1500) }).catch((cause) => {
          throw new Error(`No file access notification for ${key}`, { cause });
        });
      try {
        await Promise.all([
          receive(`lineage:${rootThreadId}`),
          receive(`draft:${draftId}`),
          db.insert(threads).values({
            id: rootThreadId,
            rootThreadId,
            projectId,
            createdByUserId: userId,
            draftId,
          }),
        ]);
        await Promise.all([
          receive(`draft:${draftId}`),
          db.update(drafts).set({ deletedAt: new Date() }).where(eq(drafts.id, draftId)),
        ]);
        const [[event]] = await Promise.all([
          receive(`work:${workId}`),
          db.update(works).set({ archivedAt: new Date() }).where(eq(works.id, workId)),
        ]);
        expect(event.data).toEqual({ workId });
      } finally {
        unsubscribe();
        await unlisten();
      }
    });
  });
}
