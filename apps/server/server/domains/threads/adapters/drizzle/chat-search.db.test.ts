import { newDraftId } from "@meridian/contracts";
import type { ProjectId, ThreadId, TurnId, UserId } from "@meridian/contracts/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const RUN_DB_TESTS = process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true";
const DATABASE_URL = process.env.DATABASE_URL;

const WRITER = "00000000-0000-4000-8000-0000000c5e01" as UserId;
const MEMBER = "00000000-0000-4000-8000-0000000c5e02" as UserId;
const SPACE = "00000000-0000-4000-8000-0000000c5e03" as ProjectId;
const OTHER_SPACE = "00000000-0000-4000-8000-0000000c5e04" as ProjectId;

type Message = {
  role: "user" | "assistant" | "system";
  text: string;
  forgotten?: boolean;
  handedBack?: boolean;
};

if (!RUN_DB_TESTS || !DATABASE_URL) {
  describe.skip("chat search (postgres)", () => {});
} else {
  describe("chat search (postgres)", async () => {
    const { createDb } = await import("@meridian/database");
    const schema = await import("@meridian/database/schema");
    const { and, eq } = await import("drizzle-orm");
    const { assertThrowawayDatabaseForRunDbTests, conformanceUserValues } = await import(
      "@meridian/database/__test-support__/db-fixtures"
    );
    const { deleteDrizzleRows } = await import("../../../../test-support/drizzle-reset.js");
    const { createDrizzleRepositoriesForTest } = await import(
      "../../../../test-support/thread-repositories.js"
    );
    const { getProjectChatFeedPage } = await import("../../domain/chat-feed.js");
    const { searchThreads } = await import("../../../runtime/spawn/thread-search.js");
    const { resolveReadableThread } = await import(
      "../../../runtime/spawn/resolve-readable-thread.js"
    );

    assertThrowawayDatabaseForRunDbTests(DATABASE_URL);
    const db = createDb(DATABASE_URL, { max: 4 });
    const repos = createDrizzleRepositoriesForTest(db);
    const chats = new Map<string, { id: ThreadId; turnIds: TurnId[] }>();
    let refs = 0;

    async function chat(
      name: string,
      input: {
        title?: string;
        space?: ProjectId;
        owner?: UserId;
        shared?: boolean;
        deleted?: boolean;
        messages: Message[];
      },
    ) {
      const projectId = input.space ?? SPACE;
      const draftId = newDraftId();
      await db.insert(schema.drafts).values({ id: draftId, projectId, createdBy: WRITER });
      const id = crypto.randomUUID() as ThreadId;
      await db.insert(schema.threads).values({
        id,
        draftId,
        rootThreadId: id,
        projectId,
        createdByUserId: input.owner ?? WRITER,
        visibility: input.shared ? "space" : "private",
        ref: `c${++refs}`,
        title: input.title ?? "",
        ...(input.deleted ? { deletedAt: new Date() } : {}),
      });
      const turnIds: TurnId[] = [];
      for (const [index, message] of input.messages.entries()) {
        const turnId = crypto.randomUUID() as TurnId;
        await db.insert(schema.turns).values({
          id: turnId,
          threadId: id,
          parentTurnId: turnIds.at(-1) ?? null,
          position: index + 1,
          role: message.role,
          origin:
            message.role === "user"
              ? "writer"
              : message.role === "assistant"
                ? "assistant"
                : "system",
          status: "complete",
        } as never);
        await db.insert(schema.turnBlocks).values({
          turnId,
          blockType: "text",
          sequence: 0,
          modelText: message.text,
          content: { type: "text", text: message.text },
        } as never);
        if (message.forgotten)
          await db
            .update(schema.turns)
            .set({ forgottenByTurnId: turnId })
            .where(eq(schema.turns.id, turnId));
        if (message.handedBack) {
          const requestId = crypto.randomUUID();
          await db.insert(schema.threadHandBacks).values({
            requestId,
            threadId: id,
            fingerprint: "test",
            handedBack: [turnId],
            answered: [],
            gone: [],
          });
          await db.insert(schema.threadInboxMessages).values({
            id: turnId,
            threadId: id,
            intent: "message",
            provenance: { kind: "writer" },
            body: { kind: "text", text: message.text },
            idempotencyKey: turnId,
            deliveredAt: new Date(),
            handedBackBy: requestId,
          } as never);
        }
        turnIds.push(turnId);
      }
      await db
        .update(schema.threads)
        .set({ activeLeafTurnId: turnIds.at(-1) ?? null })
        .where(eq(schema.threads.id, id));
      chats.set(name, { id, turnIds });
    }

    const named = (ids: Iterable<string>) =>
      [...ids].map((id) => [...chats].find(([, value]) => value.id === id)?.[0] ?? id).sort();

    async function search(query: string, userId: UserId = WRITER) {
      const page = await getProjectChatFeedPage({
        repository: repos.chatFeed,
        works: { findById: async () => null },
        projectId: SPACE,
        userId,
        search: query,
      });
      return page.items;
    }

    beforeAll(async () => {
      await deleteDrizzleRows(db, [schema.users]);
      await db
        .insert(schema.users)
        .values([
          conformanceUserValues(WRITER, "chat-search-writer"),
          conformanceUserValues(MEMBER, "chat-search-member"),
        ]);
      await db.insert(schema.projects).values([
        { id: SPACE, userId: WRITER, name: "Search Space" },
        { id: OTHER_SPACE, userId: WRITER, name: "Other Space" },
      ]);
      await db.insert(schema.spaceMembers).values({ spaceId: SPACE, userId: MEMBER, role: "edit" });
      await chat("harbor", {
        title: "Harbor plans",
        messages: [
          { role: "user", text: "We meet at the Salt\n  Dock at dawn." },
          { role: "assistant", text: "劍客 waited by the 城門 gate. Tickets are 50%_off today." },
          { role: "system", text: "Work context: lighthouse ledger" },
        ],
      });
      await chat("fullwidth", { messages: [{ role: "user", text: "Ｗｉｄｅ glyph test" }] });
      await chat("wildcard", {
        messages: [{ role: "assistant", text: "Tickets 50xyoff and 50%off" }],
      });
      await chat("shared", {
        owner: MEMBER,
        shared: true,
        title: "Keeper notes",
        messages: [{ role: "assistant", text: "The lighthouse keeper trims the wick." }],
      });
      await chat("memberPrivate", {
        owner: MEMBER,
        messages: [{ role: "user", text: "My lighthouse secret." }],
      });
      await chat("writerShared", {
        shared: true,
        messages: [{ role: "user", text: "The quillfeather map is shared." }],
      });
      await chat("deleted", { deleted: true, messages: [{ role: "user", text: "lighthouse" }] });
      await chat("otherSpace", {
        space: OTHER_SPACE,
        messages: [{ role: "user", text: "lighthouse elsewhere" }],
      });
      await chat("forgotten", {
        messages: [
          { role: "user", text: "Try again" },
          { role: "assistant", text: "phantomword lighthouse", forgotten: true },
        ],
      });
      await chat("handedBack", {
        messages: [{ role: "user", text: "retractedword lighthouse", handedBack: true }],
      });
    });

    afterAll(async () => {
      await deleteDrizzleRows(db, [schema.users]);
      await db.close();
    });

    it("matches titles and writer-visible messages across scripts, width and case", async () => {
      const ids = async (query: string, userId?: UserId) =>
        named((await search(query, userId)).map((item) => item.id));
      expect(await ids("harbor")).toEqual(["harbor"]);
      expect(await ids("SALT dock")).toEqual(["harbor"]);
      expect(await ids("劍")).toEqual(["harbor"]);
      expect(await ids("城門")).toEqual(["harbor"]);
      expect(await ids("wide")).toEqual(["fullwidth"]);
      expect(await ids("ＷＩＤＥ")).toEqual(["fullwidth"]);
      expect(await ids("50%_off")).toEqual(["harbor"]);
      expect(await ids("50_off")).toEqual([]);
      expect(await ids("lighthouse")).toEqual(["shared"]);
      expect(await ids("lighthouse", MEMBER)).toEqual(["memberPrivate", "shared"]);
      expect(await ids("phantomword")).toEqual([]);
      expect(await ids("retractedword")).toEqual([]);
    });

    it("explains a message match with a snippet cut from the original text", async () => {
      const [title] = await search("harbor");
      expect(title?.match).toBeUndefined();
      const [message] = await search("salt DOCK");
      const harbor = chats.get("harbor");
      expect(message?.match).toEqual({
        turnId: harbor?.turnIds[0],
        snippet: "We meet at the Salt Dock at dawn.",
        highlights: [[15, 24]],
      });
      const [chinese] = await search("城門");
      const cut = chinese?.match;
      expect(cut?.highlights.map(([from, to]) => cut.snippet.slice(from, to))).toEqual(["城門"]);
      const [wide] = await search("wide");
      expect(wide?.match?.highlights).toEqual([[0, 4]]);
      expect(wide?.match?.snippet.slice(0, 4)).toBe("Ｗｉｄｅ");
    });

    it("lets an agent find and read what its writer can see in the Space, and nothing else", async () => {
      const caller = await repos.threads.findById(chats.get("harbor")?.id as ThreadId);
      if (!caller) throw new Error("missing caller");
      const result = await searchThreads({ repos, caller, input: { query: "lighthouse" } });
      const listing = "listing" in result ? result.listing : "";
      const refOf = async (name: string) =>
        (await repos.threads.findByIdIncludingDeleted(chats.get(name)?.id as ThreadId))?.ref ?? "";
      expect(listing).toContain(`${await refOf("shared")}  Keeper notes`);
      expect(listing).toContain('"The lighthouse keeper trims the wick."');
      expect(listing).not.toContain(`${await refOf("memberPrivate")}  `);
      for (const [name, readable] of [
        ["shared", true],
        ["memberPrivate", false],
        ["otherSpace", false],
        ["deleted", false],
      ] as const) {
        const outcome = await resolveReadableThread({
          caller,
          ref: await refOf(name),
          threads: repos.threads,
        });
        expect([name, outcome.ok]).toEqual([name, readable]);
      }
      const matching = await repos.turns.findMatchingTurnIds({
        turnIds: chats.get("harbor")?.turnIds ?? [],
        blockTypes: ["text"],
        query: "ｓａｌｔ dock",
      });
      expect(matching).toEqual([chats.get("harbor")?.turnIds[0]]);
      const keys = await repos.turns.findMatchingTurnIds({
        turnIds: chats.get("harbor")?.turnIds ?? [],
        blockTypes: ["text"],
        query: "type",
      });
      expect(keys).toEqual([]);
    });

    it("stops reading the Space once the writer is no longer a member", async () => {
      const caller = await repos.threads.findById(chats.get("memberPrivate")?.id as ThreadId);
      const target = await repos.threads.findById(chats.get("writerShared")?.id as ThreadId);
      if (!caller || !target) throw new Error("missing chats");
      const read = () =>
        resolveReadableThread({ caller, ref: target.ref ?? "", threads: repos.threads });
      expect((await read()).ok).toBe(true);
      const membership = and(
        eq(schema.spaceMembers.spaceId, SPACE),
        eq(schema.spaceMembers.userId, MEMBER),
      );
      await db.delete(schema.spaceMembers).where(membership);
      try {
        expect((await read()).ok).toBe(false);
        expect(
          (await resolveReadableThread({ caller, ref: "current", threads: repos.threads })).ok,
        ).toBe(false);
        expect(await search("quillfeather", MEMBER)).toEqual([]);
      } finally {
        await db
          .insert(schema.spaceMembers)
          .values({ spaceId: SPACE, userId: MEMBER, role: "edit" });
      }
    });
  });
}
