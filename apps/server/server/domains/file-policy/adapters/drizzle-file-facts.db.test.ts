import { newDraftId } from "@meridian/contracts";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import {
  documents,
  drafts,
  projects,
  spaceMembers,
  threads,
  treeLists,
  turns,
  uploadIntakes,
  users,
  works,
} from "@meridian/database/schema";
import { LIVE } from "@meridian/project-tree";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { deleteDrizzleRows, useRollbackTestDatabase } from "../../../test-support/drizzle-reset.js";
import { drizzleFileAccess } from "../../../test-support/file-grants.js";
import { requireTreeList, treeSeeder } from "../../../test-support/tree-seed.js";
import { insertWorks } from "../../../test-support/work-rows.js";
import { createSpaceMounts } from "../../context/index.js";
import { ensurePersonalSpace } from "../../projects/index.js";
import { createDrizzleThreadRepository } from "../../threads/adapters/drizzle/thread-repository.js";
import { requireThreadOwner } from "../../threads/index.js";
import { createDrizzleTreeListStore } from "../../tree/adapters/drizzle-tree-list-store.js";
import { createDrizzleFileFacts } from "./drizzle-file-facts.js";

const RUN_DB_TESTS = process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true";
const DATABASE_URL = process.env.DATABASE_URL;
if (!RUN_DB_TESTS || !DATABASE_URL) {
  describe.skip("drizzle file facts (postgres)", () => {});
} else {
  describe("drizzle file facts (postgres)", () => {
    const u = "00000000-0000-4000-8000-000000000a00";
    const p = "00000000-0000-4000-8000-000000000a01";
    const noWork = "00000000-0000-4000-8000-000000000a02";
    const a = "00000000-0000-4000-8000-000000000a03";
    const manuscript = "00000000-0000-4000-8000-000000000a10";
    const scratch = "00000000-0000-4000-8000-000000000a11";
    const lineageScratch = "00000000-0000-4000-8000-000000000a12";
    const rootThread = "00000000-0000-4000-8000-000000000a13";
    let chapters = "";
    let arc = "";
    let chapter = "";
    let note = "";
    let lineageNote = "";
    const database = useRollbackTestDatabase(DATABASE_URL, {
      prepareSuite: (db) => deleteDrizzleRows(db, [users]),
    });

    beforeEach(async () => {
      const db = database.current;
      await db.insert(users).values(conformanceUserValues(u, "file-facts"));
      await db
        .insert(projects)
        .values({ treeListId: manuscript, id: p, userId: u, name: "Serial" });
      await insertWorks(db, [
        { id: noWork, projectId: p, createdByUserId: u, name: "No Work", isNoWork: true },
        {
          id: a,
          projectId: p,
          createdByUserId: u,
          name: "Arc A",
          handle: "w1",
          draftId: "filefactsa01",
        },
      ]);
      const rootDraft = newDraftId();
      await db.insert(drafts).values({ id: rootDraft, projectId: p, createdBy: u });
      await db.insert(threads).values({
        draftId: rootDraft,
        id: rootThread,
        projectId: p,
        rootThreadId: rootThread,
        createdByUserId: u,
      });
      await db.insert(treeLists).values([
        { id: scratch, workId: a },
        { id: lineageScratch, rootThreadId: rootThread },
      ]);
      const seed = treeSeeder(db);
      chapters = await seed.folder(manuscript, "chapters");
      arc = await seed.folder(manuscript, "chapters/arc-1");
      chapter = await seed.document(manuscript, "chapters/arc-1/ch1");
      note = await seed.document(scratch, "notes");
      lineageNote = await seed.document(lineageScratch, "notes");
    });

    it("isolates private transcripts, scratch and uploads even from other Space editors", async () => {
      const db = database.current;
      const other = crypto.randomUUID();
      const upload = crypto.randomUUID();
      await db.insert(users).values(conformanceUserValues(other, "file-facts-editor"));
      await db.insert(spaceMembers).values({ spaceId: p, userId: other, role: "edit" });
      await db.insert(documents).values({
        id: upload,
        projectId: p,
        storageUrl: "memory://attachment",
        mimeType: "image/png",
      });
      await db.insert(uploadIntakes).values({
        projectId: p,
        intakeId: upload,
        documentId: upload,
        actorUserId: u,
        ownerThreadId: rootThread,
        filename: "notes.png",
        mimeType: "image/png",
        finalPath: "notes.png",
        fileType: "image",
        sizeBytes: 768,
        objectKey: "attachment",
        state: "finalized",
      });
      const access = drizzleFileAccess(db);
      const repos = {
        threads: createDrizzleThreadRepository(db, {
          lineageScratch: { reconcile: async () => {} },
        }),
      };
      const document = (documentId: string) => ({ kind: "document" as const, documentId });
      const canRead = (documentIds: string[]) =>
        access.listAccess({ accountId: other }, documentIds);
      expect([...(await canRead([chapter, lineageNote, upload])).keys()]).toEqual([chapter]);
      await expect(
        requireThreadOwner(repos, rootThread, other, { read: true }),
      ).rejects.toMatchObject({ statusCode: 404 });
      expect(await repos.threads.listByProject(p, other)).toEqual([]);

      await db.update(threads).set({ visibility: "space" }).where(eq(threads.id, rootThread));
      await expect(
        requireThreadOwner(repos, rootThread, other, { read: true }),
      ).resolves.toMatchObject({ visibility: "space" });
      await expect(
        requireThreadOwner(repos, rootThread, other, { send: true }),
      ).rejects.toMatchObject({ statusCode: 403, message: "Fork this chat to continue it." });
      expect(await repos.threads.listByProject(p, other)).toMatchObject([
        { id: rootThread, visibility: "space" },
      ]);
      for (const id of [lineageNote, upload]) {
        await expect(
          access.authorize({ accountId: other }, document(id), "edit"),
        ).resolves.toMatchObject({ denied: true, level: "read" });
      }
      expect([...(await canRead([lineageNote, upload])).keys()].sort()).toEqual(
        [lineageNote, upload].sort(),
      );
    });

    it("requires both Space memberships through a mount and keeps a read mount read-only", async () => {
      const db = database.current;
      const other = crypto.randomUUID();
      const target = crypto.randomUUID();
      await db.insert(users).values(conformanceUserValues(other, "mount-editor"));
      const { id: oursId } = await ensurePersonalSpace(db, u);
      const { id: theirsId } = await ensurePersonalSpace(db, other);
      const [space] = await db
        .insert(projects)
        .values({ id: target, userId: u, name: "Me" })
        .returning();
      const source = await treeSeeder(db).document(space.treeListId, "notes");
      await db.insert(spaceMembers).values({ spaceId: p, userId: other, role: "edit" });
      const tree = createDrizzleTreeListStore({
        db,
        arrivals: { settleArrivals: async () => 0, settleDraftChanges: async () => {} },
      });
      const mounts = createSpaceMounts(db, tree);
      const scope = { spaceId: p, userId: u };
      const attached = await mounts.attach(scope, {
        targetSpaceId: target,
        alias: "ME",
        mode: "read",
      });
      if (!attached) throw new Error("Attachment missing");
      expect(await mounts.list(scope)).toMatchObject([{ alias: "me-space" }]);
      await mounts.update(scope, attached.nodeId, { alias: "other" });
      await expect(mounts.update(scope, attached.nodeId, { alias: "Me" })).resolves.toBe(true);

      const ours = await mounts.listForViewer(scope);
      const theirs = await mounts.listForViewer({ spaceId: p, userId: other });
      expect(ours.mounts).toMatchObject([{ alias: "me-space" }]);
      expect(theirs.mounts).toEqual([]);
      expect(ours.personalMount).toMatchObject({ targetSpaceId: oursId, writable: true });
      expect(theirs.personalMount).toMatchObject({ targetSpaceId: theirsId, writable: true });
      await expect(mounts.listForViewer({ spaceId: oursId, userId: u })).resolves.toEqual({
        mounts: [],
        personalMount: null,
      });
      const [personal] = await db
        .select({ listId: projects.treeListId })
        .from(projects)
        .where(eq(projects.id, oursId));
      const privateNote = await treeSeeder(db).document(personal.listId, "notes");
      const access = drizzleFileAccess(db);
      const personalEntry = {
        kind: "document" as const,
        documentId: privateNote,
        through: { spaceId: p, alias: "me", path: "notes" },
      };
      await expect(
        access.authorize({ accountId: u }, personalEntry, "edit"),
      ).resolves.toMatchObject({
        need: "edit",
        facts: { owner: { projectId: oursId } },
      });
      await expect(
        access.authorize({ accountId: other }, personalEntry, "read"),
      ).resolves.toMatchObject({
        denied: true,
      });
      const through = { spaceId: p, alias: "me-space", path: "notes" };
      const entry = { kind: "document" as const, documentId: source, through };
      expect(await mounts.list({ spaceId: p, userId: other })).toEqual([]);
      await expect(access.authorize({ accountId: other }, entry, "read")).resolves.toMatchObject({
        denied: true,
        level: "none",
      });
      await db.insert(spaceMembers).values({ spaceId: target, userId: other, role: "edit" });
      expect(await mounts.list({ spaceId: p, userId: other })).toMatchObject([
        { targetSpaceId: target },
      ]);
      await expect(access.authorize({ accountId: other }, entry, "edit")).resolves.toMatchObject({
        denied: true,
        level: "read",
        reason: "mount_read_only",
      });
      await expect(
        access.authorize({ accountId: other }, { kind: "document", documentId: source }, "edit"),
      ).resolves.toMatchObject({ need: "edit" });
      await db
        .delete(spaceMembers)
        .where(and(eq(spaceMembers.spaceId, p), eq(spaceMembers.userId, other)));
      expect(await mounts.list({ spaceId: p, userId: other })).toEqual([]);
      await expect(access.authorize({ accountId: other }, entry, "read")).resolves.toMatchObject({
        denied: true,
        level: "none",
      });
    });

    it("keeps a No Work draft named only by a live fork editable", async () => {
      const db = database.current;
      const draftId = "forkonly0001";
      await db.insert(drafts).values({ id: draftId, projectId: p, createdBy: u });
      const originTurnId = crypto.randomUUID();
      await db.insert(turns).values({
        id: originTurnId,
        threadId: rootThread,
        position: 1,
        role: "user",
        origin: "writer",
        status: "complete",
      });
      await db.insert(threads).values({
        id: crypto.randomUUID(),
        rootThreadId: rootThread,
        parentThreadId: rootThread,
        originType: "fork",
        originTurnId,
        projectId: p,
        createdByUserId: u,
        draftId,
      });
      await db.update(threads).set({ deletedAt: new Date() }).where(eq(threads.id, rootThread));
      const target = { kind: "draft" as const, documentId: chapter, draftId };
      const facts = await createDrizzleFileFacts(db).load({ target, draftOwner: draftId });
      expect(facts?.draftOwner?.frozen).toBe(false);
      await expect(
        drizzleFileAccess(db).authorizeAt(
          { accountId: u },
          target,
          { kind: "draft", draftId, ownerHandle: null },
          "edit",
        ),
      ).resolves.toMatchObject({ need: "edit" });
    });

    it("loads documents, drafts and containers with their ancestors", async () => {
      const facts = createDrizzleFileFacts(database.current);
      const ch1 = await facts.load({ target: { kind: "document", documentId: chapter } });
      expect(ch1).toMatchObject({
        owner: { kind: "project", projectId: p },
        projectDeleted: false,
        ownerWork: null,
        deleted: false,
        mount: { kind: "space", mode: "draftable" },
        self: { kind: "document", id: chapter },
        ancestors: [
          { kind: "folder", id: arc },
          { kind: "folder", id: chapters },
          { kind: "source", id: manuscript },
          { kind: "project", id: p },
        ],
      });

      const scratchNote = await facts.load({ target: { kind: "document", documentId: note } });
      expect(scratchNote?.ownerWork).toEqual({
        id: a,
        handle: "w1",
        isNoWork: false,
        archived: false,
        deleted: false,
      });
      expect(scratchNote?.ancestors).toEqual([
        { kind: "source", id: scratch },
        { kind: "work", id: a },
        { kind: "project", id: p },
      ]);

      const lineageScratchNote = await facts.load({
        target: { kind: "document", documentId: lineageNote },
      });
      expect(lineageScratchNote).toMatchObject({
        ownerWork: null,
        ownerRootThreadId: rootThread,
        ancestors: [
          { kind: "source", id: lineageScratch },
          { kind: "project", id: p },
        ],
      });

      const drafted = await facts.load({
        target: { kind: "document", documentId: chapter },
        draftOwner: "filefactsa01",
      });
      expect(drafted?.draftOwner?.workId).toEqual(a);

      const container = await facts.load({
        target: {
          kind: "container",
          mount: { kind: "scratch", mode: "edit" },
          owner: { scope: "work", workId: a },
        },
      });
      expect(container).toMatchObject({ self: null, ownerWork: { id: a } });
      expect(container?.ancestors).toEqual(scratchNote?.ancestors);

      expect(
        await facts.load({ target: { kind: "document", documentId: crypto.randomUUID() } }),
      ).toBeNull();
    });

    it("reads lifecycle through Trash and Works", async () => {
      const db = database.current;
      await treeSeeder(db).store.submit({
        lists: [await requireTreeList(db, manuscript)],
        make: ([{ writer }]) => {
          writer.delete(LIVE, "system", chapters);
        },
      });
      await db.update(works).set({ archivedAt: new Date() }).where(eq(works.id, a));
      const facts = createDrizzleFileFacts(db);
      const ch1 = await facts.load({ target: { kind: "document", documentId: chapter } });
      const scratchNote = await facts.load({ target: { kind: "document", documentId: note } });
      expect(ch1?.deleted).toBe(true);
      expect(scratchNote?.ownerWork?.archived).toBe(true);
    });
  });
}
