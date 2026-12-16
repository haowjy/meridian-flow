import { newDraftId } from "@meridian/contracts";
import type { TurnId } from "@meridian/contracts/runtime";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { turnGraph } from "../../ports/turn-graph.js";

const RUN_DB_TESTS = process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true";
const DATABASE_URL = process.env.DATABASE_URL;

const USER_ID = "00000000-0000-4000-8000-000000000451";
const PROJECT_ID = "00000000-0000-4000-8000-000000000452";
const THREAD_ID = "00000000-0000-4000-8000-000000000453";
const FIRST_ROOT_ID = "00000000-0000-4000-8000-000000000454";
const SECOND_ROOT_ID = "00000000-0000-4000-8000-000000000455";
const FIRST_ASSISTANT_ID = "00000000-0000-4000-8000-000000000456";
const SECOND_ASSISTANT_ID = "00000000-0000-4000-8000-000000000457";

function postgresErrorCode(error: unknown): string | null {
  let current = error;
  while (current && typeof current === "object") {
    if ("code" in current && typeof current.code === "string") return current.code;
    current = "cause" in current ? current.cause : null;
  }
  return null;
}

if (!RUN_DB_TESTS || !DATABASE_URL) {
  describe.skip("turn start serialization (postgres)", () => {});
} else {
  describe("turn start serialization (postgres)", async () => {
    const { createDb } = await import("@meridian/database");
    const schema = await import("@meridian/database/schema");
    const { assertThrowawayDatabaseForRunDbTests, conformanceUserValues } = await import(
      "@meridian/database/__test-support__/db-fixtures"
    );
    const { deleteDrizzleRows } = await import("../../../../test-support/drizzle-reset.js");
    const { TurnStartConflictError } = await import("../../domain/turn-start-transition.js");
    const { createDrizzleRepositoriesForTest } = await import(
      "../../../../test-support/thread-repositories.js"
    );

    assertThrowawayDatabaseForRunDbTests(DATABASE_URL);
    const db = createDb(DATABASE_URL, { max: 4 });
    const firstInstance = createDrizzleRepositoriesForTest(db);
    const secondInstance = createDrizzleRepositoriesForTest(db);

    beforeEach(async () => {
      await deleteDrizzleRows(db, [schema.users]);
      await db.insert(schema.users).values(conformanceUserValues(USER_ID, "turn-start-race"));
      await db.insert(schema.projects).values({
        id: PROJECT_ID,
        userId: USER_ID,
        name: "Turn Start Race",
      });
      const threadDraft = newDraftId();
      await db.insert(schema.drafts).values({
        id: threadDraft,
        projectId: PROJECT_ID,
        createdBy: USER_ID,
      });
      await db.insert(schema.threads).values({
        draftId: threadDraft,
        rootThreadId: THREAD_ID,
        id: THREAD_ID,
        projectId: PROJECT_ID,
        createdByUserId: USER_ID,
        title: "Empty thread",
        kind: "primary",
      });
    });

    afterAll(async () => {
      await db.close();
    });

    it("allows concurrent root sibling turns without unique violation", async () => {
      const results = await Promise.allSettled([
        firstInstance.turns.create({
          id: FIRST_ROOT_ID,
          threadId: THREAD_ID,
          role: "user",
          origin: "writer",
          status: "complete",
        }),
        secondInstance.turns.create({
          id: SECOND_ROOT_ID,
          threadId: THREAD_ID,
          role: "user",
          origin: "writer",
          status: "complete",
        }),
      ]);

      const fulfilled = results.filter((result) => result.status === "fulfilled");
      expect(fulfilled).toHaveLength(2);

      const turns = await turnGraph(firstInstance.turns).listByThread(THREAD_ID);
      const thread = await firstInstance.threads.findById(THREAD_ID);
      expect(turns).toHaveLength(2);
      expect(turns.every((turn) => turn.prevTurnId === null)).toBe(true);
      expect(thread?.activeLeafTurnId).toBe(turns[1]?.id);
    });

    it("admits only one cross-instance turn-start transition", async () => {
      async function start(
        instance: typeof firstInstance,
        userTurnId: TurnId,
        assistantTurnId: TurnId,
      ) {
        return instance.runTurnStartTransition(THREAD_ID, null, async () => {
          await instance.turns.create({
            id: userTurnId,
            threadId: THREAD_ID,
            role: "user",
            origin: "writer",
            status: "complete",
          });
          return instance.turns.create({
            id: assistantTurnId,
            threadId: THREAD_ID,
            prevTurnId: userTurnId,
            role: "assistant",
            origin: "assistant",
            status: "streaming",
          });
        });
      }

      const results = await Promise.allSettled([
        start(firstInstance, FIRST_ROOT_ID, FIRST_ASSISTANT_ID),
        start(secondInstance, SECOND_ROOT_ID, SECOND_ASSISTANT_ID),
      ]);

      const fulfilled = results.filter((result) => result.status === "fulfilled");
      const rejected = results.filter((result) => result.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.reason).toBeInstanceOf(TurnStartConflictError);
      expect(rejected[0]?.reason).toMatchObject({ reason: "already_running" });
      expect(postgresErrorCode(rejected[0]?.reason)).toBeNull();

      const turns = await turnGraph(firstInstance.turns).listByThread(THREAD_ID);
      const thread = await firstInstance.threads.findById(THREAD_ID);
      expect(turns).toHaveLength(2);
      expect(thread?.activeLeafTurnId).toBe(fulfilled[0]?.value.id);
    });
  });
}
