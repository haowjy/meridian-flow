import { randomUUID } from "node:crypto";
import { documentRef, draftItemKey, type ProjectId, parseLinkRef } from "@meridian/contracts";
import { type ToolContentPart, toolContentText } from "@meridian/contracts/threads";
import { freshPeerId } from "@meridian/document-model";
import { walkLinkOccurrences } from "@meridian/markup/links";
import { LIVE, ROOT, TreeWriter, userActor } from "@meridian/project-tree";
import { and, eq } from "drizzle-orm";
import { LoroDoc } from "loro-crdt";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { writeMarkdown } from "../domains/collab/test-support/bound-writes.js";
import { createDrizzleLinkAheadRegistry } from "../domains/context/adapters/drizzle-link-ahead-registry.js";
import { ensurePersonalSpace, restoreWork, softDeleteWork } from "../domains/projects/index.js";
import { createDrizzleThreadLock } from "../domains/runtime/adapters/drizzle-thread-lock.js";
import { createDrizzleTreeListStore } from "../domains/tree/adapters/drizzle-tree-list-store.js";
import { setTestHook } from "../shared/test-hooks.js";
import { race } from "../test-support/lock-interleave.js";
import { pressReply } from "../test-support/reply-undo.js";
import { requireTreeList, treeSeeder } from "../test-support/tree-seed.js";
import { defaultDraftOf } from "../test-support/work-rows.js";

const RUN_DB_TESTS = process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true";
const DATABASE_URL = process.env.DATABASE_URL;

