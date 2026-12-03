import type { DraftId } from "@meridian/contracts";
import type { Filetype } from "@meridian/contracts/protocol";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import {
  documents,
  linkAheadRefs,
  projects,
  threads,
  threadWorks,
  treeLists,
  uploadIntakes,
  users,
  works,
} from "@meridian/database/schema";
import { LIVE, type TreeWriter } from "@meridian/project-tree";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  type DocumentLinkRouteDeps,
  handleDocumentLinkResolveRequest,
} from "../../lib/document-link-route.js";
import { accountUserSource } from "../../test-support/draft-tree-seeds.js";
import { deleteDrizzleRows, useRollbackTestDatabase } from "../../test-support/drizzle-reset.js";
import { requireTreeList, treeSeeder } from "../../test-support/tree-seed.js";
import { defaultDraftOf } from "../../test-support/work-rows.js";
import { createLinkScopeObserver } from "../collab/index.js";
import { createNoopEventSink } from "../observability/index.js";
import {
  createDrizzleProjectWorkAuthorityResolver,
  resolvePersonalSpace,
} from "../projects/index.js";
import { loadChatUploadRows } from "../tree/index.js";
import { createTreeReader } from "../tree/tree-view.js";
import { createDrizzleChatUploadsOwners } from "./adapters/chat-uploads-owners.js";
import { createDrizzleDocumentLinkHistory } from "./adapters/document-link-history.js";
import { createDrizzleDocumentLinkScopes } from "./adapters/document-link-scope.js";
import { createDrizzleScratchLineages } from "./adapters/scratch-lineages.js";
import { createDocumentLinkResolver } from "./document-link-resolution.js";

