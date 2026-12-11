import { numberedView } from "@meridian/agent-edit";
import type { ProjectId, UserId } from "@meridian/contracts";
import { createDb, type Database } from "@meridian/database";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import {
  documents,
  projects,
  spaceMembers,
  threads,
  treeNodes,
  uploadIntakes,
  users,
} from "@meridian/database/schema";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createTestRemovalDeps } from "../../../test-support/document-removal.js";
import { deleteDrizzleRows, useRollbackTestDatabase } from "../../../test-support/drizzle-reset.js";
import { NO_PROJECT_HINTS } from "../../../test-support/project-hints.js";
import { createTestWorkProjectionMutation } from "../../../test-support/work-projection.js";
import { createCollabDomain } from "../../collab/composition.js";
import { createInMemoryCollabDomain } from "../../collab/index.js";
import { NO_AGENT_CARETS } from "../../collab/test-support/agent-carets.js";
import { testCollabDeps } from "../../collab/test-support/document-link-scopes.js";
import { createAllowAllFileAccess } from "../../file-policy/index.js";
import { createNoopEventSink } from "../../observability/index.js";
import { createDrizzleWorkContextRefreshPublisher } from "../../runtime/adapters/drizzle-inbox.js";
import {
  createInMemoryObjectStore,
  createObjectRelease,
  incomingObjectKey,
  type ObjectStorePort,
} from "../../storage/index.js";
import { createDrizzleProjectContextAvailability } from "../adapters/project-context-availability.js";
import { createContextUploadContentPort } from "./context-upload-content.js";
import { createDrizzleChatUploads } from "./drizzle-chat-uploads.js";
import { createDrizzleUploadIntakeRepository } from "./drizzle-upload-intake.js";
import { createUploadIntake, type UploadContentPort, type UploadIntake } from "./upload-intake.js";
import { uploadBytes } from "./upload-test-support.js";

