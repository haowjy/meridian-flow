import { createHash, randomUUID } from "node:crypto";
import { createAgentEditCodecFactory, LoroDocument } from "@meridian/agent-edit/integration";
import type { TreeListId } from "@meridian/contracts";
import type { DocumentId } from "@meridian/contracts/runtime";
import { createDb } from "@meridian/database";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import {
  documentBlockRooms,
  documentBlocks,
  documentLinks,
  documents,
  linkAheadRefs,
  projects,
  users,
} from "@meridian/database/schema";
import { encodeEnvelope } from "@meridian/document-model";
import { mdxCodec, UNSCOPED_DOCUMENT_LINKS } from "@meridian/markup";
import { commentFrontmatter, parseCommentMarkdown } from "@meridian/markup/comments";
import { MAX_PROPERTIES_TEXT_LENGTH } from "@meridian/markup/frontmatter";
import { LIVE, type TreeWriter } from "@meridian/project-tree";
import {
  buildDocumentSchema,
  COLLAB_SCHEMA_VERSION,
  packCollabSchemaVersion,
} from "@meridian/prosemirror-schema";
import { asc, eq, inArray, sql } from "drizzle-orm";
import type { Mark, Node as PMNode } from "prosemirror-model";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { currentDrizzleDb, runInDrizzleTransaction } from "../../../shared/drizzle-transaction.js";
import { deleteDrizzleRows } from "../../../test-support/drizzle-reset.js";
import { requireTreeList, treeSeeder } from "../../../test-support/tree-seed.js";
import { createNoopEventSink } from "../../observability/index.js";
import {
  createDocumentLastAddress,
  createDocumentUriResolver,
  LIVE_TREE,
} from "../../tree/index.js";
import {
  createCutReader,
  createDocumentDerivationService,
  documentHash,
  type ReadCut,
} from "../domain/document-derivations.js";
import {
  DOCUMENT_EXTRACTOR_VERSION,
  type DocumentDerivationOutputs,
} from "../domain/ports/document-derivations.js";
import { createPostgresDocumentRooms } from "../rooms/postgres-document-rooms.js";
import { createTestLinkAheadRegistry } from "../test-support/document-link-scopes.js";
import { createDrizzleBlockText } from "./drizzle-block-text.js";
import { createDrizzleDocumentDerivationStore } from "./drizzle-document-derivations.js";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DB suites require DATABASE_URL");

function proseBlock(text: string) {
  return {
    id: "prose",
    text,
    contentHash: createHash("sha256").update(text).digest(),
  };
}

function outputsOf(text: string): DocumentDerivationOutputs {
  const blocks = [proseBlock(text)];
  return {
    blocks,
    wordCount: 0,
    properties: null,
    documentBytes: text.length,
    documentHash: documentHash(blocks, []),
    links: [],
  };
}

