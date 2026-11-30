import { createDb, type Database } from "@meridian/database";
import { assertThrowawayDatabaseForRunDbTests } from "@meridian/database/__test-support__/db-fixtures";
import { users } from "@meridian/database/schema";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { runInRootDrizzleTransaction } from "../../../shared/drizzle-transaction.js";
import { draftTreeScenario } from "../../../test-support/draft-tree-scenario.js";
import { deleteDrizzleRows } from "../../../test-support/drizzle-reset.js";
import { waitForWrite } from "../../../test-support/lock-interleave.js";
import { createTestWorkProjectionMutation } from "../../../test-support/work-projection.js";
import { defaultDraftOf } from "../../../test-support/work-rows.js";
import { createDrafts } from "../domain/drafts.js";
import { createDrizzleDraftStore, createDrizzleDraftWriteBoundary } from "./drizzle-drafts.js";

const RUN_DB_TESTS = process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true";
const DATABASE_URL = process.env.DATABASE_URL;

if (!RUN_DB_TESTS || !DATABASE_URL) {
  describe.skip("drizzle drafts (postgres)", () => {});
} else {
  describe("drizzle drafts (postgres)", () => {
    assertThrowawayDatabaseForRunDbTests(DATABASE_URL);
    const root = createDb(DATABASE_URL, { max: 2 });
    const first = createDb(DATABASE_URL, { max: 1 });
    const second = createDb(DATABASE_URL, { max: 1 });
    const resolverOn = (db: Database) =>
      createDrafts({
        store: createDrizzleDraftStore(db),
        boundary: createDrizzleDraftWriteBoundary(createTestWorkProjectionMutation(db)),
      });

    beforeEach(() => deleteDrizzleRows(root, [users]));
    afterAll(async () => {
      await Promise.all([root.close(), first.close(), second.close()]);
    });

    it("reads a Work's draft for a write under the project key, and resolves it both ways (T-2)", async () => {
      const scenario = await draftTreeScenario(root);
      const work = await scenario.work("Ascension", "draft");
      const owner = { kind: "work", workId: work.id } as const;
      const named = await defaultDraftOf(root, work.id);

      await expect(
        runInRootDrizzleTransaction(first, () => resolverOn(first).resolveForWrite(owner, named)),
      ).rejects.toMatchObject({ keys: [`project:${scenario.project.id}`] });

      let locked!: () => void;
      const lockedSignal = new Promise<void>((resolve) => {
        locked = resolve;
      });
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const writeKeys = { projects: [scenario.project.id] };
      const firstWrite = runInRootDrizzleTransaction(
        first,
        async () => {
          const draft = await resolverOn(first).resolveForWrite(owner, named);
          locked();
          await held;
          return draft;
        },
        { label: "test.draft_write", writeKeys },
      );
      await lockedSignal;
      const secondWrite = runInRootDrizzleTransaction(
        second,
        async () => {
          return resolverOn(second).resolveForWrite(owner, named);
        },
        { label: "test.draft_write", writeKeys },
      );
      try {
        await waitForWrite(root, writeKeys);
      } finally {
        release();
      }
      const [made, joined] = await Promise.all([firstWrite, secondWrite]);

      if (!made || !joined) throw new Error("A live Work has a draft");
      expect(made.id).toBe(named);
      expect(joined.id).toBe(made.id);

      const resolver = resolverOn(root);
      expect(await resolver.ofOwner(owner)).toMatchObject({ id: made.id });
      expect(await resolver.ownerOf(made.id)).toMatchObject({ owner, draft: { id: made.id } });
      expect(await resolver.viewForDraft(made.projectId, made.id)).toEqual({
        kind: "draft",
        draftId: made.id,
      });
      expect(await resolver.byIds([made.id])).toMatchObject([{ id: made.id }]);
      await runInRootDrizzleTransaction(
        root,
        async () => {
          expect(await resolver.readForWrite(made.id)).toMatchObject({ id: made.id });
        },
        { writeKeys },
      );
    });
  });
}