const RUN_DB_TESTS = process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true";
const DATABASE_URL = process.env.DATABASE_URL;
if (!RUN_DB_TESTS || !DATABASE_URL) {
  describe.skip("source-backed document links (postgres)", () => {});
} else {
  describe("source-backed document links (postgres)", () => {
    const u = "00000000-0000-4000-8000-000000000900";
    const p = "00000000-0000-4000-8000-000000000901";
    const a = "00000000-0000-4000-8000-000000000903";
    const b = "00000000-0000-4000-8000-000000000904";
    const source = crypto.randomUUID();
    const noWork = "00000000-0000-4000-8000-000000000905";
    const database = useRollbackTestDatabase(DATABASE_URL, {
      prepareSuite: (db) => deleteDrizzleRows(db, [users]),
    });
    const sourceOf = new Map<string, string>();
    async function seedDocument(
      sourceId: string,
      name: string,
      options: { id?: string; filetype?: Filetype } = {},
    ) {
      const id = options.id ?? crypto.randomUUID();
      await treeSeeder(database.current).document(sourceId, name, { ...options, id });
      sourceOf.set(id, sourceId);
      return id;
    }
    async function change(sourceId: string, edit: (writer: TreeWriter) => void) {
      await treeSeeder(database.current).store.submit({
        lists: [await requireTreeList(database.current, sourceId)],
        make: ([{ writer }]) => {
          edit(writer);
        },
      });
    }
    beforeEach(async () => {
      sourceOf.clear();
      const db = database.current;
      await db.insert(users).values(conformanceUserValues(u, "canonical-links"));
      await db.insert(projects).values([{ treeListId: source, id: p, userId: u, name: "Project" }]);
      await db.insert(works).values([
        {
          id: noWork,
          projectId: p,
          createdByUserId: u,
          name: "No Work",
          handle: null,
          isNoWork: true,
        },
        { id: a, projectId: p, createdByUserId: u, name: "A", handle: "w2" },
        { id: b, projectId: p, createdByUserId: u, name: "B", handle: "w3" },
      ]);
    });
    it("views No Work's draft when its lineage root has rebound to another Work", async () => {
      const db = database.current;
      const root = crypto.randomUUID();
      const fork = crypto.randomUUID();
      await db.insert(threads).values([
        { id: root, projectId: p, rootThreadId: root, createdByUserId: u, ref: "c1" },
        { id: fork, projectId: p, rootThreadId: root, createdByUserId: u, ref: "c2" },
      ]);
      await db.insert(threadWorks).values([
        { threadId: root, projectId: p, workId: a, isPrimary: true },
        { threadId: fork, projectId: p, workId: noWork, isPrimary: true },
      ]);
      const chapter = crypto.randomUUID();
      await seedDocument(source, "manuscript/chapter", { id: chapter });
      const act = await treeSeeder(db).folder(source, "manuscript/Act 1");
      const fileAccess: DocumentLinkRouteDeps["fileAccess"] = {
        listAccess: async (_principal, ids) => new Map(ids.map((id) => [id, {} as never])),
      };
      const deps: DocumentLinkRouteDeps = {
        projectRepo: {
          findForMember: async () => ({ role: "owner", userId: u, deletedAt: null }),
        } as never,
        documentLinks: resolver(),
        fileAccess,
        workAuthorityResolver: createDrizzleProjectWorkAuthorityResolver(db),
        linkScopes: createDrizzleDocumentLinkScopes({
          db,
          fileAccess,
          observer: createLinkScopeObserver(createNoopEventSink()),
        }),
        drafts: {
          viewForDraft: async () => ({ kind: "live" }),
        },
        files: { lookupDocuments: async () => [] },
        documentTrash: {
          retained: async () => new Set(),
        },
      };
      for (const baseUri of [null, ".meridian/chats/c1/scratch/holder"]) {
        const response = await handleDocumentLinkResolveRequest(deps, {
          projectId: p,
          userId: u as never,
          request: {
            rootThreadId: root,
            baseUri,
            links: [
              { ref: `doc:${chapter}`, href: "/manuscript/chapter" },
              { ref: `folder:${act}`, href: "/manuscript/Act%201/" },
              { ref: null, href: "/manuscript/Act%201/" },
            ],
          },
        });
        expect(response.answers).toMatchObject([
          { state: "document", document: { id: chapter } },
          { state: "folder", folder: { id: act, name: "Act 1", uri: "manuscript/Act 1" } },
          { state: "folder", folder: { id: act, name: "Act 1", uri: "manuscript/Act 1" } },
        ]);
      }
      await change(source, (writer) => writer.delete(LIVE, "system", act));
      const gone = await handleDocumentLinkResolveRequest(deps, {
        projectId: p,
        userId: u as never,
        request: {
          rootThreadId: root,
          baseUri: null,
          links: [{ ref: `folder:${act}`, href: "/manuscript/Act%201/" }],
        },
      });
      expect(gone.answers).toEqual([{ state: "gone" }]);
    });
    function resolver() {
      const db = database.current;
      return createDocumentLinkResolver({
        db,
        lineages: createDrizzleScratchLineages(db),
        tree: createTreeReader(db),
        history: createDrizzleDocumentLinkHistory(db),
        workAuthorityResolver: createDrizzleProjectWorkAuthorityResolver(db),
        chats: createDrizzleChatUploadsOwners(db),
        uploadAt: async (at) => (await loadChatUploadRows(db, at))[0],
      });
    }
    async function add(
      scheme: string,
      name: string,
      workId: string | null = null,
      filetype?: Filetype,
    ) {
      const db = database.current;
      const documentId = crypto.randomUUID();
      const sourceId =
        scheme === "user"
          ? await accountUserSource(db, u)
          : workId
            ? (await db.insert(treeLists).values({ workId }).returning())[0].id
            : scheme === "personal"
              ? (
                  await db
                    .select({ id: projects.treeListId })
                    .from(projects)
                    .where(eq(projects.id, (await resolvePersonalSpace(db, u)).id))
                )[0].id
              : source;
      const path =
        scheme === "unfiled"
          ? `.meridian/unfiled/${name}`
          : scheme === "user"
            ? `.meridian/${name}`
            : scheme === "scratch" || scheme === "personal"
              ? name
              : `${scheme}/${name}`;
      return seedDocument(sourceId, path, { id: documentId, ...(filetype ? { filetype } : {}) });
    }
    it("opens all canonical mounts, explicit other Work and no-Work targets", async () => {
      const r = resolver();
      for (const [scheme, workId, uri] of [
        ["manuscript", null, "manuscript/Gate"],
        ["kb", null, "kb/Gate"],
        ["unfiled", null, ".meridian/unfiled/Gate"],
        ["user", null, "~/.meridian/Gate"],
        ["personal", null, "~/spaces/me/Gate"],
        ["scratch", b, ".meridian/works/w3/scratch/Gate"],
      ] as const) {
        const id = await add(scheme, "Gate", workId);
        expect(await r.resolve({ projectId: p, userId: u, workId: a, uri })).toMatchObject({
          documentId: id,
          uri,
          workId,
        });
      }
      const chatId = crypto.randomUUID();
      await database.current.insert(threads).values({
        id: chatId,
        projectId: p,
        rootThreadId: chatId,
        createdByUserId: u,
        ref: "c9",
      });
      const upload = crypto.randomUUID();
      await database.current.insert(documents).values({ id: upload, projectId: p });
      await database.current.insert(uploadIntakes).values({
        documentId: upload,
        projectId: p,
        ownerThreadId: chatId,
        actorUserId: u,
        intakeId: upload,
        filename: "Gate.md",
        mimeType: "text/markdown",
        sizeBytes: 0,
        finalPath: "Gate",
        objectKey: "unused",
        fileType: "markdown",
        state: "finalized",
      });
      const resolveUpload = (uri: string, chat?: string) =>
        r.resolve({
          projectId: p,
          userId: u,
          workId: a,
          ...(chat ? { chatId: chat } : {}),
          uri,
        });
      expect(await resolveUpload(".meridian/chats/c9/uploads/Gate")).toMatchObject({
        documentId: upload,
        uri: ".meridian/chats/c9/uploads/Gate",
        chatThreadId: chatId,
      });
      expect(await resolveUpload(".meridian/uploads/Gate", chatId)).toMatchObject({
        documentId: upload,
      });
      expect(await resolveUpload(".meridian/uploads/Gate")).toBeNull();
      expect(await resolveUpload(".meridian/works/w3/uploads/Gate")).toBeNull();
    });
    it("canonicalizes prose aliases before exact-first non-prose omission", async () => {
      const r = resolver();
      const data = await add("manuscript", "outline.json", null, "json");
      const resolve = (path: string) =>
        r.resolve({
          projectId: p,
          userId: u,
          uri: `manuscript/${path}`,
        });
      expect(await resolve("outline")).toMatchObject({
        documentId: data,
        uri: "manuscript/outline.json",
      });
      const prose = crypto.randomUUID();
      const dataSource = sourceOf.get(data);
      if (!dataSource) throw new Error("Missing data fixture");
      await seedDocument(dataSource, "manuscript/outline", { id: prose });
      for (const path of ["outline", "outline.md", "outline.txt"])
        expect(await resolve(path)).toMatchObject({
          documentId: prose,
          uri: "manuscript/outline",
        });
      expect(await resolve("outline.json")).toMatchObject({ documentId: data });
    });
    it("resolves a contextual address in the current Work only, and an archived or deleted Work's until its purge", async () => {
      const r = resolver();
      const local = await add("scratch", "Gate", a);
      await add("scratch", "Gate", b);
      expect(
        await r.resolve({
          projectId: p,
          userId: u,
          workId: a,
          uri: ".meridian/scratch/Gate",
        }),
      ).toMatchObject({ documentId: local });
      expect(
        await r.resolve({
          projectId: p,
          userId: u,
          workId: null,
          uri: ".meridian/scratch/Gate",
        }),
      ).toBeNull();
      await database.current.update(works).set({ archivedAt: new Date() }).where(eq(works.id, b));
      expect(
        await r.resolve({
          projectId: p,
          userId: u,
          workId: a,
          uri: ".meridian/works/w3/scratch/Gate",
        }),
      ).toMatchObject({ scheme: "scratch", path: "Gate" });
      await database.current.update(works).set({ deletedAt: new Date() }).where(eq(works.id, b));
      expect(
        await r.resolve({
          projectId: p,
          userId: u,
          workId: a,
          uri: ".meridian/works/w3/scratch/Gate",
        }),
      ).toMatchObject({ scheme: "scratch", path: "Gate" });
      await change(sourceOf.get(local) as string, (writer) => writer.delete(LIVE, "system", local));
      expect(
        await r.resolve({
          projectId: p,
          userId: u,
          workId: a,
          uri: ".meridian/scratch/Gate",
        }),
      ).toBeNull();
    });
    it("chat history follows a rename, a document link never does, and a new occupant wins", async () => {
      const db = database.current;
      const targetId = await add("manuscript", "old");
      const targetSource = sourceOf.get(targetId) as string;
      await change(targetSource, (writer) => writer.rename(LIVE, "system", targetId, "new"));
      const r = resolver();
      const input = {
        projectId: p,
        userId: u,
        uri: "manuscript/old",
      };
      const chat = { ...input, previousLocations: true };
      expect(await r.resolve(chat)).toMatchObject({
        documentId: targetId,
        uri: "manuscript/new",
      });
      expect(await r.resolve(input)).toBeNull();
      const fileAccess: DocumentLinkRouteDeps["fileAccess"] = {
        listAccess: async (_principal, ids) => new Map(ids.map((id) => [id, {} as never])),
      };
      const deps: DocumentLinkRouteDeps = {
        projectRepo: {
          findForMember: async () => ({ role: "owner", userId: u, deletedAt: null }),
        } as never,
        documentLinks: r,
        fileAccess,
        workAuthorityResolver: createDrizzleProjectWorkAuthorityResolver(db),
        linkScopes: createDrizzleDocumentLinkScopes({
          db,
          fileAccess,
          observer: createLinkScopeObserver(createNoopEventSink()),
        }),
        drafts: { viewForDraft: async () => ({ kind: "live" }) },
        documentTrash: { retained: async () => new Set() },
        files: { lookupDocuments: async () => [] },
      };
      const routeResolve = (holderDocumentId?: string) =>
        handleDocumentLinkResolveRequest(deps, {
          projectId: p,
          userId: u as never,
          request: {
            baseUri: null,
            ...(holderDocumentId ? { holderDocumentId } : {}),
            links: [{ ref: null, href: "/manuscript/old" }],
          },
        });
      expect((await routeResolve()).answers).toMatchObject([
        { state: "document", document: { id: targetId } },
      ]);
      expect((await routeResolve(crypto.randomUUID())).answers).toEqual([
        { state: "missing", uri: "manuscript/old" },
      ]);

      const occupant = crypto.randomUUID();
      await seedDocument(targetSource, "manuscript/old", { id: occupant });
      expect(await r.resolve(chat)).toMatchObject({ documentId: occupant });
      expect(await r.resolve(input)).toMatchObject({ documentId: occupant });
    });

    it("transports the prepared owners of a mixed catalog without resolving Work handles again", async () => {
      const db = database.current;
      const root = crypto.randomUUID();
      await db.insert(threads).values({
        id: root,
        projectId: p,
        rootThreadId: root,
        createdByUserId: u,
        ref: "c1",
      });
      const lineageSource = crypto.randomUUID();
      const note = crypto.randomUUID();
      await db.insert(treeLists).values({
        id: lineageSource,
        rootThreadId: root,
      });
      await seedDocument(lineageSource, "note", { id: note });
      const rows = [
        { id: note, uri: ".meridian/chats/c1/scratch/note", workId: null, rootThreadId: root },
        {
          id: await add("scratch", "named", b),
          uri: ".meridian/works/w3/scratch/named",
          workId: b,
        },
        { id: await add("manuscript", "chapter"), uri: "manuscript/chapter", workId: null },
        { id: await add("user", "personal"), uri: "~/.meridian/personal", workId: null },
      ];
      const fileAccess: DocumentLinkRouteDeps["fileAccess"] = {
        listAccess: async (_principal, ids) => new Map(ids.map((id) => [id, {} as never])),
      };
      const works = createDrizzleProjectWorkAuthorityResolver(db);
      const unexpectedLookup = async () => {
        throw new Error("Prepared document ownership was discarded");
      };
      const deps: DocumentLinkRouteDeps = {
        projectRepo: {
          findForMember: async () => ({ role: "owner", userId: u, deletedAt: null }),
        } as never,
        documentLinks: resolver(),
        fileAccess,
        workAuthorityResolver: { ...works, byHandle: unexpectedLookup, noWork: unexpectedLookup },
        linkScopes: createDrizzleDocumentLinkScopes({
          db,
          fileAccess,
          observer: createLinkScopeObserver(createNoopEventSink()),
        }),
        drafts: { viewForDraft: async () => ({ kind: "live" }) },
        documentTrash: { retained: async () => new Set() },
        files: { lookupDocuments: async () => [] },
      };
      const result = await handleDocumentLinkResolveRequest(deps, {
        projectId: p,
        userId: u,
        request: {
          baseUri: null,
          links: rows.map(({ id, uri }) => ({ ref: `doc:${id}`, href: uri })),
        },
      });
      expect(result.answers).toHaveLength(rows.length);
      for (const [index, row] of rows.entries()) {
        expect(result.answers[index]).toMatchObject({ state: "document", document: row });
        if (!("rootThreadId" in row))
          expect(result.answers[index]).not.toHaveProperty("document.rootThreadId");
      }
    });

    it("answers an address-only link from the request's own Work draft, live first", async () => {
      const db = database.current;
      const live = await add("manuscript", "live");
      const listId = sourceOf.get(live) as string;
      const hidden = async (name: string, draftId: string) => {
        const id = crypto.randomUUID();
        await treeSeeder(db).document(listId, `manuscript/${name}`, {
          id,
          view: { draft: draftId },
        });
        return id;
      };
      const draftOf = (workId: string) => defaultDraftOf(db, workId);
      const draftA = await draftOf(a);
      const draftB = await draftOf(b);
      const created = await hidden("created", draftA);
      await hidden("live", draftA);
      await hidden("elsewhere", draftB);
      const fileAccess: DocumentLinkRouteDeps["fileAccess"] = {
        listAccess: async (_principal, ids) => new Map(ids.map((id) => [id, {} as never])),
      };
      const deps: DocumentLinkRouteDeps = {
        projectRepo: {
          findForMember: async () => ({ role: "owner", userId: u, deletedAt: null }),
        } as never,
        documentLinks: resolver(),
        fileAccess,
        workAuthorityResolver: createDrizzleProjectWorkAuthorityResolver(db),
        linkScopes: createDrizzleDocumentLinkScopes({
          db,
          fileAccess,
          observer: createLinkScopeObserver(createNoopEventSink()),
        }),
        drafts: {
          viewForDraft: async (_projectId, draftId) => ({ kind: "draft", draftId }),
        },
        documentTrash: { retained: async () => new Set() },
        files: { lookupDocuments: async () => [] },
      };
      const resolveIn = (workId: string, draftId: DraftId) =>
        handleDocumentLinkResolveRequest(deps, {
          projectId: p,
          userId: u as never,
          request: {
            workId,
            draftId,
            baseUri: null,
            links: ["created", "live", "elsewhere"].map((name) => ({
              ref: null,
              href: `/manuscript/${name}`,
            })),
          },
        });
      expect((await resolveIn(a, draftA)).answers).toMatchObject([
        {
          state: "document",
          inDraft: true,
          draft: { draftId: draftA },
          document: { id: created },
        },
        { state: "document", inDraft: false, document: { id: live } },
        { state: "missing" },
      ]);
      expect((await resolveIn(b, draftB)).answers).toMatchObject([
        { state: "missing" },
        { state: "document", inDraft: false, document: { id: live } },
        { state: "document", inDraft: true, draft: { draftId: draftB } },
      ]);
    });
    it("answers ref links through the route core: gone never carries a location", async () => {
      const db = database.current;
      const live = await add("manuscript", "live");
      const listId = sourceOf.get(live) as string;
      const sibling = (name: string) => seedDocument(listId, `manuscript/${name}`);
      await sibling("holder");
      const deleted = await sibling("deleted");
      const discarded = crypto.randomUUID();
      await db.insert(documents).values({ id: discarded, projectId: p });
      const secret = await sibling("secret");
      await change(listId, (writer) => writer.delete(LIVE, "system", deleted));
      const otherProject = crypto.randomUUID();
      const otherSource = crypto.randomUUID();
      const foreign = crypto.randomUUID();
      await db
        .insert(projects)
        .values({ treeListId: otherSource, id: otherProject, userId: u, name: "Other" });
      await seedDocument(otherSource, "manuscript/foreign", { id: foreign });
      const settled = crypto.randomUUID();
      const unsettled = crypto.randomUUID();
      const settledGone = crypto.randomUUID();
      const occupied = crypto.randomUUID();
      await db.insert(linkAheadRefs).values([
        {
          aheadId: settledGone,
          projectId: p,
          mount: "space",
          path: "manuscript/deleted",
          settledDocumentId: deleted,
        },
        { aheadId: occupied, projectId: p, mount: "space", path: "manuscript/live" },
        {
          aheadId: settled,
          projectId: p,
          mount: "space",
          path: "manuscript/live",
          settledDocumentId: live,
        },
        { aheadId: unsettled, projectId: p, mount: "space", path: "manuscript/later" },
      ]);
      const deps: DocumentLinkRouteDeps = {
        projectRepo: {
          findForMember: async () => ({ role: "owner", userId: u, deletedAt: null }),
        } as never,
        documentLinks: resolver(),
        linkScopes: createDrizzleDocumentLinkScopes({
          db,
          fileAccess: {
            async listAccess(_principal, ids) {
              return new Map(ids.filter((id) => id !== secret).map((id) => [id, {} as never]));
            },
          },
          observer: createLinkScopeObserver(createNoopEventSink()),
        }),
        drafts: {
          viewForDraft: async () => ({ kind: "live" }),
        },
        workAuthorityResolver: createDrizzleProjectWorkAuthorityResolver(db),
        fileAccess: {
          async listAccess(_principal, ids) {
            return new Map(ids.map((id) => [id, {} as never]));
          },
        },
        documentTrash: { retained: async () => new Set() },
        files: { lookupDocuments: async () => [] },
      };
      const response = await handleDocumentLinkResolveRequest(deps, {
        projectId: p,
        userId: u as never,
        request: {
          baseUri: "manuscript/holder",
          links: [
            { ref: `doc:${live}`, href: "/manuscript/old-live" },
            { ref: `doc:${deleted}`, href: "/manuscript/deleted" },
            { ref: `doc:${discarded}`, href: "/manuscript/discarded" },
            { ref: `doc:${secret}`, href: "/manuscript/secret" },
            { ref: `doc:${foreign}`, href: "/manuscript/foreign" },
            { ref: `ahead:${settled}`, href: "/manuscript/elsewhere" },
            { ref: `ahead:${unsettled}`, href: "/manuscript/later#scene" },
            { ref: `ahead:${settledGone}`, href: "/manuscript/deleted" },
            { ref: `ahead:${occupied}`, href: "/manuscript/live" },
            { ref: "doc:not-a-uuid", href: "/manuscript/live" },
            { ref: null, href: "live" },
            { ref: null, href: "https://example.com" },
          ],
        },
      });
      const liveDocument = {
        state: "document",
        document: { id: live, title: "live", scheme: "space", path: "manuscript/live" },
        inDraft: false,
      };
      expect(response.answers).toMatchObject([
        liveDocument,
        { state: "gone" },
        { state: "gone" },
        { state: "gone" },
        {
          state: "document",
          document: {
            id: foreign,
            uri: "unmounted:Other/manuscript/foreign",
            unmounted: { id: otherProject, title: "Other" },
          },
          inDraft: false,
        },
        liveDocument,
        { state: "missing", uri: "manuscript/later" },
        { state: "gone" },
        liveDocument,
        { state: "gone" },
        liveDocument,
        { state: "unresolvable" },
      ]);
      expect(response.answers.map((answer) => "settled" in answer)).toEqual([
        false,
        false,
        false,
        false,
        false,
        true,
        false,
        true,
        false,
        false,
        false,
        false,
      ]);
      for (const answer of response.answers)
        if (answer.state === "gone")
          expect(Object.keys(answer).filter((key) => key !== "settled")).toEqual(["state"]);
      const root = crypto.randomUUID();
      await db
        .insert(threads)
        .values({ id: root, projectId: p, rootThreadId: root, createdByUserId: u, ref: "c1" });
      const noWorkDraft = await handleDocumentLinkResolveRequest(deps, {
        projectId: p,
        userId: u as never,
        request: {
          rootThreadId: root,
          baseUri: null,
          links: [{ ref: `doc:${discarded}`, href: "/manuscript/discarded" }],
        },
      });
      expect(noWorkDraft.answers).toMatchObject([{ state: "gone" }]);
      const foreignWork = crypto.randomUUID();
      await db.insert(works).values({
        id: foreignWork,
        projectId: otherProject,
        createdByUserId: u,
        name: "Foreign",
        handle: "w4",
      });
      await expect
        .soft(
          handleDocumentLinkResolveRequest(deps, {
            projectId: p,
            userId: u as never,
            request: {
              baseUri: null,
              workId: foreignWork,
              links: [{ ref: `doc:${live}`, href: "/manuscript/live" }],
            },
          }),
        )
        .rejects.toMatchObject({ statusCode: 404 });
    });
  });
}