describe("durable document derivations", () => {
  const db = createDb(DATABASE_URL, { max: 6 });
  const userId = randomUUID();
  const projectId = randomUUID();
  let sourceId: string;
  const documentId = randomUUID() as DocumentId;
  const schema = buildDocumentSchema();
  const rooms = createPostgresDocumentRooms({
    db,
    schema,
    eventSink: createNoopEventSink(),
    schemaVersion: packCollabSchemaVersion(COLLAB_SCHEMA_VERSION),
  });
  const live = { kind: "live", documentId } as const;
  const readLive = async (id: DocumentId) =>
    new LoroDocument(await rooms.read({ kind: "live", documentId: id }), schema);
  const store = createDrizzleDocumentDerivationStore(db, createDocumentLastAddress(db), readLive);
  const seeder = treeSeeder(db);
  let fail = false;
  async function liveEdit(edit: (writer: TreeWriter) => unknown) {
    await seeder.store.submit({
      lists: [await requireTreeList(db, sourceId)],
      make: ([{ writer }]) => edit(writer),
    });
  }
  const cutReader = createCutReader({
    codec: () => createAgentEditCodecFactory(mdxCodec({ schema })),
  });
  const readCut: ReadCut = async (cut) => {
    if (fail) throw new Error("deriver unavailable");
    return cutReader(cut);
  };
  const service = createDocumentDerivationService({
    deferred: () => {},
    store,
    readCut,
    outsideTransaction: (operation) => operation(),
    failed: () => {},
  });

  beforeEach(async () => {
    await rooms.unload(live);
    await deleteDrizzleRows(db, [users]);
    fail = false;
    sourceId = randomUUID();
    await db.insert(users).values(conformanceUserValues(userId, "derivations"));
    await db
      .insert(projects)
      .values({ treeListId: sourceId, id: projectId, userId, name: "Derivations" });

    await seeder.document(sourceId, "manuscript/chapter", { id: documentId });
    const [room] = await db
      .insert(documentBlockRooms)
      .values({
        documentId,
        blockOrder: ["prose"],
        wordCount: 0,
        documentHash: outputsOf("last good").documentHash,
        cutContentSeq: -1n,
        cutLocationVersion: -1n,
        extractorVersion: DOCUMENT_EXTRACTOR_VERSION,
      })
      .returning({ roomId: documentBlockRooms.roomId });
    await db.insert(documentBlocks).values({
      roomId: (room as { roomId: number }).roomId,
      blockId: "prose",
      text: "last good",
      contentHash: proseBlock("last good").contentHash,
    });
  });
  afterAll(async () => {
    await service.stop();
    await rooms.close();
    await db.close();
  });

  async function appendBlocks(blocks: PMNode[]) {
    const docs = await rooms.read(live);
    try {
      const before = docs.version();
      const doc = new LoroDocument(docs, schema);
      doc.insertBlocks(doc.blocks().at(-1) ?? null, { blocks });
      const batch = encodeEnvelope(docs.exportSince(before));
      await runInDrizzleTransaction(
        db,
        { label: "room.commit", writeKeys: { projects: [projectId] } },
        () => rooms.commit(currentDrizzleDb(db), live, batch, "server:test"),
      );
    } finally {
      docs.free();
    }
  }
  const append = (text: string, marks?: readonly Mark[]) =>
    appendBlocks([schema.nodes.paragraph.create(null, schema.text(text, marks))]);
  async function projection() {
    const [room] = await db
      .select({ order: documentBlockRooms.blockOrder, roomId: documentBlockRooms.roomId })
      .from(documentBlockRooms)
      .where(eq(documentBlockRooms.documentId, documentId));
    if (!room) return undefined;
    const rows = await db
      .select({ blockId: documentBlocks.blockId, text: documentBlocks.text })
      .from(documentBlocks)
      .where(eq(documentBlocks.roomId, room.roomId))
      .orderBy(asc(documentBlocks.blockId));
    const text = new Map(rows.map((row) => [row.blockId, row.text]));
    return room.order.map((id) => text.get(id)).join(" ");
  }
  const link = (href: string, ref: string) => [
    schema.marks.link.create({ href, ref, title: null }),
  ];

  it("rejects an older admission and an old-location cut without overwriting the newer projection", async () => {
    await append("old");
    const oldCut = await store.capture(documentId);
    if (!oldCut) throw new Error("Missing old cut");
    await append("new");
    await service.derive(documentId);
    expect(await store.certify(oldCut, outputsOf("old"), new Date())).toBe(false);
    expect(await projection()).toBe("old new");
    const preMove = await store.capture(documentId);
    if (!preMove) throw new Error("Missing location cut");
    await liveEdit((writer) => writer.rename(LIVE, "system", documentId, "renamed"));
    expect(await store.certify(preMove, outputsOf("wrong folder"), new Date())).toBe(false);
    expect(await projection()).toBe("old new");
  });

  async function links() {
    return db.select().from(documentLinks).where(eq(documentLinks.sourceDocumentId, documentId));
  }

  it("certifies projection and links atomically, rejects stale cuts, and keeps ref keys across a holder move", async () => {
    const target = randomUUID();
    await append("next", link("/manuscript/next", `doc:${target}`));
    const oldCut = await store.capture(documentId);
    if (!oldCut) throw new Error("Missing old cut");
    await append("new");
    await service.derive(documentId);
    const expected = [
      {
        sourceDocumentId: documentId,
        linkKey: `doc:${target}`,
        targetDocumentId: target,
        aheadId: null,
        address: "manuscript/next",
        occurrences: 1,
        first: true,
      },
    ];
    expect(await links()).toEqual(expected);
    expect(await store.certify(oldCut, outputsOf("old"), new Date())).toBe(false);
    oldCut.doc.docs.free();
    expect(await links()).toEqual(expected);
    await expect(
      runInDrizzleTransaction(
        db,
        { label: "derivation.certify", writeKeys: { projects: [projectId] } },
        async () => {
          await append("rolled back", link("/manuscript/wrong", `doc:${randomUUID()}`));
          await service.derive(documentId);
          throw new Error("rollback certification");
        },
      ),
    ).rejects.toThrow("rollback certification");
    expect(await links()).toEqual(expected);
    expect(await projection()).toBe("[next]() new");
    const preMove = await store.capture(documentId);
    if (!preMove) throw new Error("Missing location cut");
    const folderId = await seeder.folder(sourceId, "manuscript/moved");
    await liveEdit((writer) => writer.move(LIVE, "system", documentId, folderId));
    expect(await store.certify(preMove, outputsOf("wrong folder"), new Date())).toBe(false);
    preMove.doc.docs.free();
    expect(await store.stale()).toEqual([documentId]);
    await service.derive(documentId);
    expect(await store.stale()).toEqual([]);
    const [watermark] = await db
      .select()
      .from(documentBlockRooms)
      .where(eq(documentBlockRooms.documentId, documentId));
    expect(await projection()).toBe("[next]() new");
    expect(await links()).toEqual(expected);
    expect(watermark?.cutLocationVersion).toBe(1n);
    expect(watermark?.extractorVersion).toBe(DOCUMENT_EXTRACTOR_VERSION);
    await db
      .update(documentBlockRooms)
      .set({ extractorVersion: 1 })
      .where(eq(documentBlockRooms.documentId, documentId));
    await db
      .update(documentBlocks)
      .set({ text: "STALE" })
      .where(
        inArray(
          documentBlocks.roomId,
          db
            .select({ id: documentBlockRooms.roomId })
            .from(documentBlockRooms)
            .where(eq(documentBlockRooms.documentId, documentId)),
        ),
      );
    expect(await store.stale()).toEqual([documentId]);
    await service.derive(documentId);
    expect(await store.stale()).toEqual([]);
    expect(await projection()).toBe("[next]() new");
    await liveEdit((writer) => writer.delete(LIVE, "system", folderId));
    const deleted = await store.capture(documentId);
    expect(deleted?.holderUri).toBeNull();
    deleted?.doc.docs.free();
    expect(await createDocumentUriResolver(db)(documentId)).toBeNull();
  });

  it("the sweep registers a client-minted ahead ref whose registration failed after certification", async () => {
    const real = createTestLinkAheadRegistry(db);
    let failRegistration = true;
    const aheadStore = createDrizzleDocumentDerivationStore(
      db,
      createDocumentLastAddress(db),
      readLive,
      {
        registry: {
          async registerUnregistered(scope, page) {
            if (failRegistration) throw new Error("registry unavailable");
            return real.registerUnregistered(scope, page);
          },
        },
      },
    );
    const aheadService = createDocumentDerivationService({
      deferred: () => {},
      store: aheadStore,
      readCut,
      outsideTransaction: (operation) => operation(),
      failed: () => {},
    });
    const aheadId = randomUUID();
    await append("later", link("/manuscript/later", `ahead:${aheadId}`));
    const registered = () =>
      db.select().from(linkAheadRefs).where(eq(linkAheadRefs.aheadId, aheadId));

    expect(await aheadService.derive(documentId)).toMatchObject({ status: "derived" });
    expect(await links()).toEqual([
      expect.objectContaining({ aheadId, address: "manuscript/later" }),
    ]);
    expect(await registered()).toEqual([]);
    expect(await aheadStore.stale()).toEqual([]);
    failRegistration = false;
    await aheadService.sweep();
    expect(await registered()).toEqual([
      expect.objectContaining({
        mount: "space",
        path: "manuscript/later",
        settledDocumentId: null,
      }),
    ]);

    const bulk = Array.from({ length: 150 }, (_, i) =>
      schema.text(
        `bulk ${i} `,
        link(
          `manuscript/bulk-${i}`,
          `ahead:10000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        ),
      ),
    );
    await appendBlocks([schema.nodes.paragraph.create(null, bulk)]);
    expect(await aheadService.derive(documentId)).toMatchObject({ status: "derived" });
    const unregistered = async () => {
      const [row] = await db.execute<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM document_links l
        LEFT JOIN link_ahead_refs a ON a.ahead_id = l.ahead_id
        WHERE l.ahead_id IS NOT NULL AND a.ahead_id IS NULL`);
      return row?.n;
    };
    expect(await unregistered()).toBe(0);

    const poison = Array.from({ length: 100 }, (_, i) => {
      const id = `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`;
      return {
        sourceDocumentId: documentId,
        linkKey: `ahead:${id}`,
        aheadId: id,
        address: ".meridian/works/w99/scratch/later",
        occurrences: 1,
      };
    });
    const valid = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    await db.insert(documentLinks).values([
      ...poison,
      {
        sourceDocumentId: documentId,
        linkKey: `ahead:${valid}`,
        aheadId: valid,
        address: "manuscript/recoverable",
        occurrences: 1,
      },
    ]);
    await aheadService.sweep();
    await aheadService.sweep();
    expect(
      await db.select().from(linkAheadRefs).where(eq(linkAheadRefs.aheadId, valid)),
    ).toHaveLength(1);
    await aheadService.stop();
  });

  it("recovers stale prose without replacing the sizes of stored GIF and DOCX files", async () => {
    const gif = await seeder.file(sourceId, "manuscript/map.gif", {
      storageKey: "map.gif",
      mime: "image/gif",
      size: 1234,
    });
    const docx = await seeder.file(sourceId, "manuscript/outline.docx", {
      storageKey: "outline.docx",
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      size: 5678,
    });
    await append("Recovered prose");

    await service.sweep();

    expect(await projection()).toBe("Recovered prose");
    const sizes = await db
      .select({ id: documents.id, size: documents.sizeBytes })
      .from(documents)
      .where(inArray(documents.id, [gif, docx]));
    expect(new Map(sizes.map(({ id, size }) => [id, size]))).toEqual(
      new Map([
        [gif, 1234],
        [docx, 5678],
      ]),
    );
  });

  it("the recovery sweep retries a missed derive without a local hint", async () => {
    await append("Recovered");
    fail = true;
    await service.sweep();
    expect(await projection()).toBe("last good");
    fail = false;
    sourceId = randomUUID();
    await service.sweep();
    expect(await projection()).toBe("Recovered");
  });

  it("saved properties read back from the database match parseCommentMarkdown on the room", async () => {
    const blockText = createDrizzleBlockText(db);
    const codec = mdxCodec({ schema });
    const commentId = randomUUID() as DocumentId;
    const commentLive = { kind: "live", documentId: commentId } as const;
    await seeder.document(sourceId, ".comments/c1", { id: commentId });
    const exactCap = (() => {
      const head = "status: resolved\nauthor: Ada\n";
      return `${head}#${" ".repeat(MAX_PROPERTIES_TEXT_LENGTH - head.length - 1)}`;
    })();
    const overCap = `${exactCap}x`;
    const cases: Array<{ name: string; yaml: string | null }> = [
      { name: "no frontmatter", yaml: null },
      { name: "empty frontmatter", yaml: "" },
      { name: "comment-only frontmatter", yaml: "# nothing here" },
      {
        name: "resolved comment with all fields and date string",
        yaml: [
          "status: resolved",
          "author: Ada Lovelace",
          "authorUserId: user-1",
          "authorThreadId: thread-1",
          "created: 2026-12-05",
          'quote: "Hello 😀 world"',
          'prefix: "before "',
          'suffix: " after"',
          "quoteLength: 420",
          "tags:",
          "  - pacing",
          "  - continuity",
        ].join("\n"),
      },
      {
        name: "open comment with non-string tags and bad quoteLength",
        yaml: "status: open\nquoteLength: .inf\ntags: [keep, 42, null, true]",
      },
      { name: "duplicate keys", yaml: "status: resolved\nstatus: open" },
      { name: "unknown YAML tag", yaml: "status: !custom resolved" },
      { name: "non-map sequence", yaml: "- resolved\n- open" },
      { name: "non-map scalar", yaml: "resolved" },
      { name: "syntax error", yaml: "status: [unclosed" },
      { name: "NUL in value", yaml: 'status: resolved\nauthor: "a\\0b"' },
      { name: "NUL in key", yaml: '"stat\\0us": resolved\nstatus: resolved' },
      { name: "lone surrogate in value", yaml: 'status: resolved\nauthor: "a\\uD800b"' },
      { name: "lone surrogate in key", yaml: '"\\uD800": x\nstatus: resolved' },
      { name: "exactly at size cap", yaml: exactCap },
      { name: "over size cap", yaml: overCap },
      { name: "cyclic alias", yaml: "status: resolved\nx: &x [*x]" },
      { name: "reused alias", yaml: "base: &b resolved\nstatus: *b\nauthor: Sam" },
      { name: "proto key", yaml: "__proto__:\n  status: resolved\nstatus: resolved\nauthor: Pat" },
    ];

    const replaceBlocks = async (blocks: PMNode[]) => {
      const docs = await rooms.read(commentLive);
      try {
        const before = docs.version();
        const doc = new LoroDocument(docs, schema);
        for (const existing of doc.blocks()) doc.deleteBlock(existing);
        doc.insertBlocks(null, { blocks });
        const batch = encodeEnvelope(docs.exportSince(before));
        await runInDrizzleTransaction(
          db,
          { label: "room.commit", writeKeys: { projects: [projectId] } },
          () => rooms.commit(currentDrizzleDb(db), commentLive, batch, "server:test"),
        );
      } finally {
        docs.free();
      }
    };

    try {
      for (const { name, yaml } of cases) {
        const blocks: PMNode[] = [
          ...(yaml !== null
            ? [schema.nodes.frontmatter.create(null, yaml ? schema.text(yaml) : undefined)]
            : []),
          schema.nodes.paragraph.create(null, schema.text("Comment body.")),
        ];
        await replaceBlocks(blocks);
        expect(await service.derive(commentId), name).toMatchObject({ status: "derived" });

        const saved = await blockText.commentSummaries({
          listId: sourceId as TreeListId,
          view: LIVE_TREE,
        });
        const entry = saved.fresh.find((row) => row.id === commentId);
        expect(entry, name).toBeDefined();
        expect(saved.staleIds, name).toEqual([]);

        const doc = await readLive(commentId);
        let markdown: string;
        try {
          markdown = codec.serialize(
            doc.project().map((b) => b.node),
            UNSCOPED_DOCUMENT_LINKS,
          );
        } finally {
          doc.docs.free();
        }
        const {
          body: _b,
          replies: _r,
          preview: _p,
          replyCount: _rc,
          ...fromRoom
        } = parseCommentMarkdown(markdown);
        expect(commentFrontmatter(entry?.properties), name).toEqual(fromRoom);
      }
    } finally {
      await rooms.unload(commentLive);
    }
  });
});
