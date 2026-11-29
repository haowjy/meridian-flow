import { LoroDocument, loroModel, toLoroHandle } from "@meridian/agent-edit/integration";
import type { DraftId } from "@meridian/contracts";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import type { DocumentId } from "@meridian/contracts/runtime";
import { createDb } from "@meridian/database";
import {
  decodeRoomVersion,
  encodeEnvelope,
  STRUCTURE_KEY,
  versionCovers,
} from "@meridian/document-model";
import { shapeSchemaOf } from "@meridian/loro-prosemirror";
import {
  buildDocumentSchema,
  COLLAB_SCHEMA_VERSION,
  packCollabSchemaVersion,
} from "@meridian/prosemirror-schema";
import { expect, it } from "vitest";
import { closeTestDatabase } from "../../../test-support/drizzle-reset.js";
import { createNoopEventSink } from "../../observability/index.js";
import {
  createWorkDraftFixture,
  DOC_ID,
  WORK_DRAFT_ID,
} from "../test-support/work-draft-fixture.js";
import { createPostgresDocumentRooms } from "./postgres-document-rooms.js";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DB suites require DATABASE_URL");

function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

it("reports only stored versions during a save and when a draft inherits Live structure", async () => {
  const db = createDb(DATABASE_URL);
  const { reset } = createWorkDraftFixture(db);
  const schema = buildDocumentSchema();
  const model = loroModel(schema);
  const writing = latch();
  const finish = latch();
  const rooms = createPostgresDocumentRooms({
    db,
    shape: shapeSchemaOf(schema),
    eventSink: createNoopEventSink(),
    schemaVersion: packCollabSchemaVersion(COLLAB_SCHEMA_VERSION),
    bounds: { debounceMs: 60_000, maxDebounceMs: 60_000 },
    onForkPendingChanged: () => {
      writing.release();
      return finish.promise;
    },
  });
  const live = { kind: "live", documentId: DOC_ID as DocumentId } as const;
  const fork = { ...live, kind: "fork", draftId: WORK_DRAFT_ID as DraftId } as const;
  const sync = (room: DocumentRoom) => rooms.sync(room, new Uint8Array());
  const append = async (room: DocumentRoom, text: string) => {
    const docs = await rooms.read(room);
    try {
      const before = docs.version();
      const doc = toLoroHandle(new LoroDocument(docs, schema));
      model.insertBlocks(doc, model.getBlocks(doc).at(-1) ?? null, {
        blocks: [schema.nodes.paragraph.create(null, schema.text(text))],
      });
      await rooms.write(room, encodeEnvelope(docs.exportSince(before)), "server:test");
    } finally {
      docs.free();
    }
  };

  try {
    await reset();
    await append(live, "Saved Live");
    await rooms.flush(live);
    const savedLive = decodeRoomVersion((await sync(live)).saved).get(STRUCTURE_KEY);
    expect(savedLive).toBeDefined();

    await append(live, "Unsaved Live");
    const openedFork = await sync(fork);
    const currentLive = decodeRoomVersion((await sync(live)).version).get(STRUCTURE_KEY);
    expect(currentLive).not.toEqual(savedLive);
    expect(decodeRoomVersion(openedFork.version).get(STRUCTURE_KEY)).toEqual(currentLive);
    expect(decodeRoomVersion(openedFork.saved).get(STRUCTURE_KEY)).toEqual(savedLive);

    await rooms.flush(live);
    expect(decodeRoomVersion((await sync(fork)).saved).get(STRUCTURE_KEY)).toEqual(currentLive);

    await append(fork, "First draft write");
    const first = decodeRoomVersion((await sync(fork)).version);
    const save = rooms.flush(fork);
    try {
      await Promise.race([
        writing.promise,
        save.then(() => {
          throw new Error("Save finished before the draft became pending");
        }),
      ]);
      await append(fork, "Second draft write");
    } finally {
      finish.release();
      await save;
    }

    const afterFirstSave = await sync(fork);
    const saved = decodeRoomVersion(afterFirstSave.saved);
    const current = decodeRoomVersion(afterFirstSave.version);
    expect(versionCovers(saved, first)).toBe(true);
    expect(versionCovers(saved, current)).toBe(false);
    await rooms.flush(fork);
    expect(versionCovers(decodeRoomVersion((await sync(fork)).saved), current)).toBe(true);
  } finally {
    finish.release();
    try {
      await rooms.close();
    } finally {
      await closeTestDatabase(db);
    }
  }
});