const DATABASE_URL = process.env.DATABASE_URL;
const RUN =
  (process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true") && DATABASE_URL;

if (!RUN) {
  describe.skip("upload intake (postgres)", () => {});
} else {
  describe("upload intake (postgres)", () => {
    const USER = "00000000-0000-4000-8000-000000000a01";
    const PROJECT = "00000000-0000-4000-8000-000000000a02";
    const NEW_CHAT = "00000000-0000-4000-8000-000000000a03";
    const CHAT = "00000000-0000-4000-8000-000000000a04";
    const intakeUuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
    const database = useRollbackTestDatabase(DATABASE_URL, {
      prepareSuite: (db) => deleteDrizzleRows(db, [users]),
    });

    async function seed(db: Database = database.current) {
      await db.insert(users).values(conformanceUserValues(USER, "upload-intake"));
      await db.insert(projects).values({ id: PROJECT, userId: USER, name: "Project" });
      await db.insert(threads).values({
        id: CHAT,
        projectId: PROJECT,
        rootThreadId: CHAT,
        createdByUserId: USER,
        ref: "c1",
      });
      return createDrizzleUploadIntakeRepository(db, NO_PROJECT_HINTS);
    }

    const reservation = (intakeId: string, chatId: string, filename = "chapter.md") => ({
      intakeId,
      actorUserId: USER,
      owner: { kind: "chat" as const, projectId: PROJECT, chatId },
      filename,
      mimeType: "text/markdown",
      sizeBytes: 10,
    });

    const claimInput = (intakeId: string) => ({
      projectId: PROJECT,
      intakeId,
      fileType: "markdown" as const,
    });

    function productionIntake(
      db: Database,
      objectStore: ObjectStorePort,
      collab = createInMemoryCollabDomain(),
    ) {
      return createUploadIntake({
        repository: createDrizzleUploadIntakeRepository(db, NO_PROJECT_HINTS),
        content: createContextUploadContentPort(db, collab),
        objectStore,
        release: createObjectRelease({ objectStore, onFailure() {} }),
        eventSink: createNoopEventSink(),
      });
    }

    it("converges concurrent production service calls on the authoritative trio", async () => {
      const firstDb = createDb(DATABASE_URL);
      const waiterDb = createDb(DATABASE_URL);
      try {
        await seed(firstDb);
        const collab = createInMemoryCollabDomain();
        const objectStore = createInMemoryObjectStore();
        const service = (db: Database) => productionIntake(db, objectStore, collab);
        const content = new TextEncoder().encode("# Concurrent\n");
        const request = () => ({
          intakeId: intakeUuid(1),
          actorUserId: USER,
          projectId: PROJECT,
          chatId: NEW_CHAT,
          filename: "chapter.md",
          mimeType: "text/markdown",
          bytes: content,
        });

        const settled = await Promise.allSettled([
          uploadBytes(service(firstDb), objectStore, request()),
          uploadBytes(service(waiterDb), objectStore, request()),
        ]);
        const [first, waiter] = settled.map((outcome) => {
          if (outcome.status === "rejected") throw outcome.reason;
          return outcome.value;
        });

        expect(first).toEqual(waiter);
        expect(first).toMatchObject({
          ok: true,
          value: { uri: ".meridian/uploads/chapter", fileType: "markdown" },
        });

        const zip = new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 0, 0]);
        const twin = (db: Database) =>
          uploadBytes(service(db), objectStore, {
            actorUserId: USER,
            projectId: PROJECT,
            chatId: NEW_CHAT,
            filename: "notes.zip",
            mimeType: "application/zip",
            bytes: zip,
          });
        const twins = await Promise.allSettled([twin(firstDb), twin(waiterDb)]);
        expect(
          twins
            .map((outcome) =>
              outcome.status === "fulfilled" && outcome.value.ok
                ? outcome.value.value.uri
                : outcome,
            )
            .sort(),
        ).toEqual([
          ".meridian/uploads/notes.zip",
          expect.stringMatching(/^\.meridian\/uploads\/notes\.zip~[0-9a-f]{4,}$/),
        ]);
      } finally {
        await firstDb.delete(users).where(eq(users.id, USER));
        await Promise.all([firstDb.close(), waiterDb.close()]);
      }
    });

    it("converges idempotency, names the file where it lands, derives the address from the chat's handle, and keeps a taken name as a twin", async () => {
      const repo = await seed();
      const one = intakeUuid(2);
      const first = await repo.reserve(reservation(one, NEW_CHAT));
      const replay = await repo.reserve(reservation(one, NEW_CHAT));
      const conflict = await repo.reserve(reservation(one, NEW_CHAT, "other.md"));
      if (first.kind !== "reserved") throw new Error(first.kind);
      expect(first.reservation).toMatchObject({
        documentId: one,
        finalPath: null,
        fileType: null,
        state: "reserved",
      });
      expect(replay.kind === "existing" && replay.reservation.documentId).toBe(
        first.reservation.documentId,
      );
      expect(conflict).toEqual({ kind: "conflict" });
      const claimed = await repo.claim(claimInput(one));
      expect(claimed.kind === "claimed" && claimed.reservation.finalPath).toBe(null);

      const objectStore = createInMemoryObjectStore();
      const intake = productionIntake(database.current, objectStore);
      const send = (chatId: string, filename: string, mimeType: string, bytes: Uint8Array) =>
        uploadBytes(intake, objectStore, {
          actorUserId: USER,
          projectId: PROJECT,
          chatId,
          filename,
          mimeType,
          bytes,
        });
      const text = new TextEncoder().encode("# Hello\n");
      const zip = new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 0, 0]);
      const uris = async (sends: Promise<Awaited<ReturnType<typeof send>>>[]) =>
        (await Promise.all(sends)).map((sent) => (sent.ok ? sent.value.uri : sent.error.code));
      expect(await uris([send(NEW_CHAT, "chapter.md", "text/markdown", text)])).toEqual([
        ".meridian/uploads/chapter",
      ]);
      expect(await uris([send(NEW_CHAT, "chapter.md", "text/markdown", text)])).toEqual([
        expect.stringMatching(/^\.meridian\/uploads\/chapter~[0-9a-f]{4,}$/),
      ]);
      expect(await uris([send(CHAT, "notes.zip", "application/zip", zip)])).toEqual([
        ".meridian/chats/c1/uploads/notes.zip",
      ]);
      expect(await uris([send(CHAT, "notes.zip", "application/zip", zip)])).toEqual([
        expect.stringMatching(/^\.meridian\/chats\/c1\/uploads\/notes\.zip~[0-9a-f]{4,}$/),
      ]);

      const finalized = await repo.finalize(PROJECT, one, "draft");
      expect(finalized.canonicalUri).toBe(".meridian/uploads/draft");
      await database.current.insert(threads).values({
        id: NEW_CHAT,
        projectId: PROJECT,
        rootThreadId: NEW_CHAT,
        createdByUserId: USER,
        ref: "c2",
      });
      const afterSend = await repo.reserve(reservation(one, NEW_CHAT));
      expect(afterSend.kind === "existing" && afterSend.reservation.canonicalUri).toBe(
        ".meridian/chats/c2/uploads/draft",
      );
    });

    it("stores writer names, preserves original filenames and parses all prose as markdown", async () => {
      const db = createDb(DATABASE_URL);
      try {
        await seed(db);

        const collab = createCollabDomain({
          documentView: numberedView,
          ...testCollabDeps(db),
          db: db,
          ...createTestRemovalDeps(db),
          fileAccess: createAllowAllFileAccess(),
          workProjectionMutation: createTestWorkProjectionMutation(db),
          threadWorkContextChanged: createDrizzleWorkContextRefreshPublisher(db),
          agentCarets: NO_AGENT_CARETS,
        });
        const intakeStore = createInMemoryObjectStore();
        const service = createUploadIntake({
          repository: createDrizzleUploadIntakeRepository(db, NO_PROJECT_HINTS),
          content: createContextUploadContentPort(db, collab),
          objectStore: intakeStore,
          release: createObjectRelease({ objectStore: intakeStore, onFailure() {} }),
          eventSink: createNoopEventSink(),
        });
        const text =
          "# Chapter One\n\nThe temperature was <10 degrees. {The crowd roared} *loudly*.";
        const content = new TextEncoder().encode(text);
        const cases = [
          ["Chapter 13.md", "text/markdown", "Chapter 13", "", "markdown"],
          ["Chapter 13.markdown", "application/octet-stream", "Chapter 13", "", "markdown"],
          ["Chapter 13.mdx", "application/octet-stream", "Chapter 13", "", "markdown"],
          ["Chapter 13.txt", "text/plain", "Chapter 13", "", "markdown"],
          ["Chapter 14", "text/markdown", "Chapter 14", "", "markdown"],
          ["Chapter 15", "text/plain", "Chapter 15", "", "markdown"],
          ["config", "application/json", "config", "json", "json"],
          ["Vol. 2", "application/json", "Vol. 2", "json", "json"],
          ["Pic.PNG", "image/png", "Pic", "png", "image"],
          ["Cover", "image/png", "Cover", "png", "image"],
          ["Binary.txt", "application/pdf", "Binary", "pdf", "pdf"],
          ["LICENSE", "application/pdf", "LICENSE", "pdf", "pdf"],
        ];
        const landed = new Set<string>();
        for (const [index, [filename, mimeType, name, extension, fileType]] of cases.entries()) {
          const result = await uploadBytes(service, intakeStore, {
            intakeId: intakeUuid(100 + index),
            actorUserId: USER,
            projectId: PROJECT,
            chatId: NEW_CHAT,
            filename,
            mimeType,
            bytes: content,
          });
          if (!result.ok) throw new Error(result.error.code);
          const leaf = `${name}${extension ? `.${extension}` : ""}`;
          expect(result.value.fileType).toBe(fileType);
          expect(
            result.value.uri === `.meridian/uploads/${leaf}` ? !landed.has(leaf) : landed.has(leaf),
          ).toBe(true);
          if (result.value.uri !== `.meridian/uploads/${leaf}`)
            expect(result.value.uri).toMatch(/^\.meridian\/uploads\/Chapter 13~[0-9a-f]{4,}$/);
          landed.add(leaf);
          expect(
            await db.select().from(treeNodes).where(eq(treeNodes.id, result.value.documentId)),
          ).toEqual([]);
          const [intake] = await db
            .select()
            .from(uploadIntakes)
            .where(eq(uploadIntakes.documentId, result.value.documentId as never));
          expect(intake?.filename).toBe(filename);
          if (fileType === "markdown") {
            expect(await collab.readAsMarkdown(result.value.documentId as never)).toEqual({
              ok: true,
              value: `${text.replace("<10", "\\<10").replace("{The", "\\{The")}\n`,
            });
          }
        }
      } finally {
        await db.delete(users).where(eq(users.id, USER));
        await db.close();
      }
    });

    it("finalizes tracked content and catalog identity in the authoritative boundary", async () => {
      await seed();
      const collab = createInMemoryCollabDomain();
      const unusedStore = createInMemoryObjectStore();
      const service = createUploadIntake({
        repository: createDrizzleUploadIntakeRepository(database.current, NO_PROJECT_HINTS),
        content: createContextUploadContentPort(database.current, collab),
        objectStore: unusedStore,
        release: createObjectRelease({ objectStore: unusedStore, onFailure() {} }),
        eventSink: createNoopEventSink(),
      });
      const content = new TextEncoder().encode("# Chapter One\n\nIt began.");
      const result = await uploadBytes(service, unusedStore, {
        intakeId: intakeUuid(3),
        actorUserId: USER,
        projectId: PROJECT,
        chatId: NEW_CHAT,
        filename: "chapter.md",
        mimeType: "text/markdown",
        bytes: content,
      });
      if (!result.ok) throw new Error(result.error.code);
      expect(await collab.readAsMarkdown(result.value.documentId as never)).toEqual({
        ok: true,
        value: "# Chapter One\n\nIt began.\n",
      });
      expect(
        await database.current
          .select()
          .from(treeNodes)
          .where(eq(treeNodes.id, result.value.documentId)),
      ).toEqual([]);
      expect(
        await database.current
          .select()
          .from(documents)
          .where(eq(documents.id, result.value.documentId)),
      ).toMatchObject([{ projectId: PROJECT }]);
      expect(
        await database.current
          .select()
          .from(uploadIntakes)
          .where(eq(uploadIntakes.documentId, result.value.documentId)),
      ).toMatchObject([{ ownerThreadId: NEW_CHAT, state: "finalized", finalPath: "chapter" }]);
    });

    it("excludes another editor's pre-send upload once the chat's thread is created", async () => {
      const db = database.current;
      await seed(db);
      const projectId = PROJECT as ProjectId;
      const editorB = "00000000-0000-4000-8000-000000000b01" as UserId;
      await db.insert(users).values(conformanceUserValues(editorB, "upload-intake-editor-b"));
      await db.insert(spaceMembers).values({
        spaceId: projectId,
        userId: editorB,
        role: "edit",
      });
      const store = createInMemoryObjectStore();
      const service = productionIntake(db, store);
      const bytes = new TextEncoder().encode("# Notes\n");
      const fromB = await uploadBytes(service, store, {
        intakeId: intakeUuid(20),
        actorUserId: editorB,
        projectId: PROJECT,
        chatId: NEW_CHAT,
        filename: "from-b.md",
        mimeType: "text/markdown",
        bytes,
      });
      if (!fromB.ok) throw new Error(fromB.error.code);
      const fromA = await uploadBytes(service, store, {
        intakeId: intakeUuid(21),
        actorUserId: USER,
        projectId: PROJECT,
        chatId: NEW_CHAT,
        filename: "from-a.md",
        mimeType: "text/markdown",
        bytes,
      });
      if (!fromA.ok) throw new Error(fromA.error.code);

      const chatUploads = createDrizzleChatUploads(db);
      const availability = createDrizzleProjectContextAvailability(db);

      expect(
        (await chatUploads.list(PROJECT, NEW_CHAT, USER)).uploads.map((u) => u.documentId),
      ).toEqual([fromA.value.documentId]);
      expect(
        (await chatUploads.list(PROJECT, NEW_CHAT, editorB)).uploads.map((u) => u.documentId),
      ).toEqual([fromB.value.documentId]);

      await db.insert(threads).values({
        id: NEW_CHAT,
        projectId: PROJECT,
        rootThreadId: NEW_CHAT,
        createdByUserId: USER,
        ref: "c2",
      });

      expect(
        (await chatUploads.list(PROJECT, NEW_CHAT, USER)).uploads.map((u) => u.documentId),
      ).toEqual([fromA.value.documentId]);
      expect(await chatUploads.byDocumentId(fromB.value.documentId)).toBeNull();
      const placed = await availability.placed(
        {
          projectId,
          documentIds: [fromA.value.documentId, fromB.value.documentId],
        },
        { userId: USER },
      );
      expect(placed.documents.has(fromA.value.documentId)).toBe(true);
      expect(placed.documents.has(fromB.value.documentId)).toBe(false);
    });

    describe("start, PUT, finish", () => {
      type Content = UploadContentPort;

      async function flow(overrides: { content?: Partial<Content> } = {}) {
        const repo = await seed();
        const store = createInMemoryObjectStore();
        const bound: string[] = [];
        const content: Content = {
          persist: async ({ reservation, text }) => {
            bound.push(text);
            return { ok: true, finalPath: reservation.finalPath };
          },
          ...overrides.content,
        };
        const intake: UploadIntake = createUploadIntake({
          repository: repo,
          content,
          objectStore: store,
          release: createObjectRelease({ objectStore: store, onFailure() {} }),
          eventSink: createNoopEventSink(),
        });
        const owner = { kind: "chat" as const, projectId: PROJECT, chatId: NEW_CHAT };
        const bytesOf = (size: number, text = "") =>
          new Uint8Array(size).map((_, i) => text.charCodeAt(i) || 0x78);
        return {
          intake,
          store,
          bound,
          start: (
            intakeId: string,
            size: number,
            filename = "map.pdf",
            mimeType = "application/pdf",
          ) =>
            intake.start({
              intakeId,
              actorUserId: USER,
              owner,
              filename,
              mimeType,
              sizeBytes: size,
            }),
          finish: (intakeId: string) => intake.finish({ intakeId, actorUserId: USER, owner }),
          put: (documentId: string, bytes: Uint8Array, mimeType = "application/pdf") =>
            store.put(incomingObjectKey(PROJECT, documentId), bytes, mimeType),
          keys: async () => {
            const listed = await store.list("");
            return listed.ok ? listed.value.keys.map((entry) => entry.key) : [];
          },
          bytesOf,
        };
      }
      const reservedOf = (
        started: Awaited<ReturnType<Awaited<ReturnType<typeof flow>>["start"]>>,
      ) => {
        if (!started.ok || started.value.state === "finalized") throw new Error("not reserved");
        return started.value;
      };

      it("answers each retry by the state the upload has reached", async () => {
        const f = await flow();
        const bytes = f.bytesOf(8);
        const id = intakeUuid(10);
        const first = reservedOf(await f.start(id, 8));
        expect(first.state).toBe("reserved");
        expect(first.documentId).toBe(id);
        expect(reservedOf(await f.start(id, 8)).documentId).toBe(first.documentId);
        expect(await f.finish(id)).toEqual({ ok: false, error: { code: "not_uploaded" } });
        await f.put(first.documentId, bytes);
        const done = await f.finish(id);
        expect(done).toMatchObject({ ok: true, value: { documentId: first.documentId } });
        expect(await f.finish(id)).toEqual(done);
        expect(await f.start(id, 8)).toMatchObject({
          ok: true,
          value: { state: "finalized" },
        });
        expect(await f.keys()).toEqual([`uploads/${PROJECT}/${first.documentId}`]);
        expect(await f.start(id, 9)).toEqual({
          ok: false,
          error: { code: "idempotency_conflict" },
        });
      });

      it("refuses an object of another length, drops it, and lets the writer upload again", async () => {
        const f = await flow();
        const id = intakeUuid(11);
        const first = reservedOf(await f.start(id, 8));
        await f.put(first.documentId, f.bytesOf(4));
        expect(await f.finish(id)).toEqual({ ok: false, error: { code: "size_mismatch" } });
        expect(await f.keys()).toEqual([]);
        const again = reservedOf(await f.start(id, 8));
        expect(again.state).toBe("reserved");
        await f.put(first.documentId, f.bytesOf(8));
        expect((await f.finish(id)).ok).toBe(true);
      });

      it("reads type and text from the stored bytes, never from the declared name", async () => {
        const f = await flow();
        const pdf = new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n%%EOF\n");
        const liar = intakeUuid(12);
        const first = reservedOf(await f.start(liar, pdf.byteLength, "notes.md", "text/markdown"));
        await f.put(first.documentId, pdf, "text/markdown");
        const result = await f.finish(liar);
        expect(result.ok && result.value.fileType).toBe("pdf");
        expect(f.bound).toEqual([""]);
        const text = "# Real text\n";
        const honest = intakeUuid(13);
        const second = reservedOf(await f.start(honest, text.length, "real.md", "text/markdown"));
        await f.put(second.documentId, new TextEncoder().encode(text), "text/markdown");
        expect((await f.finish(honest)).ok).toBe(true);
        expect(f.bound.at(-1)).toBe(text);
      });

      it("resumes from the stored object when persisting fails, without deleting anything", async () => {
        let fail = true;
        const f = await flow({
          content: {
            persist: async ({ reservation }) =>
              fail ? { ok: false } : { ok: true, finalPath: reservation.finalPath },
          },
        });
        const id = intakeUuid(14);
        const first = reservedOf(await f.start(id, 8));
        await f.put(first.documentId, f.bytesOf(8));
        expect(await f.finish(id)).toEqual({ ok: false, error: { code: "storage_failed" } });
        expect(await f.start(id, 8)).toMatchObject({ ok: true, value: { state: "stored" } });
        expect(await f.keys()).toContain(`uploads/${PROJECT}/${first.documentId}`);
        fail = false;
        expect((await f.finish(id)).ok).toBe(true);
        expect(await f.keys()).toEqual([`uploads/${PROJECT}/${first.documentId}`]);
      });

      it("sweeps uploads untouched for a day, objects and row, and leaves the rest", async () => {
        const f = await flow();
        const quietId = intakeUuid(15);
        const finishedId = intakeUuid(16);
        const quiet = reservedOf(await f.start(quietId, 8));
        await f.put(quiet.documentId, f.bytesOf(8));
        const finished = reservedOf(await f.start(finishedId, 8));
        await f.put(finished.documentId, f.bytesOf(8));
        expect((await f.finish(finishedId)).ok).toBe(true);
        expect(await f.intake.sweepAbandoned()).toBe(0);
        const later = new Date(Date.now() + 25 * 60 * 60 * 1000);
        expect(await f.intake.sweepAbandoned(later)).toBe(1);
        expect(await f.keys()).toEqual([`uploads/${PROJECT}/${finished.documentId}`]);
        expect(await f.start(quietId, 8)).toMatchObject({ ok: true, value: { state: "reserved" } });
      });
    });
  });
}
