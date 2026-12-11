import { createHash, randomUUID } from "node:crypto";
import type { ImportSelection } from "@meridian/contracts";
import { createDb } from "@meridian/database";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import {
  documentBlockRooms,
  documentBlocks,
  documentSnapshots,
  documents,
  imports,
  projects,
  treeNodes,
  users,
} from "@meridian/database/schema";
import { eq, like, sql } from "drizzle-orm";
import { afterAll, describe, expect, it, onTestFinished } from "vitest";
import { createProductionApp } from "../../lib/compose.js";
import { processDetachedWork } from "../../shared/detached-work.js";
import { deleteDrizzleRows } from "../../test-support/drizzle-reset.js";
import {
  createDrizzleContextImportRead,
  createDrizzleContextImportReveal,
} from "../context/index.js";
import { createNoopEventSink } from "../observability/index.js";
import { createInMemoryObjectStore } from "../storage/index.js";
import { createDrizzleImportRepository } from "./adapters/drizzle-import-repository.js";
import { createDrizzleOrganizeQueue } from "./adapters/drizzle-organize-queue.js";
import { sweepImportObjects } from "./domain/object-sweep.js";
import { createImportOrganizer } from "./domain/organize/organizer.js";
import { createImportAdmission } from "./domain/receive-admission.js";
import { createImportUploadService } from "./domain/upload-service.js";

const enabled = process.env.RUN_DB_TESTS === "1" && !!process.env.DATABASE_URL;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