if (!RUN_DB_TESTS || !DATABASE_URL) {
  describe.skip("the model's move and delete (postgres)", () => {});
} else {
  describe("the model's move and delete (postgres)", async () => {
    const schema = await import("@meridian/database/schema");
    const { conformanceUserValues } = await import(
      "@meridian/database/__test-support__/db-fixtures"
    );
    const { createDb } = await import("@meridian/database");
    const { deleteDrizzleRows } = await import("../test-support/drizzle-reset.js");
    const { useComposedRuntimes } = await import("../test-support/composed-runtime.js");
    const {
      handleDraftListRequest,
      handlePressRequest,
      handlePressUndoRequest,
      selectDraftRouteServices,
    } = await import("./draft-review-route.js");

    const USER_ID = "00000000-0000-4000-8000-000000000d01";
    const PROJECT_ID = "00000000-0000-4000-8000-000000000d02";
    const SOURCE_ID = "00000000-0000-4000-8000-000000000d03";
    const WORK_ID = "00000000-0000-4000-8000-000000000d04";
    const THREAD = {
      threadId: "00000000-0000-4000-8000-000000000d05",
      turnId: "00000000-0000-4000-8000-000000000d06",
    };
    const CH1 = "00000000-0000-4000-8000-000000000d07";
    const CH2 = "00000000-0000-4000-8000-000000000d08";
    const OTHER_WORK_ID = "00000000-0000-4000-8000-000000000d09";
    const OTHER = {
      threadId: "00000000-0000-4000-8000-000000000d0a",
      turnId: "00000000-0000-4000-8000-000000000d0b",
    };
    const SCRATCH_SOURCE = "00000000-0000-4000-8000-000000000d0d";
    const SCRATCH_NOTE = "00000000-0000-4000-8000-000000000d0e";
    const NEXT_TURN = "00000000-0000-4000-8000-000000000d0c";
    const db = createDb(DATABASE_URL, { max: 6 });
    afterAll(() => db.close());
    const runtimes = useComposedRuntimes(() => db);

    beforeEach(async () => {
      await deleteDrizzleRows(db, [schema.users]);
      await db.insert(schema.users).values(conformanceUserValues(USER_ID, "namespace-tools"));
      await db.insert(schema.projects).values({
        treeListId: SOURCE_ID,
        id: PROJECT_ID,
        userId: USER_ID,
        name: "Namespace tools",
      });
      await db.insert(schema.works).values([
        { projectId: PROJECT_ID, createdByUserId: USER_ID, name: "No Work", isNoWork: true },
        {
          id: WORK_ID,
          projectId: PROJECT_ID,
          createdByUserId: USER_ID,
          name: "Rewrite",
          handle: "w1",
        },
        {
          id: OTHER_WORK_ID,
          projectId: PROJECT_ID,
          createdByUserId: USER_ID,
          name: "Polish",
          handle: "w2",
        },
      ]);

      await db.insert(schema.treeLists).values({ id: SCRATCH_SOURCE, workId: OTHER_WORK_ID });
      const seeds = treeSeeder(db);
      await seeds.folder(SOURCE_ID, "part1");
      await seeds.document(SOURCE_ID, "ch1", { id: CH1 });
      await seeds.document(SOURCE_ID, "ch2", { id: CH2 });
      await seeds.document(SCRATCH_SOURCE, "sect-notes", { id: SCRATCH_NOTE });
      await db.insert(schema.threads).values({
        rootThreadId: THREAD.threadId,
        id: THREAD.threadId,
        projectId: PROJECT_ID,
        createdByUserId: USER_ID,
        title: "Renumbering",
        kind: "primary",
        aiWriteMode: "direct",
      });
      await db.insert(schema.threads).values({
        rootThreadId: OTHER.threadId,
        id: OTHER.threadId,
        projectId: PROJECT_ID,
        createdByUserId: USER_ID,
        title: "Polish",
        kind: "primary",
        aiWriteMode: "draft",
      });
      await db
        .insert(schema.turns)
        .values([
          turn(THREAD.turnId, THREAD.threadId, 1),
          turn(NEXT_TURN, THREAD.threadId, 2, THREAD.turnId),
          turn(OTHER.turnId, OTHER.threadId, 1),
        ]);
      await db.insert(schema.threadWorks).values([
        { threadId: THREAD.threadId, workId: WORK_ID, projectId: PROJECT_ID, isPrimary: true },
        { threadId: OTHER.threadId, workId: OTHER_WORK_ID, projectId: PROJECT_ID, isPrimary: true },
      ]);
    });

    function turn(id: string, threadId: string, position: number, parentTurnId?: string) {
      return {
        id,
        threadId,
        position,
        ...(parentTurnId ? { parentTurnId } : {}),
        role: "assistant" as const,
        origin: "assistant" as const,
        status: "complete" as const,
      };
    }

    let composed: Awaited<ReturnType<typeof runtimes.compose>>;
    async function start() {
      const runtime = await runtimes.compose();
      composed = runtime;
      for (const [documentId, markdown] of [
        [CH1, "Chapter one."],
        [CH2, "Chapter two."],
        [SCRATCH_NOTE, "Sect notes."],
      ] as const)
        await writeMarkdown(runtime.app.documentSync, {
          documentId,
          markdown,
          origin: { type: "user", actorUserId: USER_ID },
          threadId: THREAD.threadId,
        });
      return runtimes.script(runtime, THREAD);
    }

    const text = (result: { content: ToolContentPart[] }) => toolContentText(result.content);
    const placement = async (id: string) =>
      (
        await db
          .select({
            name: schema.treeNodes.name,
            parentId: schema.treeNodes.parentId,
            sourceId: schema.treeNodes.listId,
            deletedAt: schema.treeNodes.trashedAt,
          })
          .from(schema.treeNodes)
          .where(eq(schema.treeNodes.id, id))
      )[0];
    const draftOf = (workId: string) => defaultDraftOf(db, workId) as never;
    it("a path that names a folder beside the document it renders as reaches the folder", async () => {
      await treeSeeder(db).folder(SOURCE_ID, "ch1.md");
      const script = await start();
      const { call } = await script.begin();
      const deleted = await call("delete", { path: "ch1.md" });
      expect(deleted.isError, text(deleted)).toBeFalsy();
      expect(text(deleted)).toContain("deleted: 0 inside");
      expect((await placement(CH1))?.deletedAt).toBeNull();
      expect((await placement(CH1))?.name).toBe("ch1");
    });

    function review(script: Awaited<ReturnType<typeof start>>) {
      const routes = selectDraftRouteServices(script.runtime.app);
      const scope = { userId: USER_ID, projectId: PROJECT_ID } as const;
      const item = async (documentId: string) =>
        (
          await handleDraftListRequest(routes, {
            ...scope,
            draft: await draftOf(OTHER_WORK_ID),
          } as never)
        ).items.find((row) => row.documentId === documentId);
      const press = async (verdict: "apply" | "discard", documentId: string) =>
        handlePressRequest(routes, {
          ...scope,
          request: {
            commandId: randomUUID(),
            verdict,
            scope: {
              kind: "document",
              item: draftItemKey(await draftOf(OTHER_WORK_ID), documentId as never),
            },
          },
        } as never);
      return {
        item,
        apply: (documentId: string) => press("apply", documentId),
        discard: (documentId: string) => press("discard", documentId),
      };
    }
    it("reviews and presses a shared draft one readable list at a time", async () => {
      const bob = randomUUID();
      const foreignSpace = randomUUID();
      const foreignList = randomUUID();
      await db.insert(schema.users).values(conformanceUserValues(bob, "scope-bob"));
      await db.insert(schema.projects).values({
        id: foreignSpace,
        treeListId: foreignList,
        userId: USER_ID,
        name: "Atlas",
      });
      await db.insert(schema.spaceMembers).values({
        spaceId: PROJECT_ID,
        userId: bob,
        role: "edit",
      });
      const live = await start();
      const app = live.runtime.app;
      const origin = { spaceId: PROJECT_ID, userId: USER_ID };
      const { createSpaceMounts } = await import("../domains/context/space-mounts.js");
      const { createTestRemovalDeps } = await import("../test-support/document-removal.js");
      const mounts = createSpaceMounts(db, createTestRemovalDeps(db).treeLists);
      const attached = await mounts.attach(origin, {
        targetSpaceId: foreignSpace,
        mode: "edit",
        alias: "atlas",
      });
      expect(attached).not.toBeNull();

      const draft = await draftOf(OTHER_WORK_ID);
      const aliceDraft = runtimes.script(live.runtime, OTHER);
      const put = (script: Awaited<ReturnType<typeof start>>, path: string, content: string) =>
        script.reply(async (call) => {
          await call("write", { path, content });
        });
      await put(live, "~/spaces/atlas/map", "Original");
      await aliceDraft.reply(async (call) => {
        await call("edit", {
          path: "~/spaces/atlas/map",
          edits: [{ oldText: "Original", newText: "Revised" }],
        });
        await call("write", { path: "~/spaces/atlas/new-folder/" });
        await call("write", { path: "origin-note", content: "Origin note" });
      });
      expect(await live.text("~/spaces/atlas/map")).toContain("Original");
      expect(await aliceDraft.text("~/spaces/atlas/map")).toContain("Revised");

      const routes = selectDraftRouteServices(app);
      const review = (userId = USER_ID, listId?: string) =>
        handleDraftListRequest(routes, { draft, userId, projectId: PROJECT_ID, listId } as never);
      const press = (userId: string, listId: string, verdict: "apply" | "discard") =>
        handlePressRequest(routes, {
          projectId: PROJECT_ID,
          userId,
          request: {
            commandId: randomUUID(),
            verdict,
            listId,
            scope: { kind: "draft", draft },
          },
        } as never);
      const beforeRestore = await review();
      const aliceItems = beforeRestore.items;
      const restored = await handlePressRequest(routes, {
        projectId: PROJECT_ID,
        userId: USER_ID,
        request: {
          commandId: randomUUID(),
          verdict: "undo-reply",
          scope: { kind: "turn", turn: OTHER.turnId, thread: OTHER.threadId },
        },
      } as never);
      expect(restored.documents).toEqual(aliceItems.map(({ documentId }) => documentId).sort());
      expect(await aliceDraft.text("~/spaces/atlas/map")).toContain("Original");
      expect((await review()).items).toEqual([]);
      expect((await review()).folders).toEqual([]);

      await handlePressUndoRequest(routes, {
        projectId: PROJECT_ID,
        userId: USER_ID,
        request: { commandId: randomUUID(), pressCommandId: restored.commandId },
      } as never);
      expect(await aliceDraft.text("~/spaces/atlas/map")).toContain("Revised");
      expect((await review()).items.map(({ documentId }) => documentId).sort()).toEqual(
        aliceItems.map(({ documentId }) => documentId).sort(),
      );
      expect((await review()).folders).toEqual(beforeRestore.folders);

      const aliceReview = await review();
      const bobReview = await review(bob);
      expect(aliceReview.lists?.find(({ listId }) => listId === foreignList)).toMatchObject({
        scope: "attached",
        targetSpaceId: foreignSpace,
        pendingDocumentCount: 1,
        pendingFolderCount: 1,
        canApply: true,
      });
      expect(bobReview.lists?.map(({ listId }) => listId)).toEqual([SOURCE_ID]);
      expect(bobReview.items.map(({ listId }) => listId)).toEqual([SOURCE_ID]);
      expect(bobReview.folders).toEqual([]);
      const draftCounts = async (actor: string) =>
        (await app.documentSync.workDrafts.list(OTHER_WORK_ID as never, actor as never)).find(
          ({ id }) => id === draft,
        );
      expect(await draftCounts(USER_ID)).toMatchObject({
        pendingDocumentCount: 2,
        pendingFolderCount: 1,
      });
      expect(await draftCounts(bob)).toMatchObject({
        pendingDocumentCount: 1,
        pendingFolderCount: 0,
      });
      expect(await app.documentSync.drafts.ownerOf(draft)).toMatchObject({
        draft: { projectId: PROJECT_ID },
      });

      await expect(
        handleDraftListRequest(routes, {
          draft,
          userId: USER_ID,
          projectId: foreignSpace,
        } as never),
      ).rejects.toMatchObject({ statusCode: 404 });

      const foreignDoc = aliceReview.items.find(({ listId }) => listId === foreignList);
      expect(foreignDoc).toBeDefined();
      const fork = { kind: "draft", draftId: draft, documentId: foreignDoc?.documentId } as const;
      expect(
        await app.fileAccess.authorize({ accountId: USER_ID } as never, fork as never, "edit"),
      ).toMatchObject({ destination: { kind: "draft", draftId: draft } });
      expect(
        await app.fileAccess.authorize({ accountId: bob } as never, fork as never, "read"),
      ).toMatchObject({ denied: true });

      await press(USER_ID, SOURCE_ID, "apply");
      expect(await live.text("origin-note")).toContain("Origin note");
      expect(await live.text("~/spaces/atlas/map")).toContain("Original");
      const applied = await press(USER_ID, foreignList, "apply");
      expect(await live.text("~/spaces/atlas/map")).toContain("Revised");
      await handlePressUndoRequest(routes, {
        projectId: PROJECT_ID,
        userId: USER_ID,
        request: { commandId: randomUUID(), pressCommandId: applied.commandId },
      } as never);
      expect(await live.text("~/spaces/atlas/map")).toContain("Original");

      await put(aliceDraft, "origin-again", "Another origin note");
      const workCounts = async () =>
        (
          await app.documentSync.workDrafts.countReadableByWork([OTHER_WORK_ID as never], USER_ID)
        ).get(OTHER_WORK_ID as never);
      const setMount = (change: Parameters<typeof mounts.update>[2]) =>
        mounts.update(origin, attached?.nodeId as string, change);

      await setMount({ detach: true });
      expect((await review()).lists?.map(({ listId }) => listId)).toEqual([SOURCE_ID]);
      expect((await review()).items.map(({ listId }) => listId)).toEqual([SOURCE_ID]);
      expect((await review()).folders).toEqual([]);
      expect(await review(USER_ID, foreignList)).toMatchObject({
        lists: [],
        items: [],
        folders: [],
      });
      expect(await draftCounts(USER_ID)).toMatchObject({
        pendingDocumentCount: 1,
        pendingFolderCount: 0,
      });
      expect(await workCounts()).toEqual({ pendingDocumentCount: 1, pendingFolderCount: 0 });
      expect(await press(USER_ID, foreignList, "discard")).toMatchObject({
        skippedLists: [{ listId: foreignList, reason: "unavailable" }],
      });

      await setMount({ restore: true, mode: "read" });
      expect(await workCounts()).toEqual({ pendingDocumentCount: 2, pendingFolderCount: 1 });
      expect((await review()).lists?.find(({ listId }) => listId === foreignList)).toMatchObject({
        pendingDocumentCount: 1,
        pendingFolderCount: 1,
        canApply: false,
        canDiscard: true,
      });
      expect(await press(USER_ID, foreignList, "apply")).toMatchObject({
        skippedLists: [{ listId: foreignList, reason: "read-only" }],
      });
      await press(USER_ID, foreignList, "discard");
      expect((await review()).items.map(({ listId }) => listId)).toEqual([SOURCE_ID]);
      expect((await review()).folders).toEqual([]);

      await setMount({ mode: "edit" });
      await put(live, "~/spaces/atlas/retention", "Keep this file");
      await aliceDraft.reply(async (call) => {
        await call("edit", {
          path: "~/spaces/atlas/retention",
          edits: [{ oldText: "Keep", newText: "Retain" }],
        });
        await call("move", { from: "~/spaces/atlas/retention", to: "~/spaces/atlas/retained" });
        await call("write", {
          path: "~/spaces/atlas/also-staged",
          content: "Attached and restorable",
        });
      });
      await live.reply(async (call) => {
        await call("delete", { path: "~/spaces/atlas/retention" });
      });
      const [trash] = await db
        .select({ id: schema.treeNodes.id, deleteId: schema.treeNodes.trashRecord })
        .from(schema.treeNodes)
        .where(
          and(eq(schema.treeNodes.listId, foreignList), eq(schema.treeNodes.name, "retention")),
        );
      expect(trash?.deleteId).toBeTruthy();
      await db
        .insert(schema.spaceMembers)
        .values({ spaceId: foreignSpace, userId: bob, role: "edit" });
      // A member of B who is no longer in A must not learn which Work holds B's document.
      await db
        .delete(schema.spaceMembers)
        .where(
          and(eq(schema.spaceMembers.spaceId, PROJECT_ID), eq(schema.spaceMembers.userId, bob)),
        );
      expect(
        await app.documentTrash.read(foreignSpace as never, trash?.id as never, bob as never),
      ).toMatchObject({ retention: { kind: "held", works: [] } });
      expect(
        await app.documentTrash.empty(
          foreignSpace as never,
          [{ nodeId: trash?.id as string, deleteId: trash?.deleteId as string }],
          USER_ID as never,
        ),
      ).toMatchObject({ purgedNodeIds: [] });

      const draftOwner = { projectId: PROJECT_ID, workId: OTHER_WORK_ID, draftId: draft } as never;
      await app.documentSync.workDrafts.remove({
        ...(draftOwner as object),
        userId: USER_ID,
      } as never);
      expect(await app.documentSync.workDrafts.restore(draftOwner)).not.toBeNull();
      expect((await review()).items.map(({ listId }) => listId)).toEqual(
        expect.arrayContaining([foreignList, SOURCE_ID]),
      );
      await app.workRepo.archive(OTHER_WORK_ID as never, PROJECT_ID);
      expect(await workCounts()).toBeUndefined();
      expect((await review()).items.map(({ listId }) => listId)).toEqual(
        expect.arrayContaining([foreignList, SOURCE_ID]),
      );
      await softDeleteWork(
        { works: app.workRepo, stopThreads: app.stopThreads },
        OTHER_WORK_ID as never,
        PROJECT_ID,
      );
      expect(await workCounts()).toBeUndefined();
      const restoration = await restoreWork(
        { works: app.workRepo, workContextNotices: app.workContextNotices },
        OTHER_WORK_ID as never,
        PROJECT_ID,
      );
      expect(restoration.changed).toBe(true);
      expect((await review()).items.map(({ listId }) => listId)).toEqual(
        expect.arrayContaining([foreignList, SOURCE_ID]),
      );
      await softDeleteWork(
        { works: app.workRepo, stopThreads: app.stopThreads },
        OTHER_WORK_ID as never,
        PROJECT_ID,
      );
      await setMount({ detach: true });
      await db
        .update(schema.works)
        .set({ deletedAt: new Date(Date.now() - 31 * 86_400_000) })
        .where(eq(schema.works.id, OTHER_WORK_ID));
      expect(await app.recovery.purgeWorks()).toBe(1);
      expect(await app.documentSync.drafts.ownerOf(draft)).toBeNull();
      expect(
        await app.documentTrash.empty(
          foreignSpace as never,
          [{ nodeId: trash?.id as string, deleteId: trash?.deleteId as string }],
          USER_ID as never,
        ),
      ).toMatchObject({ purgedNodeIds: [trash?.id] });
    });

    it("copies Scratch into the manuscript draft and applies only the copy", async () => {
      const script = await start();
      const drafting = runtimes.script(script.runtime, OTHER);
      let result = "";
      await drafting.reply(async (edit) => {
        result = await edit("move", {
          from: ".meridian/works/w2/scratch/sect-notes",
          to: "sect-notes",
        });
      });

      expect(result).toContain("copied to sect-notes");
      expect(await placement(SCRATCH_NOTE)).toMatchObject({
        name: "sect-notes",
        sourceId: SCRATCH_SOURCE,
        deletedAt: null,
      });
      expect(await review(script).item(SCRATCH_NOTE)).toBeUndefined();
      const draft = await draftOf(OTHER_WORK_ID);
      const [copy] = await db
        .select()
        .from(schema.draftTreeNodes)
        .where(
          and(
            eq(schema.draftTreeNodes.draftId, draft),
            eq(schema.draftTreeNodes.listId, SOURCE_ID),
          ),
        );
      expect(copy).toMatchObject({ name: "sect-notes", existsOnlyInDraft: true });
      expect(copy.id).not.toBe(SCRATCH_NOTE);
      expect(await review(script).apply(copy.id)).toMatchObject({ status: "pressed" });
      expect(await placement(copy.id)).toMatchObject({
        name: "sect-notes",
        sourceId: SOURCE_ID,
        deletedAt: null,
      });
      expect(await placement(SCRATCH_NOTE)).toMatchObject({
        name: "sect-notes",
        sourceId: SCRATCH_SOURCE,
        deletedAt: null,
      });
    });

    function refs(blocks: Parameters<typeof walkLinkOccurrences>[0]) {
      return walkLinkOccurrences(blocks).map(({ attrs }) => {
        const ref = parseLinkRef(attrs.ref);
        return ref?.kind === "ahead" && ref.targetDocumentId
          ? documentRef(ref.targetDocumentId)
          : attrs.ref;
      });
    }

    async function refsOf(app: typeof composed.app, id: string) {
      const read = await app.documentSync.readEffectiveBlocks({
        documentId: id as never,
        destination: "live",
      });
      if (!read.ok) throw new Error(JSON.stringify(read.error));
      return refs(read.value.content);
    }

    async function chapterOf(app: typeof composed.app, commentId: string) {
      const [doc] = await db
        .select({ projectId: schema.documents.projectId })
        .from(schema.documents)
        .where(eq(schema.documents.id, commentId as never));
      const result = await app.comments.read({
        projectId: doc.projectId as never,
        userId: USER_ID as never,
        target: commentId,
      });
      return result.comment.source === "writing" ? result.comment.ownerDocumentId : null;
    }

    const commentBody = "---\nstatus: open\n---\n\nOn [ch1](../ch1.md):\n\nCheck this passage.";

    function commentMarks(
      blocks: readonly {
        descendants: (
          fn: (node: {
            marks: readonly { type: { name: string }; attrs: Record<string, unknown> }[];
          }) => void,
        ) => void;
      }[],
    ) {
      const ids = new Set<string>();
      for (const block of blocks) {
        block.descendants((node) => {
          for (const mark of node.marks) {
            if (mark.type.name === "comment" && typeof mark.attrs.id === "string") {
              ids.add(mark.attrs.id);
            }
          }
        });
      }
      return [...ids];
    }

    async function liveCommentMarks(
      app: Awaited<ReturnType<typeof start>>["runtime"]["app"],
      documentId: string,
    ) {
      const read = await app.documentSync.readEffectiveBlocks({
        documentId: documentId as never,
        destination: "live",
      });
      return read.ok ? commentMarks(read.value.content) : [];
    }

    it("presses a draft comment with its chapter, including undo and retained Discard text", async () => {
      const script = await start();
      const app = script.runtime.app;
      const drafting = runtimes.script(script.runtime, OTHER);
      const writer = review(script);
      await writeMarkdown(app.documentSync, {
        documentId: CH1,
        markdown: "Chapter one.\n\nAnother detail.",
        origin: { type: "user", actorUserId: USER_ID },
      });
      await drafting.reply(async (edit) => {
        await edit("comment", {
          action: "add",
          path: "ch1",
          passage: "Chapter one.",
          body: "Check this passage.",
        });
        await edit("edit", {
          path: "ch1",
          edits: [{ oldText: "Another detail.", newText: "Unrelated revision." }],
        });
      });
      const draft = await draftOf(OTHER_WORK_ID);
      const [comment] = await db
        .select()
        .from(schema.draftTreeNodes)
        .where(
          and(
            eq(schema.draftTreeNodes.draftId, draft),
            eq(schema.draftTreeNodes.name, "check-this-passage"),
          ),
        );
      expect(comment).toBeDefined();
      expect(await placement(comment.id)).toBeUndefined();
      const draftRead = await app.documentSync.readEffectiveBlocks({
        documentId: CH1 as never,
        destination: "draft",
        draft,
      });
      expect(
        draftRead.ok && commentMarks(draftRead.value.content),
        JSON.stringify(draftRead),
      ).toContain(comment.id);
      const applied = await writer.apply(CH1);
      expect(await placement(comment.id)).toMatchObject({ deletedAt: null });
      expect(await placement(comment.parentId as string)).toMatchObject({ name: ".comments" });
      expect(await liveCommentMarks(app, CH1)).toContain(comment.id);

      async function undo(pressCommandId: string) {
        await handlePressUndoRequest(selectDraftRouteServices(app), {
          projectId: PROJECT_ID,
          userId: USER_ID,
          request: { commandId: randomUUID(), pressCommandId },
        } as never);
      }
      await undo(applied.commandId);
      expect(await placement(comment.id)).toBeUndefined();
      expect(await liveCommentMarks(app, CH1)).not.toContain(comment.id);
      expect(await writer.item(comment.id)).toBeDefined();

      const reverse = await writer.apply(comment.id);
      expect(await liveCommentMarks(app, CH1)).not.toContain(comment.id);
      expect(await script.text("ch1", "live")).toContain("Another detail.");
      expect(await writer.item(CH1)).toBeDefined();
      await undo(reverse.commandId);
      const discarded = await writer.discard(CH1);
      expect(await placement(comment.id)).toBeUndefined();
      expect(await writer.item(CH1)).toBeUndefined();
      expect(await writer.item(comment.id)).toBeDefined();
      await undo(discarded.commandId);
      const single = await writer.discard(comment.id);
      expect(await writer.item(CH1)).toBeDefined();
      const remaining = await app.documentSync.readEffectiveBlocks({
        documentId: CH1 as never,
        destination: "draft",
        draft,
      });
      expect(remaining.ok && commentMarks(remaining.value.content)).toContain(comment.id);
      expect((await placement(comment.id))?.deletedAt).toBeInstanceOf(Date);
      await undo(single.commandId);
      await handlePressRequest(selectDraftRouteServices(app), {
        projectId: PROJECT_ID,
        userId: USER_ID,
        request: { commandId: randomUUID(), verdict: "discard", scope: { kind: "draft", draft } },
      } as never);
      await asWriter((tree) => {
        tree.restore(LIVE, WRITER, comment.id);
      });
      const restored = await app.documentSync.readEffectiveMarkdown({
        documentId: comment.id as never,
        destination: "live",
      });
      expect(restored.ok && restored.value.content).toContain("Check this passage.");
      expect(await writer.item(CH1)).toBeUndefined();
      expect((await placement(comment.id))?.deletedAt).toBeNull();
    });

    it("restores a chapter and its owned comment in one Trash batch without taking a shared note", async () => {
      const script = await start();
      const app = script.runtime.app;
      const seeds = treeSeeder(db);
      const comment = await seeds.document(SOURCE_ID, ".comments/passage.md");
      const note = await seeds.document(SOURCE_ID, ".context/reference.md");
      const write = (documentId: string, markdown: string) =>
        writeMarkdown(app.documentSync, {
          documentId,
          markdown,
          origin: { type: "user", actorUserId: USER_ID },
        });
      await write(comment, commentBody);
      await write(CH1, "[Chapter one.](.comments/passage.md) [Reference](.context/reference.md)");
      expect(await chapterOf(app, comment)).toBe(CH1);
      const list = await requireTreeList(db, SOURCE_ID);
      async function admit(make: (writer: TreeWriter) => void) {
        const doc = new LoroDoc();
        doc.setPeerId(freshPeerId());
        try {
          const snapshot = await app.treeLists.readSince({
            listId: SOURCE_ID,
            version: new Uint8Array(),
          });
          doc.import(snapshot.update);
          const before = doc.oplogVersion();
          try {
            make(new TreeWriter(doc));
            await app.treeLists.admit({
              list,
              accountId: USER_ID,
              update: doc.export({ mode: "update", from: before }),
            });
          } finally {
            before.free();
          }
        } finally {
          doc.free();
        }
      }
      await admit((writer) => {
        writer.delete(LIVE, WRITER, CH1);
      });
      expect((await placement(comment))?.deletedAt).toBeInstanceOf(Date);
      expect((await placement(note))?.deletedAt).toBeNull();
      const trash = await app.documentTrash.list(PROJECT_ID as never, USER_ID as never);
      expect(trash.map(({ nodeId }) => nodeId)).toContain(CH1);
      expect(trash.map(({ nodeId }) => nodeId)).not.toContain(comment);
      await admit((writer) => {
        writer.restore(LIVE, WRITER, CH1);
      });
      expect((await placement(comment))?.deletedAt).toBeNull();
      expect(await chapterOf(app, comment)).toBe(CH1);
    });

    it("clones owned comment identities for Copy and Extract without cloning external notes", async () => {
      const script = await start();
      const app = script.runtime.app;
      const seeds = treeSeeder(db);
      const comment = await seeds.document(SOURCE_ID, ".comments/passage.md");
      const note = await seeds.document(SOURCE_ID, ".context/reference.md");
      for (const [documentId, markdown] of [
        [comment, commentBody],
        [CH1, "[Chapter one.](.comments/passage.md) [Reference](.context/reference.md)"],
      ])
        await writeMarkdown(app.documentSync, {
          documentId,
          markdown,
          origin: { type: "user", actorUserId: USER_ID },
        });
      expect(await chapterOf(app, comment)).toBe(CH1);
      const { handleContextCopyRequest } = await import("./context-copy-route.js");
      const result = await handleContextCopyRequest(
        {
          ...app,
          availability: app.projectContextAvailability,
          drafts: app.documentSync.drafts,
        },
        {
          projectId: PROJECT_ID,
          userId: USER_ID,
          body: {
            commandId: randomUUID(),
            sources: [{ scheme: "space", path: "ch1", expected: { kind: "file", nodeId: CH1 } }],
            destinationScheme: "space",
            destinationFolderPath: "part1",
          },
        },
      );
      const chapterCopy = result.entries.find(({ copiedFrom }) => copiedFrom === CH1)?.id;
      const commentCopy = result.entries.find(({ copiedFrom }) => copiedFrom === comment)?.id;
      if (!chapterCopy || !commentCopy) throw new Error(JSON.stringify(result));
      expect(commentCopy).not.toBe(comment);
      expect(await refsOf(app, chapterCopy)).toEqual([documentRef(commentCopy), documentRef(note)]);
      expect(await chapterOf(app, commentCopy)).toBe(chapterCopy);

      const outside = await seeds.folder(SOURCE_ID, ".comments");
      await asWriter((writer) => {
        writer.move(LIVE, WRITER, commentCopy, outside);
      });

      await ensurePersonalSpace(db, USER_ID);
      const { call } = await script.begin();
      const across = await call("move", { from: "ch1", to: "~/spaces/me/" });
      expect(across.isError, text(across)).toBeFalsy();
      const [personal] = await db
        .select()
        .from(schema.projects)
        .where(eq(schema.projects.userId, USER_ID))
        .then((projects) => projects.filter(({ id }) => id !== PROJECT_ID));
      const copiedAcross = await db
        .select({ id: schema.documents.id, name: schema.treeNodes.name })
        .from(schema.documents)
        .innerJoin(schema.treeNodes, eq(schema.treeNodes.id, schema.documents.id))
        .where(eq(schema.documents.projectId, personal.id as never));
      expect(copiedAcross).toHaveLength(2);
      const crossComment = copiedAcross.find(({ name }) => name === "passage");
      const crossChapter = copiedAcross.find(({ name }) => name === "ch1");
      if (!crossComment || !crossChapter) throw new Error(JSON.stringify(copiedAcross));
      expect(await refsOf(app, crossChapter.id)).toEqual([
        documentRef(crossComment.id),
        documentRef(note),
      ]);
      expect(await chapterOf(app, crossComment.id)).toBe(crossChapter.id);

      const extracted = await app.extractToSpace(
        { spaceId: PROJECT_ID, userId: USER_ID as never },
        { folderPath: "part1/", title: "Extracted", alias: "extracted" },
      );
      expect(extracted).toMatchObject({ ok: true, value: { extractedDocumentCount: 2 } });
      const successors = await db.select().from(schema.documentSuccessions);
      const extractedChapter = successors.find(
        ({ oldDocumentId }) => oldDocumentId === chapterCopy,
      )?.newDocumentId;
      const extractedComment = successors.find(
        ({ oldDocumentId }) => oldDocumentId === commentCopy,
      )?.newDocumentId;
      if (!extractedChapter || !extractedComment) throw new Error(JSON.stringify(successors));
      expect(await refsOf(app, extractedChapter)).toEqual([
        documentRef(extractedComment),
        documentRef(note),
      ]);
      expect(await chapterOf(app, extractedComment)).toBe(extractedChapter);
      expect((await placement(commentCopy))?.deletedAt).toBeInstanceOf(Date);
      expect((await placement(comment))?.deletedAt).toBeNull();
      expect((await placement(note))?.deletedAt).toBeNull();
    });

    it("a whole-item Discard of a moved, edited document takes its text too and leaves the draft open", async () => {
      const script = await start();
      const drafting = runtimes.script(script.runtime, OTHER);
      const writer = review(script);
      await drafting.reply(async (edit) => {
        await edit("edit", { path: "ch1", edits: [{ oldText: "one", newText: "ONE" }] });
        await edit("move", { from: "ch1", to: "part1/ch1-moved" });
      });
      const seen = await writer.item(CH1);
      expect(seen).toMatchObject({ tree: { movedFrom: { path: "/ch1" } } });
      expect(await writer.discard(CH1)).toMatchObject({
        status: "pressed",
        documents: [CH1],
        items: [{ node: CH1, tree: true }],
      });
      expect(await writer.item(CH1)).toBeUndefined();
      expect(await placement(CH1)).toMatchObject({ name: "ch1", deletedAt: null });
    });

    it("a move of a document live deleted waits for its restore; Discard drops a move and its text", async () => {
      const script = await start();
      const drafting = runtimes.script(script.runtime, OTHER);
      const draft = (tool: string, args: Record<string, unknown>) =>
        drafting.reply(async (edit) => {
          await edit(tool, args);
        });
      const writer = review(script);

      await draft("move", { from: "ch1", to: "part1/ch1-moved" });
      await script.reply(async (edit) => {
        await edit("delete", { path: "ch1" });
        await edit("write", { path: "new-ch1", content: "New." });
      });
      expect(await writer.item(CH1)).toBeUndefined();
      expect(await writer.apply(CH1)).toMatchObject({ status: "pressed", items: [] });
      expect((await placement(CH1))?.deletedAt).not.toBeNull();
      await script.reply(async (edit) => {
        await edit("move", { from: "ch1", to: "ch1" });
      });
      expect(await writer.apply(CH1)).toMatchObject({
        status: "pressed",
        items: [{ node: CH1, tree: true }],
      });
      expect(await placement(CH1)).toMatchObject({ name: "ch1-moved", deletedAt: null });

      await draft("delete", { path: "ch2" });
      expect(await writer.item(CH2)).toMatchObject({ tree: expect.anything() });
      await script.reply(async (edit) => {
        await edit("delete", { path: "ch2" });
      });
      expect(await writer.item(CH2)).toBeUndefined();
      expect((await placement(CH2))?.deletedAt).not.toBeNull();

      await draft("edit", { path: "part1/ch1-moved", edits: [{ oldText: "one", newText: "ONE" }] });
      await draft("move", { from: "part1/ch1-moved", to: "ch1-final" });
      expect(await writer.discard(CH1)).toMatchObject({
        status: "pressed",
        documents: [CH1],
        items: [{ node: CH1, tree: true }],
      });
      expect(await writer.item(CH1)).toBeUndefined();
      expect(await drafting.text("part1/ch1-moved")).not.toContain("ONE");

      await draft("move", { from: "part1/ch1-moved", to: "ch1-c" });
      expect(await writer.apply(CH1)).toMatchObject({ status: "pressed" });
      expect(await placement(CH1)).toMatchObject({ name: "ch1-c", deletedAt: null });
    });

    const store = () =>
      createDrizzleTreeListStore({ db, arrivals: createDrizzleLinkAheadRegistry(db, {}) });
    const asWriter = async (make: (writer: TreeWriter) => void) =>
      store().submit({
        lists: [await requireTreeList(db, SOURCE_ID)],
        make: ([{ writer }]) => make(writer),
      });
    const WRITER = userActor(USER_ID);
    const placementsNamed = async (name: string) =>
      db
        .select({ id: schema.treeNodes.id, deletedAt: schema.treeNodes.trashedAt })
        .from(schema.treeNodes)
        .where(eq(schema.treeNodes.name, name));
    const drafting = (script: Awaited<ReturnType<typeof start>>) =>
      runtimes.script(script.runtime, OTHER);

    it("a stale path reaches the node the model meant, and the result says what the writer did", async () => {
      const script = await start();
      const { call } = await script.begin();
      await call("ls", { path: "." });
      await asWriter((writer) => writer.rename(LIVE, WRITER, CH1, "The Fall"));
      const moved = await call("move", { from: "ch1", to: "part1/ch1" });
      expect(moved.isError, text(moved)).toBeFalsy();
      expect(text(moved)).toMatch(
        /^Moved ch1 to part1\/The Fall\.\nstatus: success; path: part1\/The Fall; handle: e\d+; version: live\n\nconcurrent tree changes by the user:\n {2}renamed: ch1 → The Fall$/,
      );
      expect(await placement(CH1)).toMatchObject({ name: "The Fall" });
    });

    it("a name given to another document since still reaches the node the model was shown", async () => {
      const script = await start();
      const { call } = await script.begin();
      await call("ls", { path: "." });
      await asWriter((writer) => writer.rename(LIVE, WRITER, CH1, "The Fall"));
      const fresh = await treeSeeder(db).document(SOURCE_ID, "ch1", { actor: WRITER });
      const deleted = await call("delete", { path: "ch1" });
      expect(deleted.isError, text(deleted)).toBeFalsy();
      expect(text(deleted)).toContain("renamed: ch1 → The Fall");
      expect((await placement(CH1))?.deletedAt).not.toBeNull();
      expect((await placement(fresh))?.deletedAt).toBeNull();
      const again = await call("delete", { path: "ch1" });
      expect(text(again)).toContain("already deleted");
    });

    it("moves several into a folder, deletes it with what is inside, and restores it whole", async () => {
      const script = await start();
      const { call } = await script.begin();
      expect(text(await call("write", { path: "Arc 2/" }))).toMatch(
        /^Created the folder\.\nstatus: success; handle: e\d+; version: live$/,
      );
      const moved = await call("move", { from: ["ch1", "ch2", "missing"], to: "Arc 2/" });
      expect(text(moved)).toContain("moved: 2 of 3");
      expect(text(moved)).toContain("not moved: missing (not found)");
      const deleted = await call("delete", { path: "Arc 2/" });
      expect(text(deleted)).toMatch(
        /^Moved to Trash\.\nstatus: success; handle: e\d+; version: live; deleted: 2 inside$/,
      );
      const { documentTrash } = script.runtime.app;
      const entries = await documentTrash.list(PROJECT_ID as ProjectId, USER_ID);
      expect(entries).toHaveLength(1);
      const restored = await call("move", { from: "Arc 2/", to: "Arc 2/" });
      expect(restored.isError, text(restored)).toBeFalsy();
      expect(await documentTrash.list(PROJECT_ID as ProjectId, USER_ID)).toEqual([]);
      expect((await placement(CH2))?.deletedAt).toBeNull();
      await call("delete", { path: "Arc 2/" });
      const undone = await call("undo", { path: "Arc 2/" });
      expect(text(undone), text(undone)).toContain("status: reversed");
      expect((await placement(CH2))?.deletedAt).toBeNull();
    });

    it("a draft can create, rename, reorder and delete folders; live stays as it was", async () => {
      const script = await start();
      await drafting(script).reply(async (edit) => {
        expect(await edit("write", { path: "Arc 3/" })).toContain("not applied yet");
        await edit("move", { from: ["ch1", "ch2"], to: "Arc 3/" });
        await edit("move", { from: "Arc 3/", to: "Part Three/" });
        await edit("move", { from: "Part Three/", to: "Part Three/", position: "start" });
      });
      const draft = await draftOf(OTHER_WORK_ID);
      const live = await store().read({
        lists: [await requireTreeList(db, SOURCE_ID)],
        view: ([{ writer }]) => [...writer.view(LIVE).nodes.values()].map((n) => n.name),
      });
      const work = await store().read({
        lists: [await requireTreeList(db, SOURCE_ID)],
        view: ([{ writer }]) =>
          [...writer.view({ draft: draft }).nodes.values()].map((n) => n.name),
      });
      expect(live).not.toContain("Part Three");
      expect(work).toContain("Part Three");
      expect(work).not.toContain("Arc 3");
      expect((await placement(CH1))?.name).toBe("ch1");
      await drafting(script).reply(async (edit) => {
        await edit("delete", { path: "Part Three/" });
      });
    });

    describe("undo by the receipt", () => {
      it("takes back a live move", async () => {
        const script = await start();
        const { call } = await script.begin();
        await call("move", { from: "ch1", to: "part1/ch1" });
        const undone = await call("undo", { path: "part1/ch1" });
        expect(text(undone), text(undone)).toContain("status: reversed; path: ch1");
        expect(await placement(CH1)).toMatchObject({ name: "ch1" });
      });

      it("still takes back a drafted move after its Apply landed it", async () => {
        const script = await start();
        await drafting(script).reply(async (edit) => {
          await edit("move", { from: "ch1", to: "part1/ch1" });
        });
        expect(await review(script).apply(CH1)).toMatchObject({ status: "pressed" });
        const { call } = await drafting(script).begin();
        const undone = await call("undo", { path: "part1/ch1" });
        expect(text(undone), text(undone)).toContain("status: reversed");
        expect((await placement(CH1))?.name).toBe("ch1");
      });

      it("a drafted move is the turn's restore's: it takes the move back, its Undo brings it back, the card offers no Undo", async () => {
        const script = await start();
        await drafting(script).reply(async (edit) => {
          await edit("move", { from: "ch1", to: "part1/ch1" });
        });
        const sync = composed.app.documentSync;
        const chip = () =>
          sync.getDocumentAndTreeChip(OTHER.threadId as never, OTHER.turnId as never);
        expect(await chip()).toMatchObject({ control: "undo" });
        const routes = selectDraftRouteServices(script.runtime.app);
        const scope = { userId: USER_ID, projectId: PROJECT_ID } as const;
        const restored = await handlePressRequest(routes, {
          ...scope,
          request: {
            commandId: randomUUID(),
            verdict: "undo-reply",
            scope: { kind: "turn", turn: OTHER.turnId, thread: OTHER.threadId },
          },
        } as never);
        expect(restored.items).toEqual([{ node: CH1, tree: true }]);
        expect(await review(script).item(CH1)).toBeUndefined();
        expect(await chip()).toMatchObject({
          drafts: { [CH1]: "undone" },
          redo: restored.commandId,
        });
        await handlePressUndoRequest(routes, {
          ...scope,
          request: { commandId: randomUUID(), pressCommandId: restored.commandId },
        } as never);
        expect(await review(script).item(CH1)).toBeDefined();
        expect(await chip()).toMatchObject({ drafts: { [CH1]: "pending" }, control: "undo" });
        expect((await placement(CH1))?.parentId).toBeNull();
      });

      it("says nothing can be undone once the Work discarded the change", async () => {
        const script = await start();
        await drafting(script).reply(async (edit) => {
          await edit("move", { from: "ch1", to: "part1/ch1" });
        });
        await review(script).discard(CH1);
        const { call } = await drafting(script).begin();
        const undone = await call("undo", { path: "ch1" });
        expect(undone.isError).toBeFalsy();
        expect(text(undone)).toContain("status: cant_undo_changed");
      });
    });

    describe("one Undo history, and a name that means the node it was shown as", () => {
      const asNewDoc = (name: string) =>
        treeSeeder(db).document(SOURCE_ID, name, { actor: WRITER });
      const live = async (script: Awaited<ReturnType<typeof start>>) => (await script.begin()).call;
      const ls = async (call: Awaited<ReturnType<typeof live>>, path: string) =>
        text(await call("ls", { path }));

      it("undo reaches a move by any moved document's path, and by count across text and tree", async () => {
        const script = await start();
        let { call } = await script.begin();
        await call("move", { from: ["ch1", "ch2"], to: "part1/" });
        await call("edit", { path: "part1/ch1", edits: [{ oldText: "one", newText: "ONE" }] });
        ({ call } = await script.begin());
        const first = await call("undo", { path: "part1/ch1" });
        expect(text(first), text(first)).toContain("undone: e");
        const second = await call("undo", { path: "part1/ch2" });
        expect(second.isError, text(second)).toBeFalsy();
        expect(text(second)).toContain("status: reversed; path: ch2");
        expect(await ls(call, ".")).toContain("\n  ch1");
        await call("move", { from: "ch1", to: "part1/ch1" });
        await call("edit", { path: "part1/ch1", edits: [{ oldText: "one", newText: "1" }] });
        ({ call } = await script.begin());
        const both = await call("undo", { path: "part1/ch1", count: 2 });
        expect(both.isError, text(both)).toBeFalsy();
        expect(await ls(call, ".")).toContain("\n  ch1");
        call = await live(await start());
        await call("write", { path: "born", content: "Fresh." });
        const gone = await call("undo", { path: "born" });
        expect(gone.isError, text(gone)).toBeFalsy();
        expect(await ls(call, ".")).not.toContain("born");
      });

      it("undoing a folder create leaves what the writer put in it, and the folder standing", async () => {
        const call = await live(await start());
        await call("write", { path: "newfolder/" });
        await asWriter((writer) => {
          const folder = [...writer.view(LIVE).nodes.values()].find((n) => n.name === "newfolder");
          writer.create(LIVE, WRITER, {
            kind: "document",
            filetype: "markdown",
            name: "another",
            parent: folder?.id as string,
          });
        });
        const undone = await call("undo", { path: "newfolder/" });
        expect(text(undone), text(undone)).toContain(
          "kept: newfolder/ with newfolder/another, added by the user",
        );
        expect(await ls(call, "newfolder/")).toContain("another");
      });

      it("a refused move stores nothing", async () => {
        const call = await live(await start());
        const refused = await call("move", { from: "part1/", to: "part1/new/part1/" });
        expect(text(refused)).toContain("inside itself");
        expect(await ls(call, "part1/")).not.toContain("new/");
      });

      it("every printed path is a name shown: a read, a grep hit, and a listing record what they printed", async () => {
        const call = await live(await start());
        await call("ls", { path: "." });
        await asWriter((writer) => writer.rename(LIVE, WRITER, CH1, "NewName"));
        expect(text(await call("read", { path: "ch1" }))).toContain("Read NewName (1 block).");
        await asWriter((writer) => writer.rename(LIVE, WRITER, CH1, "Third"));
        const fresh = await asNewDoc("NewName");
        const deleted = await call("delete", { path: "NewName" });
        expect(deleted.isError, text(deleted)).toBeFalsy();
        expect((await placement(CH1))?.deletedAt).not.toBeNull();
        expect((await placement(fresh))?.deletedAt).toBeNull();
      });

      it("grep records the paths it printed", async () => {
        const call = await live(await start());
        expect(text(await call("grep", { pattern: "Chapter one", path: "." }))).toContain("ch1");
        await asWriter((writer) => writer.rename(LIVE, WRITER, CH1, "Moved"));
        const fresh = await asNewDoc("ch1");
        const deleted = await call("delete", { path: "ch1" });
        expect(deleted.isError, text(deleted)).toBeFalsy();
        expect((await placement(CH1))?.deletedAt).not.toBeNull();
        expect((await placement(fresh))?.deletedAt).toBeNull();
      });

      it("a name shown in the other view and reused in this one names nothing", async () => {
        const script = await start();
        const shared = drafting(script);
        const draftEdit = await shared.begin();
        await draftEdit.call("write", { path: "private/" });
        await asWriter((writer) =>
          writer.create(LIVE, WRITER, {
            kind: "folder",
            name: "private",
            parent: ROOT,
          }),
        );
        await db
          .update(schema.threads)
          .set({ aiWriteMode: "direct" })
          .where(eq(schema.threads.id, OTHER.threadId));
        const now = await shared.begin();
        const refused = await now.call("delete", { path: "private/" });
        expect(text(refused), text(refused)).toContain("status: document_not_found");
        expect((await placementsNamed("private")).every((row) => row.deletedAt === null)).toBe(
          true,
        );
      });

      it("a move into a folder deleted since is made and the folder stands: kept, with who deleted it", async () => {
        const call = await live(await start());
        await call("ls", { path: "part1/" });
        await call("ls", { path: "." });
        await asWriter((writer) => {
          const folder = [...writer.view(LIVE).nodes.values()].find((n) => n.name === "part1");
          writer.delete(LIVE, WRITER, folder?.id as string);
        });
        const moved = await call("move", { from: "ch1", to: "part1/ch1" });
        expect(moved.isError, text(moved)).toBeFalsy();
        expect(text(moved)).toContain("kept: part1/, deleted by the user after you last listed it");
        expect((await placement(CH1))?.deletedAt).toBeNull();
      });

      it("move restores a trashed path only when no live node holds it", async () => {
        const call = await live(await start());
        await call("delete", { path: "ch1" });
        await call("delete", { path: ".meridian/works/w2/scratch/sect-notes" });
        const refused = await call("move", { from: "sect-notes", to: "sect-notes" });
        expect((await placement(SCRATCH_NOTE))?.deletedAt).not.toBeNull();
        expect(text(refused)).not.toContain("status: success");
        const blocker = await asNewDoc("ch1");
        const moved = await call("move", { from: "ch1", to: "blocker" });
        expect(moved.isError, text(moved)).toBeFalsy();
        expect((await placement(blocker))?.name).toBe("blocker");
        expect((await placement(CH1))?.deletedAt).not.toBeNull();
        const restored = await call("move", { from: "ch1", to: "ch1" });
        expect(restored.result).toMatchObject({ tree: { restored: 1 } });
        expect((await placement(CH1))?.deletedAt).toBeNull();
      });

      it("a reply that only moved, copied and created has a card, and its Undo takes it back", async () => {
        await ensurePersonalSpace(db, USER_ID);
        const script = await start();
        const { call } = await script.begin();
        await call("move", { from: "ch1", to: "~/spaces/me/mine" });
        await call("move", { from: "ch2", to: "part1/" });
        await call("write", { path: "fresh", content: "Hi." });
        const sync = composed.app.documentSync;
        const listed = await sync.listEditedDocumentsForTurn(
          THREAD.threadId as never,
          THREAD.turnId as never,
        );
        expect(listed.map((document) => document.documentId)).toEqual(
          expect.arrayContaining([CH2] as never[]),
        );
        const chip = await sync.getDocumentAndTreeChip(
          THREAD.threadId as never,
          THREAD.turnId as never,
        );
        expect(chip).toMatchObject({ control: "undo" });
        const card = (commandId = randomUUID()) =>
          pressReply(
            {
              ...composed.app,
              workContextNotices: {
                ...composed.app.workContextNotices,
                workChanged: async () => {},
              },
              stopThreads: async () => {},
            },
            {
              threadId: THREAD.threadId as never,
              turnId: THREAD.turnId as never,
              userId: USER_ID as never,
              commandId: commandId as never,
            },
          );
        const clicked = randomUUID();
        const undone = await card(clicked);
        expect(undone.status, JSON.stringify(undone)).toBe("pressed");
        const receipts = async () => (await db.select().from(schema.treeEditReceipts)).length;
        const stored = await receipts();
        expect(await card(clicked)).toEqual(undone);
        expect(await receipts()).toBe(stored);
        const { call: after } = await script.begin();
        expect(await ls(after, ".")).toContain("ch1");
        expect(await ls(after, ".")).toContain("ch2");
        expect(await ls(after, ".")).not.toContain("fresh");
        expect(await ls(after, "~/spaces/me/")).not.toContain("mine");
        expect(
          await sync.getDocumentAndTreeChip(THREAD.threadId as never, THREAD.turnId as never),
        ).toMatchObject({ undone: true, control: "view_change" });
      });

      it("a Copy's operation id: a resend answers the stored result, another request or another account's is command_conflict", async () => {
        const { createCopyCommands } = await import("../domains/context/copy/copy-commands.js");
        const other = {
          user: "00000000-0000-4000-8000-000000000d71",
          project: "00000000-0000-4000-8000-000000000d72",
        };
        await db.insert(schema.users).values(conformanceUserValues(other.user, "copy-other"));
        await db.insert(schema.projects).values({
          id: other.project,
          userId: other.user,
          name: "B",
        });
        const mine = createCopyCommands(db, { userId: USER_ID, projectId: PROJECT_ID });
        const theirs = createCopyCommands(db, { userId: other.user, projectId: other.project });
        const copyTo = (destinationUri: string) => ({
          kind: "copy" as const,
          sources: [],
          destinationUri,
        });
        const copied = { ok: true, value: { created: [] } } as never;
        const conflict = (uri: string) => ({ ok: false, error: { code: "command_conflict", uri } });
        const id = randomUUID();
        let ran = 0;
        const run = async () => {
          ran += 1;
          return copied;
        };
        expect(await mine.execute(id, copyTo("a/"), "a/", run)).toEqual(copied);
        expect(await mine.execute(id, copyTo("a/"), "a/", run)).toEqual(copied);
        expect(await mine.execute(id, copyTo("b/"), "b/", run)).toEqual(conflict("b/"));
        expect(await theirs.execute(id, copyTo("a/"), "a/", run)).toEqual(conflict("a/"));
        expect(ran).toBe(1);
      });

      it("a Draft turn copies into the Personal Space draft and turn restore reverses both lists", async () => {
        await ensurePersonalSpace(db, USER_ID);
        const script = await start();
        const drafting = runtimes.script(script.runtime, OTHER);
        const { call } = await drafting.begin();
        const replaced = await call("edit", {
          path: "ch1",
          edits: [{ oldText: "one", newText: "ONE" }],
        });
        expect(replaced.isError, text(replaced)).toBeFalsy();
        const moved = await call("move", { from: "ch1", to: "~/spaces/me/mine" });
        expect(moved.isError, text(moved)).toBeFalsy();
        expect(text(moved)).toContain("the original is still at");
        const { call: liveCall } = await script.begin();
        expect(await ls(liveCall, "~/")).toContain("spaces/");
        expect(await ls(liveCall, "~/")).toContain(".mars/");
        expect(await ls(liveCall, "~/spaces/")).toContain("me/");
        expect(await ls(liveCall, "~/spaces/me/")).not.toContain("mine");
        expect(await ls(call, "~/spaces/me/")).toContain("mine");
        expect(await ls(call, ".")).toContain("ch1");
        expect(await drafting.text("~/spaces/me/mine")).toContain("Chapter ONE.");
        expect(await script.text("ch1")).toContain("Chapter one.");
        const draftedMove = await call("move", { from: "ch1", to: "part1/ch1" });
        expect(draftedMove.isError, text(draftedMove)).toBeFalsy();
        const sync = script.runtime.app.documentSync;
        expect(
          await sync.listEditedDocumentsForTurn(OTHER.threadId as never, OTHER.turnId as never),
        ).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ documentId: CH1, scope: "draft" }),
            expect.objectContaining({ uri: "~/spaces/me/mine", scope: "draft" }),
          ]),
        );
        const routes = selectDraftRouteServices(script.runtime.app);
        const draft = await draftOf(OTHER_WORK_ID);
        const review = await handleDraftListRequest(routes, {
          draft,
          userId: USER_ID,
          projectId: PROJECT_ID,
        } as never);
        const personal = await script.runtime.app.spaceMounts.listForViewer({
          spaceId: PROJECT_ID,
          userId: USER_ID,
        });
        expect(review.lists).toContainEqual(
          expect.objectContaining({
            targetSpaceId: personal.personalMount?.targetSpaceId,
            scope: "attached",
            canApply: true,
            pendingDocumentCount: 1,
          }),
        );
        const undone = await handlePressRequest(routes, {
          projectId: PROJECT_ID,
          userId: USER_ID,
          request: {
            commandId: randomUUID(),
            verdict: "undo-reply",
            scope: { kind: "turn", turn: OTHER.turnId, thread: OTHER.threadId },
          },
        } as never);
        expect(undone.documents).toContain(CH1);
        expect(await ls(call, "~/spaces/me/")).not.toContain("mine");
        expect(await drafting.text("ch1")).toContain("Chapter one.");
        expect(
          await sync.getDocumentAndTreeChip(OTHER.threadId as never, OTHER.turnId as never),
        ).toMatchObject({ drafts: { [CH1]: "undone" } });
      });
    });

    describe("a card Undo of a turn that made a Work and edited a document", () => {
      const NEW_WORK_ID = "00000000-0000-4000-8000-000000000d20";
      const NEW_WORK_THREAD = "00000000-0000-4000-8000-000000000d21";

      async function madeWorkAndEdited() {
        const script = await start();
        await db.insert(schema.works).values({
          id: NEW_WORK_ID,
          projectId: PROJECT_ID,
          createdByUserId: USER_ID,
          name: "Fresh",
          handle: "w3",
        });
        await db.insert(schema.threads).values({
          rootThreadId: NEW_WORK_THREAD,
          id: NEW_WORK_THREAD,
          projectId: PROJECT_ID,
          createdByUserId: USER_ID,
          title: "Fresh",
          kind: "primary",
          aiWriteMode: "direct",
        });
        await db.insert(schema.threadWorks).values({
          threadId: NEW_WORK_THREAD,
          workId: NEW_WORK_ID,
          projectId: PROJECT_ID,
          isPrimary: true,
        });
        await db.insert(schema.turnBlocks).values({
          id: randomUUID(),
          turnId: THREAD.turnId,
          blockType: "custom",
          sequence: 1,
          content: {
            metadata: {
              workReceipt: {
                operation: "create",
                changed: true,
                workId: NEW_WORK_ID,
                workName: "Fresh",
                before: null,
                after: { name: "Fresh", goal: null, status: null, archived: false },
                inverse: { command: "delete", workId: NEW_WORK_ID },
              },
            },
          },
        } as never);
        await script.reply(async (edit) => {
          await edit("edit", { path: "ch1", edits: [{ oldText: "one", newText: "ONE" }] });
        });
        return script;
      }
      const card = (
        script: Awaited<ReturnType<typeof start>>,
        commandId = randomUUID(),
        thread = THREAD,
      ) =>
        pressReply(
          {
            ...script.runtime.app,
            workContextNotices: { ...composed.app.workContextNotices, workChanged: async () => {} },
            stopThreads: script.runtime.app.stopThreads,
          },
          {
            threadId: thread.threadId as never,
            turnId: thread.turnId as never,
            userId: USER_ID as never,
            commandId: commandId as never,
          },
        );
      const workDeleted = async () =>
        (
          await db
            .select({ deletedAt: schema.works.deletedAt })
            .from(schema.works)
            .where(eq(schema.works.id, NEW_WORK_ID))
        )[0]?.deletedAt != null;
      const ch1 = async (script: Awaited<ReturnType<typeof start>>) => script.text("ch1", "live");
      const claims = async () =>
        (await db.select().from(schema.commands).where(eq(schema.commands.kind, "press"))).length;

      it("takes back and redoes the document and Work, and a resend answers the Undo", async () => {
        const script = await madeWorkAndEdited();
        expect(await ch1(script)).toContain("ONE");
        const id = randomUUID();
        const undone = await card(script, id);
        expect(undone.works, JSON.stringify(undone)).toEqual([0]);
        expect(undone.status).toBe("pressed");
        expect(await workDeleted()).toBe(true);
        expect(await ch1(script)).toContain("one");
        expect(await claims()).toBe(1);
        expect(await card(script, id)).toEqual(undone);
        expect(await claims()).toBe(1);
        const app = {
          ...script.runtime.app,
          workContextNotices: { ...composed.app.workContextNotices, workChanged: async () => {} },
        };
        await handlePressUndoRequest(selectDraftRouteServices(app), {
          projectId: PROJECT_ID,
          userId: USER_ID,
          request: { commandId: randomUUID(), pressCommandId: id },
        } as never);
        expect(await workDeleted()).toBe(false);
        expect(await ch1(script)).toContain("ONE");
      });

      it("a crash after the documents and before the commit leaves neither half", async () => {
        const script = await madeWorkAndEdited();
        const id = randomUUID();
        const remove = setTestHook("command.beforeCommit", async () => {
          throw new Error("crash between the halves");
        });
        try {
          await expect(card(script, id)).rejects.toThrow("crash between the halves");
        } finally {
          remove();
        }
        expect(await workDeleted()).toBe(false);
        expect(await ch1(script)).toContain("ONE");
        expect(await claims()).toBe(0);
        const undone = await card(script, id);
        expect(undone.works).toEqual([0]);
        expect(await workDeleted()).toBe(true);
        expect(await ch1(script)).toContain("one");
      });

      it("against a Work delete of the same Work: one waits for the other, neither deadlocks", async () => {
        const script = await madeWorkAndEdited();
        const { app } = script.runtime;
        const raced = await race<"undo" | "delete">(
          db,
          {
            undo: () => card(script),
            delete: () =>
              softDeleteWork(
                { works: app.workRepo, stopThreads: app.stopThreads },
                NEW_WORK_ID as never,
                PROJECT_ID,
              ),
          },
          "undo",
          "command.beforeCommit",
        );
        expect(raced.by.undo).toMatchObject({ ok: true });
        expect(raced.by.delete).toMatchObject({ ok: true });
        expect(raced.bWaited).toBe(true);
        expect(await workDeleted()).toBe(true);
        expect(await ch1(script)).toContain("one");
      });

      it("against the runtime's thread lock on the made Work's chat: neither deadlocks", async () => {
        const script = await madeWorkAndEdited();
        const threadLock = createDrizzleThreadLock(db);
        const raced = await race<"undo" | "inbox">(
          db,
          {
            undo: () => card(script),
            inbox: () => threadLock.withThreadLock(NEW_WORK_THREAD as never, async () => "held"),
          },
          "undo",
          "command.beforeCommit",
        );
        expect(raced.by.undo, JSON.stringify(raced.by.undo)).toMatchObject({ ok: true });
        expect(raced.by.inbox, JSON.stringify(raced.by.inbox)).toMatchObject({ ok: true });
        expect(raced.bWaited).toBe(true);
        expect(await workDeleted()).toBe(true);
      });

      it("against a second reversal in the same chat: the second reads what the first left", async () => {
        const script = await madeWorkAndEdited();
        const raced = await race<"first" | "second">(
          db,
          { first: () => card(script), second: () => card(script) },
          "first",
          "command.beforeCommit",
        );
        expect(raced.by.first).toMatchObject({ ok: true });
        expect(raced.by.second).toMatchObject({ ok: true });
        expect(raced.bWaited).toBe(true);
        expect(await claims()).toBe(2);
        expect(await workDeleted()).toBe(true);
        expect(await ch1(script)).toContain("one");
      });

      it("another Work's write racing the card Undo lands beside it", async () => {
        const script = await madeWorkAndEdited();
        const other = runtimes.script(script.runtime, OTHER);
        const raced = await race<"undo" | "draft">(
          db,
          {
            undo: () => card(script),
            draft: () =>
              other.reply(async (edit) => {
                await edit("edit", {
                  path: "ch1",
                  edits: [{ oldText: "Chapter", newText: "Part" }],
                });
              }),
          },
          "undo",
          "command.beforeCommit",
        );
        expect(raced.by.undo, JSON.stringify(raced.by.undo)).toMatchObject({ ok: true });
        expect(raced.by.draft).toMatchObject({ ok: true });
        expect(await claims()).toBe(1);
        expect(await workDeleted()).toBe(true);
      });
    });
  });
}
