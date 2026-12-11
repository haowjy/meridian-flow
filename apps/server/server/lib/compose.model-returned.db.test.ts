import { randomUUID } from "node:crypto";
import { createReplyMutations } from "@meridian/agent-edit/integration";
import { draftItemKey } from "@meridian/contracts";
import { toolContentText } from "@meridian/contracts/threads";
import { LIVE, userActor } from "@meridian/project-tree";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { writeMarkdown } from "../domains/collab/test-support/bound-writes.js";
import { createNoopEventSink } from "../domains/observability/index.js";
import {
  CreditedBlocks,
  frontierLookup,
  frontierLookupMany,
  recordStoredResult,
  shownNamesLookup,
} from "../domains/runtime/loop/frontier-recording.js";
import { setTestHook } from "../shared/test-hooks.js";
import { pressReply } from "../test-support/reply-undo.js";
import { requireTreeList, treeSeeder } from "../test-support/tree-seed.js";
import { defaultDraftOf } from "../test-support/work-rows.js";

const RUN_DB_TESTS = process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true";
const DATABASE_URL = process.env.DATABASE_URL;

if (!RUN_DB_TESTS || !DATABASE_URL) {
  describe.skip("the AI's returned edits (postgres)", () => {});
} else {
  describe("the AI's returned edits (postgres)", async () => {
    const schema = await import("@meridian/database/schema");
    const { conformanceUserValues } = await import(
      "@meridian/database/__test-support__/db-fixtures"
    );
    const { createDb } = await import("@meridian/database");
    const { deleteDrizzleRows } = await import("../test-support/drizzle-reset.js");
    const { bindEditAgent, useComposedRuntimes } = await import(
      "../test-support/composed-runtime.js"
    );
    const { handleDraftListRequest, handlePressRequest, selectDraftRouteServices } = await import(
      "./draft-review-route.js"
    );

    const USER_ID = "00000000-0000-4000-8000-000000000e01";
    const PROJECT_ID = "00000000-0000-4000-8000-000000000e02";
    const SOURCE_ID = "00000000-0000-4000-8000-000000000e03";
    const WORK_ID = "00000000-0000-4000-8000-000000000e04";
    const DRAFTING = {
      threadId: "00000000-0000-4000-8000-000000000e05",
      turnId: "00000000-0000-4000-8000-000000000e06",
    };
    const LIVE_CHAT = {
      threadId: "00000000-0000-4000-8000-000000000e07",
      turnId: "00000000-0000-4000-8000-000000000e08",
    };
    const CH1 = "00000000-0000-4000-8000-000000000e09";
    const BODY = "Alpha one.\n\nBravo two.\n\nCharlie three.";

    const db = createDb(DATABASE_URL, { max: 6 });
    afterAll(() => db.close());
    const runtimes = useComposedRuntimes(() => db);

    beforeEach(async () => {
      await deleteDrizzleRows(db, [schema.users]);
      await db.insert(schema.users).values(conformanceUserValues(USER_ID, "model-returned"));
      await db.execute(sql`UPDATE users SET name = 'Ana' WHERE id = ${USER_ID}`);
      await db
        .insert(schema.projects)
        .values({ treeListId: SOURCE_ID, id: PROJECT_ID, userId: USER_ID, name: "Returned" });
      await db.insert(schema.works).values([
        { projectId: PROJECT_ID, createdByUserId: USER_ID, name: "No Work", isNoWork: true },
        {
          id: WORK_ID,
          projectId: PROJECT_ID,
          createdByUserId: USER_ID,
          name: "Rewrite",
          handle: "w1",
        },
      ]);

      await treeSeeder(db).document(SOURCE_ID, "ch1", { id: CH1 });
      for (const [chat, mode] of [
        [DRAFTING, "draft"],
        [LIVE_CHAT, "direct"],
      ] as const) {
        await db.insert(schema.threads).values({
          rootThreadId: chat.threadId,
          id: chat.threadId,
          projectId: PROJECT_ID,
          createdByUserId: USER_ID,
          title: `${mode} chat`,
          kind: "primary",
          aiWriteMode: mode,
        });
        await db.insert(schema.turns).values({
          id: chat.turnId,
          threadId: chat.threadId,
          position: 1,
          role: "assistant",
          origin: "assistant",
          status: "complete",
        });
        await db.insert(schema.threadWorks).values({
          threadId: chat.threadId,
          workId: WORK_ID,
          projectId: PROJECT_ID,
          isPrimary: true,
        });
      }
    });

    async function reply(chat: typeof DRAFTING, body = BODY) {
      const runtime = await runtimes.compose();
      await writeMarkdown(runtime.app.documentSync, {
        documentId: CH1,
        markdown: body,
        origin: { type: "user", actorUserId: USER_ID },
        threadId: chat.threadId,
      });
      await bindEditAgent(runtime, chat.threadId);
      const deps = {
        documentEvidence: runtime.app.documentSync.modelEvidence(),
        eventSink: createNoopEventSink(),
      };
      const credited = new CreditedBlocks();
      const correlation = { threadId: chat.threadId, turnId: chat.turnId };
      const owner = { projectId: PROJECT_ID as never, ...correlation };
      const responseId = await runtimes.insertModelResponse(chat);
      const mutations = createReplyMutations();
      const call = async (name: string, args: Record<string, unknown>, id = randomUUID()) => {
        const result = await runtime.app.toolExecutor.executeTool(
          { id, name, arguments: args },
          {
            ...chat,
            responseIdentity: { modelResponseId: responseId },
            commandOwner: { accountId: USER_ID as never, projectId: PROJECT_ID as never },
            agentSlug: null,
            shownNames: shownNamesLookup(deps, () => credited.ids(), correlation),
            frontiers: {
              recording: frontierLookup(deps, () => credited.ids(), correlation),
              recordingMany: frontierLookupMany(deps, () => credited.ids(), correlation),
              planning: frontierLookup(deps, () => credited.ids(), correlation),
              planningShown: async () => [],
              reply: mutations,
            },
          },
        );
        const blockId = result.blockId ?? randomUUID();
        if (result.evidence)
          await recordStoredResult(deps, owner, blockId as never, result.evidence);
        credited.add(blockId);
        return { ...result, text: toolContentText(result.content) };
      };
      return { runtime, call };
    }

    const modelEditRows = () =>
      db
        .select({ outcome: schema.commands.outcome })
        .from(schema.commands)
        .where(eq(schema.commands.kind, "model_edit"))
        .orderBy(schema.commands.createdAt);
    const numberOf = (read: string, word: string) =>
      read
        .split("\n")
        .find((line) => line.includes(word))
        ?.match(/^(\d+): /)?.[1] as string;
    const draftRows = () => db.select({ id: schema.drafts.id }).from(schema.drafts);
    const workDraft = () => defaultDraftOf(db, WORK_ID);
    async function writerDiscards(runtime: Awaited<ReturnType<typeof reply>>["runtime"]) {
      const routes = selectDraftRouteServices(runtime.app);
      const scope = { userId: USER_ID, projectId: PROJECT_ID } as const;
      const listed = await handleDraftListRequest(routes, {
        ...scope,
        draft: await workDraft(),
      } as never);
      if (!listed.items.some((item) => item.documentId === CH1))
        throw new Error("the model's edit made no draft to discard");
      await handlePressRequest(routes, {
        ...scope,
        request: {
          commandId: randomUUID(),
          verdict: "discard",
          scope: { kind: "document", item: draftItemKey(await workDraft(), CH1 as never) },
        },
      } as never);
    }

    it("the writer discards the draft mid-round: the next edit lands in the same draft", async () => {
      const { runtime, call } = await reply(DRAFTING);
      const read = await call("read", { path: "ch1" });
      const first = await call("edit", {
        path: "ch1",
        edits: [{ oldText: "Bravo two.", newText: "Bravo, edited." }],
      });
      expect(first.isError, first.text).toBeFalsy();
      await writerDiscards(runtime);
      const earlier = await draftRows();

      const replayId = randomUUID();
      const args = {
        path: "ch1",
        edits: [{ oldText: "Charlie three.", newText: "Charlie, edited." }],
      };
      const landed = await call("edit", args, replayId);
      expect(landed.isError, landed.text).toBeFalsy();
      expect(landed.text).toContain("Edited ch1 (");
      expect(landed.text).not.toMatch(/re-read|retry|read again/i);
      expect(await draftRows()).toHaveLength(earlier.length);
      const listed = await handleDraftListRequest(selectDraftRouteServices(runtime.app), {
        userId: USER_ID,
        projectId: PROJECT_ID,
        draft: await workDraft(),
      } as never);
      expect(listed.items.find((item) => item.documentId === CH1)?.actorThreads).toEqual([
        expect.objectContaining({ threadId: DRAFTING.threadId }),
      ]);
      const rows = await modelEditRows();
      const last = rows.at(-1)?.outcome as never as {
        status: string;
        result: { settled?: unknown };
      };
      expect(last.status).toBe("done");
      expect(last.result.settled).toBeUndefined();

      const replayed = await call("edit", args, replayId);
      expect(replayed.text).toBe(landed.text);
      expect((await modelEditRows()).length).toBe(rows.length);
      expect(read.text).toContain("Alpha one.");
    });

    it("the writer deletes a paragraph: an edit to it is returned with the document", async () => {
      const { runtime, call } = await reply(LIVE_CHAT);
      const read = await call("read", { path: "ch1" });
      await writeMarkdown(runtime.app.documentSync, {
        documentId: CH1,
        markdown: "Alpha one.\n\nCharlie three.",
        origin: { type: "user", actorUserId: USER_ID },
        threadId: LIVE_CHAT.threadId,
      });
      const bravo = numberOf(read.text, "Bravo");
      const returned = await call("edit", {
        path: "ch1",
        edits: [{ oldText: "Bravo two.", newText: "Bravo, edited.", in: bravo }],
      });
      expect(returned.isError, returned.text).toBeFalsy();
      expect(returned.text).toContain("the block this edit named is gone");
      expect(returned.text).toContain("Charlie three.");
      expect(returned.text).not.toContain("Bravo two.");
    });

    it("an insert after a paragraph the writer deleted lands where it was, and the writer's text is whole", async () => {
      const { runtime, call } = await reply(LIVE_CHAT);
      const read = await call("read", { path: "ch1" });
      await writeMarkdown(runtime.app.documentSync, {
        documentId: CH1,
        markdown: "Alpha one.\n\nCharlie three.",
        origin: { type: "user", actorUserId: USER_ID },
        threadId: LIVE_CHAT.threadId,
      });
      const bravo = numberOf(read.text, "Bravo");
      const landed = await call("edit", {
        path: "ch1",
        edits: [{ newText: "Between them.", in: bravo, position: "after" }],
      });
      expect(landed.isError, landed.text).toBeFalsy();
      const now = await call("read", { path: "ch1" });
      const lines = now.text.split("\n").map((line) => line.match(/^\d+: (.*)$/)?.[1]);
      const text = lines.filter(Boolean);
      expect(text).toContain("Alpha one.");
      expect(text).toContain("Charlie three.");
      expect(text).toContain("Between them.");
      expect(text).not.toContain("Bravo two.");
      expect(text.indexOf("Between them.")).toBeGreaterThan(text.indexOf("Alpha one."));
      expect(text.indexOf("Between them.")).toBeLessThan(text.indexOf("Charlie three."));
    });

    it("copies the original numbered paragraphs after the writer inserts in the source", async () => {
      const scene = Array.from({ length: 8 }, (_, i) => `Scene paragraph ${i + 1}.`);
      const { runtime, call } = await reply(LIVE_CHAT, scene.join("\n\n"));
      expect((await call("read", { path: "ch1", in: [4, 7] })).text).toContain(
        "4: Scene paragraph 4.",
      );
      await writeMarkdown(runtime.app.documentSync, {
        documentId: CH1,
        markdown: [
          "Writer before.",
          ...scene.slice(0, 5),
          "Writer inside.",
          ...scene.slice(5),
        ].join("\n\n"),
        origin: { type: "user", actorUserId: USER_ID },
        threadId: LIVE_CHAT.threadId,
      });
      const path = ".meridian/scratch/selected";
      await call("write", { path, content: "Copy here." });
      const copied = await call("edit", {
        path,
        edits: [{ position: "after", from: { path: "ch1", in: [4, 7] } }],
      });
      expect(copied.isError, copied.text).toBeFalsy();
      const destination = await call("read", { path });
      expect(destination.text.split("\n").filter((line) => /^\d+: /.test(line))).toEqual(
        ["Copy here.", ...scene.slice(3, 7)].map((body, i) => `${i + 1}: ${body}`),
      );
    });

    it("a write after the writer deleted the document is returned, naming who, and none of it is a refusal", async () => {
      const { call } = await reply(LIVE_CHAT);
      await call("read", { path: "ch1" });
      await treeSeeder(db).store.submit({
        lists: [await requireTreeList(db, SOURCE_ID)],
        make: ([{ writer }]) => writer.delete(LIVE, userActor(USER_ID), CH1),
      });
      for (const args of [
        { path: "ch1", edits: [{ oldText: "Alpha one.", newText: "Alpha, edited." }] },
        { path: "ch1", edits: [{ oldText: "Alpha one.", position: "after", newText: "More." }] },
      ]) {
        const answer = await call("edit", args);
        expect(answer.isError, `${answer.text}`).toBeFalsy();
        expect(answer.text).toContain("status: returned");
        expect(answer.text).toContain("deleted by Ana");
      }
      expect(JSON.stringify((await modelEditRows()).slice(-1))).toContain("document_removed");
    });

    it("the writer deletes the folder a document is in: a write, undo and revert name the document", async () => {
      const CH2 = "00000000-0000-4000-8000-000000000e0a";
      await treeSeeder(db).document(SOURCE_ID, "Part/ch2", { id: CH2 });
      const { runtime, call } = await reply(LIVE_CHAT);
      await writeMarkdown(runtime.app.documentSync, {
        documentId: CH2,
        markdown: "Delta four.",
        origin: { type: "user", actorUserId: USER_ID },
        threadId: LIVE_CHAT.threadId,
      });
      const read = await call("read", { path: "Part/ch2" });
      expect(read.isError, read.text).toBeFalsy();
      const part = await treeSeeder(db).folder(SOURCE_ID, "Part");
      await treeSeeder(db).store.submit({
        lists: [await requireTreeList(db, SOURCE_ID)],
        make: ([{ writer }]) => writer.delete(LIVE, userActor(USER_ID), part),
      });
      for (const [tool, args] of [
        [
          "edit",
          { path: "Part/ch2", edits: [{ oldText: "Delta four.", newText: "Delta, edited." }] },
        ],
        ["undo", { path: "Part/ch2" }],
        ["undo", { path: "Part/ch2", edit: "e1" }],
      ] as const) {
        const answer = await call(tool, args);
        expect(answer.isError, `${answer.text}`).toBeFalsy();
        expect(answer.text).toContain("status: returned");
        expect(answer.text).toContain("deleted by Ana");
        expect(answer.text).not.toContain("File not found");
      }
    });

    it("the writer deletes the document under the edit: it is returned, naming who", async () => {
      const { call } = await reply(LIVE_CHAT);
      await call("read", { path: "ch1" });
      let deleted = false;
      const remove = setTestHook("command.afterClaim", async () => {
        if (deleted) return;
        deleted = true;
        await treeSeeder(db).store.submit({
          lists: [await requireTreeList(db, SOURCE_ID)],
          make: ([{ writer }]) => writer.delete(LIVE, userActor(USER_ID), CH1),
        });
      });
      const returned = await call("edit", {
        path: "ch1",
        edits: [{ oldText: "Alpha one.", newText: "Alpha, edited." }],
      });
      remove();
      expect(returned.isError, returned.text).toBeFalsy();
      expect(returned.text).toContain("status: returned");
      expect(returned.text).toContain("deleted by Ana");
      const [last] = (await modelEditRows()).slice(-1);
      expect(JSON.stringify(last?.outcome)).toContain("document_removed");
    });

    it("a failed apply or commit runs once more under the same id; a second failure says the edit did not land", async () => {
      const { call } = await reply(LIVE_CHAT);
      await call("read", { path: "ch1" });
      let failures = 0;
      const remove = setTestHook("command.afterClaim", async () => {
        failures += 1;
        if (failures === 1) throw new Error("transient");
      });
      const once = await call("edit", {
        path: "ch1",
        edits: [{ oldText: "Alpha one.", newText: "Alpha, edited." }],
      });
      remove();
      expect(once.isError, once.text).toBeFalsy();
      expect(once.text).toContain("Edited ch1 (");
      expect(failures).toBe(2);
      const rows = await modelEditRows();
      expect(rows).toHaveLength(1);

      let attempts = 0;
      const always = setTestHook("command.afterClaim", async () => {
        attempts += 1;
        if (attempts <= 2) throw new Error("down");
      });
      const twice = await call("edit", {
        path: "ch1",
        edits: [{ oldText: "Bravo two.", newText: "Bravo, edited." }],
      });
      always();
      expect(twice.isError).toBe(true);
      expect(twice.text).toContain("did not land");
      expect(twice.text).not.toMatch(/retry|again|re-?read/i);
    });

    it("a Copy whose first attempt rolled back links the copy to the document that committed", async () => {
      const { runtime, call } = await reply(LIVE_CHAT);
      await writeMarkdown(runtime.app.documentSync, {
        documentId: CH1,
        markdown: "[Self](/ch1)",
        origin: { type: "user", actorUserId: USER_ID },
        threadId: LIVE_CHAT.threadId,
      });
      await call("read", { path: "ch1" });
      let failures = 0;
      const remove = setTestHook("command.beforeCommit", async () => {
        failures += 1;
        if (failures === 1) throw new Error("transient");
      });
      const copied = await call("move", { from: "ch1", to: "copy", copy: true });
      remove();
      expect(copied.isError, copied.text).toBeFalsy();
      expect(failures).toBe(2);
      const moved = await call("move", { from: "copy", to: "renamed" });
      expect(moved.isError, moved.text).toBeFalsy();
      const now = await call("read", { path: "renamed" });
      expect(now.text).toContain("[Self](renamed)");
    });

    it("undo and revert on a document the writer deleted are returned, naming who", async () => {
      const { call } = await reply(LIVE_CHAT);
      await call("read", { path: "ch1" });
      const landed = await call("edit", {
        path: "ch1",
        edits: [{ oldText: "Alpha one.", newText: "Alpha, edited." }],
      });
      expect(landed.isError, landed.text).toBeFalsy();
      await treeSeeder(db).store.submit({
        lists: [await requireTreeList(db, SOURCE_ID)],
        make: ([{ writer }]) => writer.delete(LIVE, userActor(USER_ID), CH1),
      });
      for (const args of [{ path: "ch1" }, { path: "ch1", edit: "e1" }]) {
        const answer = await call("undo", args);
        expect(answer.isError, `${answer.text}`).toBeFalsy();
        expect(answer.text).toContain("status: returned");
        expect(answer.text).toContain("deleted by Ana");
      }
    });

    it("the turn's Undo takes back what landed and leaves the returned edit out cleanly", async () => {
      const { runtime, call } = await reply(LIVE_CHAT);
      const read = await call("read", { path: "ch1" });
      const landed = await call("edit", {
        path: "ch1",
        edits: [{ oldText: "Alpha one.", newText: "Alpha, edited." }],
      });
      expect(landed.isError, landed.text).toBeFalsy();
      await writeMarkdown(runtime.app.documentSync, {
        documentId: CH1,
        markdown: "Alpha, edited.\n\nCharlie three.",
        origin: { type: "user", actorUserId: USER_ID },
        threadId: LIVE_CHAT.threadId,
      });
      const returned = await call("edit", {
        path: "ch1",
        edits: [
          { oldText: "Bravo two.", newText: "Bravo, edited.", in: numberOf(read.text, "Bravo") },
        ],
      });
      expect(returned.text).toContain("the block this edit named is gone");
      const undone = await pressReply(
        {
          ...runtime.app,
          workContextNotices: { ...runtime.app.workContextNotices, workChanged: async () => {} },
          stopThreads: async () => {},
        },
        {
          threadId: LIVE_CHAT.threadId as never,
          turnId: LIVE_CHAT.turnId as never,
          userId: USER_ID as never,
          commandId: randomUUID() as never,
        },
      );
      expect(undone.status).toBe("pressed");
      const now = await call("read", { path: "ch1" });
      expect(now.text).toContain("Alpha one.");
      expect(now.text).toContain("Charlie three.");
    });
  });
}