describe.runIf(enabled)("import resume", () => {
  const db = createDb(process.env.DATABASE_URL ?? "postgres://unused", { max: 6 });
  const waitingTexts = () =>
    db
      .selectDistinct({ room: documentSnapshots.roomKey })
      .from(documentSnapshots)
      .where(like(documentSnapshots.roomKey, "live:%"));
  afterAll(async () => {
    await deleteDrizzleRows(db, [imports, users, documentSnapshots]);
    await db.close();
  });

  it("resumes an interrupted build, revives after Retry, and reveals documents with block rows", async () => {
    await deleteDrizzleRows(db, [imports, users, documentSnapshots]);
    const userId = randomUUID();
    const projectId = randomUUID();
    await db.insert(users).values(conformanceUserValues(userId, "import-resume"));
    await db.insert(projects).values({ id: projectId, userId, name: "Resume" });
    const { treeSeeder } = await import("../../test-support/tree-seed.js");
    const [space] = await db
      .select({ id: projects.treeListId })
      .from(projects)
      .where(eq(projects.id, projectId));
    await treeSeeder(db).folder(space.id, "manuscript");
    const objects = createInMemoryObjectStore();
    const repository = createDrizzleImportRepository(db);
    const service = createImportUploadService({
      repository,
      objects,
      admission: createImportAdmission(),
      tree: {
        async destination() {
          return { folderId: null };
        },
      },
      wake: { wake() {} },
      reportError: (cause) => {
        throw cause;
      },
      previewFailed: () => undefined,
    });
    const { app, fixtures } = await createProductionApp({
      db,
      eventSink: createNoopEventSink(),
      environment: { FLOW_OPENAI_API_KEY: "sk-test-import-resume" },
    });
    onTestFinished(() => app.shutdown());

    let interruptions = 5;
    const failures: unknown[] = [];
    const organizer = createImportOrganizer({
      repository,
      queue: createDrizzleOrganizeQueue(db),
      objects,
      converter: {
        async convert(_bytes, imageFolder) {
          return {
            markdown: `# Chapter\n\n![fig](${imageFolder}/image-1.png)\n\nBody text.\n`,
            images: [{ name: "image-1.png", bytes: PNG }],
          };
        },
      },
      binder: app.documentSync.importBinder,
      documents: app.documentSync,
      read: () => createDrizzleContextImportRead(db, projectId, app.documentSync),
      reveal: {
        async reveal(input) {
          if (interruptions-- > 0) throw new Error("interrupted");
          return revealer.reveal(input);
        },
      },
      diagnostic: (cause) => failures.push(cause),
      previewFailed: () => undefined,
    });
    const revealer = createDrizzleContextImportReveal({
      db,
      tree: treeSeeder(db).store,
      ahead: fixtures.linkAheadRegistry,
    });
    const expireLease = () =>
      db
        .update(imports)
        .set({ leaseUntil: sql`clock_timestamp() - interval '1 second'` })
        .where(eq(imports.state, "organizing"));

    const input: ImportSelection = {
      importId: randomUUID(),
      destination: { folderUri: "kb" },
      roots: [{ rootId: 0, kind: "folder", name: "Vault" }],
      folders: [],
      entries: [{ entryId: 0, rootId: 0, path: "Ch5.docx", size: 4, modifiedAt: 1 }],
    };
    await service.create(projectId, userId, input);
    const started = await service.startFiles(input.importId, projectId, {
      entries: [{ entryId: 0, sizeBytes: 4, mimeType: "application/octet-stream" }],
    });
    const slot = started.entries[0];
    if (slot.state !== "put") throw new Error("Expected put slot");
    const docxBytes = Buffer.from("docx");
    await objects.put(slot.objectKey, docxBytes, "application/octet-stream");
    await service.receive(input.importId, projectId, async () => [
      {
        kind: "stored",
        entryId: 0,
        objectKey: slot.objectKey,
        sizeBytes: docxBytes.byteLength,
        sha256: createHash("sha256").update(docxBytes).digest("hex"),
      },
    ]);

    const signal = new AbortController().signal;
    await organizer.runPass(signal);
    expect(await organizer.runPass(signal)).toBe(0);
    expect(failures).toHaveLength(1);
    for (let attempt = 2; attempt <= 5; attempt++) {
      await expireLease();
      await organizer.runPass(signal);
    }
    expect(failures.map((cause) => (cause as Error).message)).toEqual(Array(5).fill("interrupted"));
    expect(await repository.read(input.importId)).toMatchObject({
      state: "failed",
      reason: "organize_failed",
    });
    expect(await db.select().from(documents)).toEqual([]);
    expect((await db.select().from(treeNodes)).filter(({ kind }) => kind === "document")).toEqual(
      [],
    );
    expect(await waitingTexts()).toHaveLength(1);

    await service.retry(input.importId, projectId);
    expect(await organizer.runPass(signal)).toBe(1);
    expect(failures).toHaveLength(5);
    expect(await repository.read(input.importId)).toMatchObject({ state: "finished" });

    const nodes = await db.select().from(treeNodes);
    expect(
      nodes
        .filter((node) => node.kind === "folder")
        .map((node) => node.name)
        .sort(),
    ).toEqual(["Ch5", "Vault", "manuscript"]);
    expect(
      nodes
        .filter((node) => node.kind === "document")
        .map((node) => node.name)
        .sort(),
    ).toEqual(["Ch5", "image-1.png"]);
    expect(nodes.filter((node) => node.rank === "")).toEqual([]);
    const markdown = nodes.find((node) => node.fileType === "markdown");
    expect(markdown).toBeTruthy();
    expect((await db.select().from(documents)).map((row) => row.id)).toContain(markdown?.id);
    await processDetachedWork.drain(10_000);
    const blocks = await db
      .select({ id: documentBlocks.blockId })
      .from(documentBlocks)
      .innerJoin(documentBlockRooms, eq(documentBlockRooms.roomId, documentBlocks.roomId))
      .innerJoin(documents, eq(documents.id, documentBlockRooms.documentId))
      .where(eq(documents.projectId, projectId as never));
    expect(blocks.length).toBeGreaterThan(0);
  }, 60_000);

  it("deletes the waiting texts of a stopped import with its objects", async () => {
    await deleteDrizzleRows(db, [imports, users, documentSnapshots]);
    const userId = randomUUID();
    const projectId = randomUUID();
    await db.insert(users).values(conformanceUserValues(userId, "import-stop"));
    await db.insert(projects).values({ id: projectId, userId, name: "Stop" });
    const objects = createInMemoryObjectStore();
    const repository = createDrizzleImportRepository(db);
    const service = createImportUploadService({
      repository,
      objects,
      admission: createImportAdmission(),
      tree: {
        async destination() {
          return { folderId: null };
        },
      },
      wake: { wake() {} },
      reportError: (cause) => {
        throw cause;
      },
      previewFailed: () => undefined,
    });
    const { app } = await createProductionApp({
      db,
      eventSink: createNoopEventSink(),
      environment: { FLOW_OPENAI_API_KEY: "sk-test-import-stop" },
    });
    onTestFinished(() => app.shutdown());
    const organizer = createImportOrganizer({
      repository,
      queue: createDrizzleOrganizeQueue(db),
      objects,
      converter: {
        async convert() {
          throw new Error("no conversion");
        },
      },
      binder: app.documentSync.importBinder,
      documents: app.documentSync,
      read: () => createDrizzleContextImportRead(db, projectId, app.documentSync),
      reveal: {
        async reveal() {
          throw new Error("interrupted");
        },
      },
      diagnostic: () => undefined,
      previewFailed: () => undefined,
    });
    const input: ImportSelection = {
      importId: randomUUID(),
      destination: { folderUri: "kb" },
      roots: [{ rootId: 0, kind: "file", name: "note.md" }],
      folders: [],
      entries: [{ entryId: 0, rootId: 0, path: "", size: 6, modifiedAt: 1 }],
    };
    await service.create(projectId, userId, input);
    const started = await service.startFiles(input.importId, projectId, {
      entries: [{ entryId: 0, sizeBytes: 6, mimeType: "text/markdown" }],
    });
    const slot = started.entries[0];
    if (slot.state !== "put") throw new Error("Expected put slot");
    const noteBytes = Buffer.from("# Note");
    await objects.put(slot.objectKey, noteBytes, "text/markdown");
    await service.receive(input.importId, projectId, async () => [
      {
        kind: "stored",
        entryId: 0,
        objectKey: slot.objectKey,
        sizeBytes: noteBytes.byteLength,
        sha256: createHash("sha256").update(noteBytes).digest("hex"),
      },
    ]);
    await organizer.runPass(new AbortController().signal);
    const written = waitingTexts;
    expect(await written()).toHaveLength(1);

    await service.stop(input.importId, projectId);
    await sweepImportObjects(repository, objects, {
      importId: input.importId,
      texts: {
        discardUnborn: (ids) => app.documentSync.endDocumentRooms(ids as never),
      },
    });
    expect(await written()).toEqual([]);
  }, 60_000);
});
