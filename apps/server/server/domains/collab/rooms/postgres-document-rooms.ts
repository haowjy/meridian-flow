import type { DocumentId, DraftId } from "@meridian/contracts";
import {
  type DocumentRoom,
  liveRoomOf,
  loroRoomName,
  ROOM_SAVE_MAX_WAIT_MS,
} from "@meridian/contracts/protocol";
import { deletionPurgeCutoff } from "@meridian/contracts/retention";
import type { Database } from "@meridian/database";
import {
  documentForks,
  documentSnapshots,
  documents,
  drafts,
  type StoredFrontiers,
} from "@meridian/database/schema";
import {
  type BlockId,
  baseTextKey,
  blockOfText,
  changedBlocks,
  type DocKey,
  type DocVersion,
  decodeEnvelope,
  decodeRoomVersion,
  docCovers,
  docVersion,
  encodeChanges,
  encodeEnvelope,
  encodeRoomVersion,
  freshServerPeerId,
  type Imported,
  isServerPeer,
  type PeerId,
  RoomDocs,
  type RoomVersion,
  readInline,
  STRUCTURE_KEY,
  StructureView,
  structureValues,
  type TextDocKey,
} from "@meridian/document-model";
import {
  advanceSaved,
  type DocumentRooms,
  type RoomBatch,
  type RoomOrigin,
  savedAtLoad,
} from "@meridian/document-model/rooms";
import { nodeOf, shapeSchemaOf } from "@meridian/loro-prosemirror";
import { walkLinkOccurrences } from "@meridian/markup/links";
import { and, eq, inArray, lte, or, sql } from "drizzle-orm";
import { LoroDoc, type PeerID } from "loro-crdt";
import type { Schema } from "prosemirror-model";
import { processDetachedWork } from "../../../shared/detached-work.js";
import { changedLinkRefs } from "../../../shared/document-link-meanings.js";
import {
  holdsFrontiers,
  loroFrontiers,
  sameFrontiers,
  storedFrontiers,
  writeSnapshots,
} from "../../../shared/document-snapshots.js";
import {
  currentDrizzleDb,
  type DrizzleDb,
  deferUntilDrizzleRollback,
  isInDrizzleTransaction,
  requireWriteKeys,
  runAfterDrizzleCommit,
  runDetachedFromDrizzleTransaction,
  runInDrizzleTransaction,
  runOutsideDrizzleTransaction,
} from "../../../shared/drizzle-transaction.js";
import { documentWriteKeys, keysForOwner } from "../../../shared/write-key-owners.js";
import {
  assertNoNestedWrite,
  namesOfWriteKeys,
  type WriteKeys,
} from "../../../shared/write-keys.js";
import { type EventSink, emitEvent } from "../../observability/index.js";

export interface RoomBounds {
  debounceMs: number;
  maxDebounceMs: number;
  idleMs: number;
  maxRooms: number;
  maxBytes: number;
  compactBytes: number;
  historyMs: number;
}

const DEFAULT_ROOM_BOUNDS: RoomBounds = {
  debounceMs: 2_000,
  maxDebounceMs: ROOM_SAVE_MAX_WAIT_MS,
  idleMs: 5 * 60_000,
  maxRooms: 200,
  maxBytes: 1024 * 1024 * 1024,
  compactBytes: 5 * 1024 * 1024,
  historyMs: 7 * 24 * 60 * 60_000,
};

const LOADED_SIZE_FACTOR = 10;

const FORK_RETIRE_BATCH = 200;

export interface PostgresDocumentRooms extends DocumentRooms<DrizzleDb> {
  close(): Promise<void>;
  /**
   * Ends the documents' loaded rooms, Live and forks, without saving: timers stop, unsaved
   * batches are dropped and the docs are freed. A purge calls it after its transaction commits
   * (a rollback leaves the rooms as they were); until then a save writes nothing for a purged
   * document (`writeRows`). It also deletes the Live rows of documents that never got a
   * `documents` row (an import that stopped wrote their first states ahead of their creates); a
   * document with a row keeps its rows here: its row's delete, or the purge, takes them.
   */
  end(documentIds: readonly DocumentId[]): Promise<void>;
  endRooms(rooms: readonly DocumentRoom[]): Promise<void>;
  retireEmptyForks(now?: Date): Promise<number>;
}

interface Loaded {
  readonly room: DocumentRoom;
  readonly name: string;
  readonly docs: RoomDocs;
  readonly writeKeys: WriteKeys;
  dirty: Set<DocKey>;
  // Moved only after the save's commit, to versions taken at its export.
  saved: Map<DocKey, DocVersion>;
  inheritsStructure: boolean;
  firstDirtyAt: number;
  saveTimer: ReturnType<typeof setTimeout> | null;
  settleSave: (() => void) | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  lastUsed: number;
  snapshotBytes: number;
  queue: Promise<void>;
  saving: number;
  unloading: Promise<void> | null;
}

type Row = { docKey: DocKey; snapshot: Uint8Array; frontiers: StoredFrontiers };
const snapshotsOf = (rows: readonly Row[]) =>
  new Map(rows.map(({ docKey, snapshot }) => [docKey, snapshot]));
type Written = { bytes: number; docs: number; stored: RoomVersion };
const NOTHING_WRITTEN: Written = { bytes: 0, docs: 0, stored: new Map() };
type ForkRoom = Extract<DocumentRoom, { kind: "fork" }>;

/**
 * Writes a fork's row, or sets what it says from a read of the fork now (`docs`, a draft copy):
 * whether it is pending and whether the writer typed in it.
 * Under the draft project's write key. Answers whether the pending flag changed: the draft's count moves.
 */
export async function markFork(tx: DrizzleDb, room: ForkRoom, docs: RoomDocs): Promise<boolean> {
  const changes = changedBlocks(docs);
  const pending = changes.length > 0;
  const [before] = await tx
    .select({ pending: documentForks.pending })
    .from(documentForks)
    .where(
      and(eq(documentForks.draftId, room.draftId), eq(documentForks.documentId, room.documentId)),
    );
  const state = {
    pending,
    writerWrote: pending && writerWrote(docs, changes),
    changeCount: changes.length,
  };
  await tx
    .insert(documentForks)
    .values({
      draftId: room.draftId,
      documentId: room.documentId,
      ...state,
      emptySince: pending ? null : new Date(),
    })
    .onConflictDoUpdate({
      target: [documentForks.draftId, documentForks.documentId],
      set: {
        ...state,
        checkedAt: sql`now()`,
        emptySince: pending ? null : sql`coalesce(${documentForks.emptySince}, now())`,
      },
    });
  return (before?.pending ?? false) !== pending;
}

function writerWrote(docs: RoomDocs, changes: readonly { blocks: readonly string[] }[]): boolean {
  const live = docs.live;
  const ahead = (doc: LoroDoc | undefined, base: LoroDoc | undefined) => {
    if (!doc) return false;
    const held = base ? docVersion(base) : new Map<string, number>();
    for (const [peer, counter] of docVersion(doc))
      if (!isServerPeer(peer as PeerId) && counter > (held.get(peer) ?? 0)) return true;
    return false;
  };
  if (ahead(docs.structure, live?.structure)) return true;
  return changes.some((change) =>
    change.blocks.some((id) => ahead(docs.textOf(id), live?.textOf(id))),
  );
}

export function createPostgresDocumentRooms(input: {
  db: Database;
  schema: Schema;
  eventSink: EventSink;
  schemaVersion: number;
  onSaved?(room: DocumentRoom): void;
  onDraftLinksChanged?(room: ForkRoom, refs: readonly string[]): void;
  collectAheadRefs?(
    docs: RoomDocs,
    changed: ReadonlySet<DocKey>,
  ):
    | ((
        room: DocumentRoom,
        owner: { projectId: string | null; userId: string | null },
      ) => Promise<void>)
    | undefined;
  onForkPendingChanged?(projectId: string, draftId: DraftId, inOriginList: boolean): Promise<void>;
  onForkDeleted?(room: ForkRoom): Promise<void>;
  bounds?: Partial<RoomBounds>;
}): PostgresDocumentRooms {
  const { db, schema, eventSink, schemaVersion } = input;
  const shape = shapeSchemaOf(schema);
  const bounds = { ...DEFAULT_ROOM_BOUNDS, ...input.bounds };
  const rooms = new Map<string, Loaded>();
  const loading = new Map<string, Promise<Loaded>>();
  const listeners = new Map<string, Set<(batch: RoomBatch) => void>>();
  const savedListeners = new Map<string, Set<(saved: Uint8Array) => void>>();
  let closed = false;

  async function readRows(tx: DrizzleDb, name: string, keys?: readonly DocKey[]): Promise<Row[]> {
    const where = keys
      ? and(eq(documentSnapshots.roomKey, name), inArray(documentSnapshots.docKey, [...keys]))
      : eq(documentSnapshots.roomKey, name);
    const rows = await tx
      .select({
        docKey: documentSnapshots.docKey,
        snapshot: documentSnapshots.snapshot,
        frontiers: documentSnapshots.frontiers,
      })
      .from(documentSnapshots)
      .where(where);
    return rows.map((row) => ({ ...row, docKey: row.docKey as DocKey }));
  }

  async function readFrontiers(tx: DrizzleDb, name: string) {
    const rows = await tx
      .select({ docKey: documentSnapshots.docKey, frontiers: documentSnapshots.frontiers })
      .from(documentSnapshots)
      .where(eq(documentSnapshots.roomKey, name));
    return rows.map((row) => ({ ...row, docKey: row.docKey as DocKey }));
  }

  async function build(
    tx: DrizzleDb,
    room: DocumentRoom,
    live: RoomDocs | null,
    peer: PeerID,
  ): Promise<RoomDocs> {
    const rows = await readRows(tx, loroRoomName(room));
    const docs = RoomDocs.load(shape, peer, snapshotsOf(rows), live);
    docs.forward();
    return docs;
  }

  function touch(loaded: Loaded) {
    loaded.lastUsed = Date.now();
    if (loaded.idleTimer) clearTimeout(loaded.idleTimer);
    loaded.idleTimer = null;
    if (subscribed(loaded.name)) return;
    loaded.idleTimer = runDetachedFromDrizzleTransaction(() =>
      setTimeout(() => {
        loaded.idleTimer = null;
        if (!subscribed(loaded.name)) void unloadRoom(loaded.room).catch(saveFailed(loaded));
      }, bounds.idleMs),
    );
    loaded.idleTimer.unref?.();
  }

  const subscribed = (name: string) => (listeners.get(name)?.size ?? 0) > 0;

  async function load(room: DocumentRoom): Promise<Loaded> {
    if (closed) throw new Error("Document rooms are closed");
    const name = loroRoomName(room);
    const existing = rooms.get(name);
    if (existing && !existing.unloading) {
      touch(existing);
      return existing;
    }
    const inFlight = loading.get(name);
    if (inFlight) return inFlight;
    const started = (async () => {
      if (existing?.unloading) await Promise.allSettled([existing.unloading]);
      const again = rooms.get(name);
      if (again && !again.unloading) return again;
      const live = room.kind === "fork" ? await load(liveRoomOf(room)) : null;
      const [rows, writeKeys] = await Promise.all([
        runOutsideDrizzleTransaction(() => readRows(db, name)),
        roomWriteKeys(room),
      ]);
      if (!namesOfWriteKeys(writeKeys).length) throw new Error(`No owner for room ${name}`);
      const docs = RoomDocs.load(shape, freshServerPeerId(), snapshotsOf(rows), live?.docs ?? null);
      const loaded: Loaded = {
        room,
        name,
        docs,
        writeKeys,
        saved: savedAtLoad(
          docs,
          rows.map((row) => row.docKey),
          live?.saved ?? null,
        ),
        inheritsStructure: live !== null && !rows.some((row) => row.docKey === STRUCTURE_KEY),
        dirty: new Set([
          ...docs.forward().changed,
          ...docs.mergeRetiredText().map(({ key }) => key),
        ]),
        firstDirtyAt: 0,
        saveTimer: null,
        settleSave: null,
        idleTimer: null,
        lastUsed: Date.now(),
        snapshotBytes: rows.reduce((sum, row) => sum + row.snapshot.byteLength, 0),
        queue: Promise.resolve(),
        saving: 0,
        unloading: null,
      };
      rooms.set(name, loaded);
      if (loaded.dirty.size > 0) schedule(loaded);
      touch(loaded);
      return loaded;
    })();
    loading.set(name, started);
    try {
      const loaded = await started;
      enforceBounds(loaded);
      return loaded;
    } finally {
      loading.delete(name);
    }
  }

  function enforceBounds(keep: Loaded) {
    const size = () =>
      [...rooms.values()].reduce((sum, r) => sum + r.snapshotBytes * LOADED_SIZE_FACTOR, 0);
    const over = () => rooms.size > bounds.maxRooms || size() > bounds.maxBytes;
    if (!over()) return;
    const candidates = [...rooms.values()]
      .filter((r) => r !== keep && !r.unloading && !(r.room.kind === "live" && isLiveOf(keep, r)))
      .sort(
        (a, b) =>
          Number(subscribed(a.name)) - Number(subscribed(b.name)) || a.lastUsed - b.lastUsed,
      );
    let estimate = size();
    let count = rooms.size;
    for (const victim of candidates) {
      if (count <= bounds.maxRooms && estimate <= bounds.maxBytes) break;
      count--;
      estimate -= victim.snapshotBytes * LOADED_SIZE_FACTOR;
      void runDetachedFromDrizzleTransaction(() => unloadRoom(victim.room)).catch(
        saveFailed(victim),
      );
    }
  }

  const isLiveOf = (fork: Loaded, live: Loaded) =>
    fork.room.kind === "fork" && fork.room.documentId === live.room.documentId;

  const forksOf = (documentId: string) =>
    [...rooms.values()].filter(
      (r) => r.room.kind === "fork" && r.room.documentId === documentId && !r.unloading,
    );

  function emitTo(room: DocumentRoom, batch: Uint8Array, origin: RoomOrigin) {
    for (const listener of listeners.get(loroRoomName(room)) ?? [])
      listener({ room, batch, origin });
  }

  function noteSaved(loaded: Loaded, stored: RoomVersion) {
    if (stored.has(STRUCTURE_KEY)) loaded.inheritsStructure = false;
    advance(loaded, stored);
  }

  function advance(loaded: Loaded, stored: RoomVersion) {
    const moved = advanceSaved(loaded.saved, stored);
    emitSaved(loaded.name, moved);
    const structure = moved.get(STRUCTURE_KEY);
    if (structure && loaded.room.kind === "live")
      for (const fork of forksOf(loaded.room.documentId))
        if (fork.inheritsStructure) advance(fork, new Map([[STRUCTURE_KEY, structure]]));
  }

  function emitSaved(name: string, saved: RoomVersion) {
    if (saved.size === 0) return;
    const encoded = encodeRoomVersion(saved);
    for (const listener of savedListeners.get(name) ?? []) listener(encoded);
  }

  function imported(
    loaded: Loaded,
    { changed, pending, restore }: Imported,
    batch: Uint8Array | null,
    origin: RoomOrigin,
    stored?: RoomVersion,
  ) {
    markDirty(loaded, changed);
    if (stored) {
      for (const key of loaded.dirty) {
        const version = stored.get(key);
        const doc = version && loaded.docs.doc(key);
        if (doc && docCovers(version, docVersion(doc))) loaded.dirty.delete(key);
      }
      if (loaded.dirty.size === 0) cancelSave(loaded);
    }
    if (changed.length === 0) {
      // Ops held for dependencies this copy lacks: another tab may hold them, so it gets the batch.
      if (pending && batch) emitTo(loaded.room, batch, origin);
      return;
    }
    if (batch) emitTo(loaded.room, batch, origin);
    if (restore.length) emitTo(loaded.room, encodeChanges(restore), "server:restore");
    if (loaded.room.kind === "live")
      for (const fork of forksOf(loaded.room.documentId))
        imported(fork, fork.docs.forward(), null, origin);
  }

  function importInto(loaded: Loaded, batch: Uint8Array, origin: RoomOrigin, stored?: RoomVersion) {
    const result = loaded.docs.importBatch(decodeEnvelope(batch));
    imported(loaded, result, batch, origin, stored);
    return result;
  }

  function markDirty(loaded: Loaded, keys: Iterable<DocKey>) {
    let any = false;
    for (const key of keys) {
      loaded.dirty.add(key);
      any = true;
    }
    if (any) schedule(loaded);
  }

  function schedule(loaded: Loaded) {
    if (!loaded.settleSave)
      void processDetachedWork.track(
        new Promise<void>((resolve) => {
          loaded.settleSave = resolve;
        }),
        `document room save ${loaded.name}`,
      );
    const now = Date.now();
    if (loaded.firstDirtyAt === 0) loaded.firstDirtyAt = now;
    if (loaded.saveTimer) clearTimeout(loaded.saveTimer);
    const at = Math.min(now + bounds.debounceMs, loaded.firstDirtyAt + bounds.maxDebounceMs);
    loaded.saveTimer = runDetachedFromDrizzleTransaction(() =>
      setTimeout(
        () => {
          loaded.saveTimer = null;
          void save(loaded, "debounce").catch(saveFailed(loaded));
        },
        Math.max(0, at - now),
      ),
    );
    loaded.saveTimer.unref?.();
  }

  function cancelSave(loaded: Loaded) {
    if (loaded.saveTimer) clearTimeout(loaded.saveTimer);
    loaded.saveTimer = null;
    loaded.firstDirtyAt = 0;
    settleIfIdle(loaded);
  }

  const saveFailed = (loaded: Loaded) => (cause: unknown) =>
    emitEvent(eventSink, {
      level: "error",
      source: "collab.rooms",
      name: "snapshot.save_failed",
      correlation: { documentId: loaded.room.documentId },
      payload: { room: loaded.name, error: String(cause) },
    });

  async function mergeStored(tx: DrizzleDb, name: string, docs: RoomDocs) {
    const lacking = (await readFrontiers(tx, name))
      .filter((row) => !holdsFrontiers(docs.doc(row.docKey), row.frontiers))
      .map((row) => row.docKey);
    if (lacking.length === 0) return null;
    const rows = await readRows(tx, name, lacking);
    const before = docs.version();
    const { changed } = docs.importBatch(snapshotsOf(rows));
    if (changed.length === 0) return null;
    const held: RoomVersion = new Map(
      rows.flatMap((row) => {
        const doc = docs.doc(row.docKey);
        return doc && sameFrontiers(storedFrontiers(doc), row.frontiers)
          ? [[row.docKey, docVersion(doc)]]
          : [];
      }),
    );
    return { changed, delta: encodeEnvelope(docs.exportSince(before)), held };
  }

  async function draftLinkDelta(
    tx: DrizzleDb,
    room: ForkRoom,
    docs: RoomDocs,
    keys: ReadonlySet<DocKey>,
  ) {
    const name = loroRoomName(room);
    const liveName = loroRoomName(liveRoomOf(room));
    const previous = new Map<BlockId, { node: string; key: TextDocKey }>();
    const current = new Map<BlockId, string>();

    if (keys.has(STRUCTURE_KEY)) {
      const [liveRows, forkRows] = await Promise.all([
        readRows(tx, liveName, [STRUCTURE_KEY]),
        readRows(tx, name, [STRUCTURE_KEY]),
      ]);
      const live = RoomDocs.load(shape, freshServerPeerId(), snapshotsOf(liveRows));
      let before: RoomDocs | undefined;
      try {
        before = RoomDocs.load(shape, freshServerPeerId(), snapshotsOf(forkRows), live);
        before.forward();
        const old = new StructureView(before);
        const next = new StructureView(docs);
        for (const id of old.shown) {
          const node = old.node(id);
          if (!node) continue;
          if (
            !next.shown.has(id) ||
            next.node(id) !== node ||
            before.textKey(id) !== docs.textKey(id) ||
            keys.has(docs.shownTextKey(id))
          )
            previous.set(id, { node, key: before.textKey(id) });
        }
        for (const id of next.shown) {
          const node = next.node(id);
          if (node && (!old.shown.has(id) || previous.has(id))) current.set(id, node);
        }
      } finally {
        before?.free();
        live.free();
      }
    } else {
      const structure = structureValues(docs);
      for (const key of keys) {
        if (key === STRUCTURE_KEY) continue;
        const id = blockOfText(key);
        if (docs.shownTextKey(id) !== key) continue;
        const node = structure.value("node", id);
        if (typeof node !== "string") continue;
        previous.set(id, { node, key });
        current.set(id, node);
      }
    }

    const linkRefs = (id: BlockId, node: string, text: LoroDoc | undefined) => {
      const rule = shape.node(node);
      if (!text || !rule?.textblock || !rule.allowsMark("link")) return [];
      const block = nodeOf(schema, {
        kind: "text",
        id,
        node,
        attrs: {},
        inline: readInline(text, rule, shape),
      });
      return walkLinkOccurrences([block]).flatMap(({ kind, attrs }) =>
        kind === "link" && attrs.ref ? [attrs.ref] : [],
      );
    };
    const oldTexts = [...previous].filter(([, { node }]) => shape.node(node)?.allowsMark("link"));
    const [saved, live] = await Promise.all([
      oldTexts.length
        ? readRows(
            tx,
            name,
            oldTexts.map(([, { key }]) => key),
          ).then(snapshotsOf)
        : new Map<DocKey, Uint8Array>(),
      keys.has(STRUCTURE_KEY) && oldTexts.length
        ? readRows(
            tx,
            liveName,
            oldTexts.map(([id]) => baseTextKey(id)),
          ).then(snapshotsOf)
        : new Map<DocKey, Uint8Array>(),
    ]);
    const old = new Set<string>();
    for (const [id, { node, key }] of oldTexts) {
      const forkText = saved.get(key);
      const liveText = live.get(baseTextKey(id));
      const snapshot = forkText ?? liveText;
      const text = snapshot && LoroDoc.fromSnapshot(snapshot);
      try {
        if (text && forkText && liveText) text.import(liveText);
        const inherited = keys.has(STRUCTURE_KEY) ? undefined : docs.live?.textOf(id);
        for (const ref of linkRefs(id, node, text ?? inherited)) old.add(ref);
      } finally {
        text?.free();
      }
    }
    return changedLinkRefs(
      old,
      [...current].flatMap(([id, node]) => linkRefs(id, node, docs.textOf(id))),
    );
  }

  async function writeRows(
    tx: DrizzleDb,
    room: DocumentRoom,
    docs: RoomDocs,
    keys: Iterable<DocKey>,
    browserChanges?: ReadonlySet<DocKey>,
  ) {
    const [row] = await tx
      .select({
        purgedAt: documents.contentPurgedAt,
        projectId: documents.projectId,
        userId: documents.userId,
      })
      .from(documents)
      .where(eq(documents.id, room.documentId));
    if (row?.purgedAt) return NOTHING_WRITTEN;
    if (row) requireWriteKeys(keysForOwner(row));
    let draftProjectId: string | undefined;
    if (room.kind === "fork") {
      const [draft] = await tx
        .select({ projectId: drafts.projectId })
        .from(drafts)
        .where(eq(drafts.id, room.draftId))
        .for("key share");
      if (!draft || !row) return NOTHING_WRITTEN;
      draftProjectId = draft.projectId;
    }
    const rows = [...keys].flatMap((docKey) => {
      const doc = docs.doc(docKey);
      return doc ? [{ roomKey: loroRoomName(room), docKey, doc }] : [];
    });
    if (rows.length === 0) return NOTHING_WRITTEN;
    const register = row && browserChanges?.size && input.collectAheadRefs?.(docs, browserChanges);
    if (room.kind === "fork" && input.onDraftLinksChanged) {
      const links = await draftLinkDelta(tx, room, docs, new Set(rows.map(({ docKey }) => docKey)));
      if (links.length) runAfterDrizzleCommit(() => input.onDraftLinksChanged?.(room, links));
    }
    const { bytes, stored } = await writeSnapshots(tx, rows);
    if (register) await register(room, row);
    if (room.kind === "fork" && draftProjectId && (await markFork(tx, room, docs)))
      await input.onForkPendingChanged?.(
        draftProjectId,
        room.draftId,
        row?.projectId === draftProjectId,
      );
    await tx
      .update(documents)
      .set({
        schemaVersion: sql`greatest(${documents.schemaVersion}, ${schemaVersion})`,
        ...(room.kind === "live" ? { contentSeq: sql`${documents.contentSeq} + 1` } : {}),
      })
      .where(eq(documents.id, room.documentId));
    runAfterDrizzleCommit(() => input.onSaved?.(room));
    return { bytes, docs: rows.length, stored };
  }

  async function roomWriteKeys(room: DocumentRoom) {
    return documentWriteKeys(db, room.documentId);
  }

  async function save(loaded: Loaded, reason: string): Promise<void> {
    assertNoNestedWrite("room.save");
    loaded.saving++;
    const run = loaded.queue.then(() => saveUnlessIdle(loaded, reason));
    loaded.queue = Promise.allSettled([run]).then(() => {
      loaded.saving--;
      settleIfIdle(loaded);
    });
    return run;
  }

  function settleIfIdle(loaded: Loaded) {
    if (loaded.saving > 0 || loaded.saveTimer || (loaded.dirty.size > 0 && !loaded.docs.isFreed))
      return;
    loaded.settleSave?.();
    loaded.settleSave = null;
  }

  async function saveUnlessIdle(loaded: Loaded, reason: string) {
    if (loaded.docs.isFreed) return;
    if (reason === "debounce" && loaded.dirty.size === 0) return;
    const { writeKeys } = loaded;
    cancelSave(loaded);
    const started = performance.now();
    let keys = new Set<DocKey>();
    let merged = false;
    let held: RoomVersion = new Map();
    let written: Written = NOTHING_WRITTEN;
    try {
      await runOutsideDrizzleTransaction(() =>
        runInDrizzleTransaction(
          db,
          { label: "room.save", writeKeys, retryMissingWriteKeys: true },
          async () => {
            const tx = currentDrizzleDb(db);
            if (loaded.docs.isFreed) return;
            const merge = await mergeStored(tx, loaded.name, loaded.docs);
            if (merge) {
              merged = true;
              held = merge.held;
              // What the merge brings reaches the room's sockets and forks like any batch: a tab
              // rejoining resends only what the room lacks, so nobody else would ever get it.
              const result = { changed: merge.changed, pending: false, restore: [] };
              imported(loaded, result, merge.delta, "server:merge", merge.held);
            }
            // Taken here, after the merge and right before the export, so a batch landing during
            // the awaits above is in this save and one landing after it stays dirty for the next.
            keys = loaded.dirty;
            loaded.dirty = new Set();
            cancelSave(loaded);
            const saving = keys;
            deferUntilDrizzleRollback(() => {
              for (const key of saving) loaded.dirty.add(key);
            });
            written = await writeRows(tx, loaded.room, loaded.docs, keys, keys);
          },
        ),
      );
    } catch (cause) {
      if (loaded.dirty.size > 0) schedule(loaded);
      throw cause;
    }
    if (written.docs === 0 && !merged) return;
    noteSaved(loaded, held);
    noteSaved(loaded, written.stored);
    loaded.snapshotBytes = Math.max(loaded.snapshotBytes, written.bytes);
    emitEvent(eventSink, {
      level: "info",
      source: "collab.rooms",
      name: "snapshot.saved",
      correlation: { documentId: loaded.room.documentId },
      payload: {
        room: loaded.room.kind,
        reason,
        bytes: written.bytes,
        docs: written.docs,
        merged,
        ms: Math.round(performance.now() - started),
      },
    });
  }

  function unloadRoom(room: DocumentRoom): Promise<void> {
    const loaded = rooms.get(loroRoomName(room));
    if (!loaded) return Promise.resolve();
    if (loaded.unloading) return loaded.unloading;
    const run = (async () => {
      if (room.kind === "live")
        await Promise.all(forksOf(room.documentId).map((fork) => unloadRoom(fork.room)));
      if (loaded.idleTimer) clearTimeout(loaded.idleTimer);
      // A batch can land while a save awaits the database: save until none is left, then free in
      // the same tick, so nothing imported is ever freed unsaved.
      await loaded.queue;
      while (loaded.dirty.size > 0) await save(loaded, "unload");
      cancelSave(loaded);
      if (rooms.get(loaded.name) === loaded) rooms.delete(loaded.name);
      loaded.docs.free();
      if (room.kind === "live" && loaded.snapshotBytes > bounds.compactBytes)
        await compact(room, loaded.writeKeys).catch((cause) =>
          emitEvent(eventSink, {
            level: "error",
            source: "collab.rooms",
            name: "history.compact_failed",
            correlation: { documentId: room.documentId },
            payload: { room: loaded.name, error: String(cause) },
          }),
        );
    })();
    loaded.unloading = run;
    run.catch(() => {
      if (!loaded.docs.isFreed) loaded.unloading = null;
    });
    return run;
  }

  async function compact(live: DocumentRoom & { kind: "live" }, writeKeys: WriteKeys) {
    const name = loroRoomName(live);
    const result = await runOutsideDrizzleTransaction(() =>
      runInDrizzleTransaction(db, { label: "room.compact", writeKeys }, async () => {
        const tx = currentDrizzleDb(db);
        const [size] = await tx
          .select({
            bytes: sql<number>`coalesce(sum(octet_length(${documentSnapshots.snapshot})), 0)::bigint`,
          })
          .from(documentSnapshots)
          .where(eq(documentSnapshots.roomKey, name));
        const before = Number(size?.bytes ?? 0);
        if (before <= bounds.compactBytes) return null;
        const ripe = await tx
          .select({ docKey: documentSnapshots.docKey, mark: documentSnapshots.historyMark })
          .from(documentSnapshots)
          .where(
            and(
              eq(documentSnapshots.roomKey, name),
              lte(documentSnapshots.historyMarkAt, new Date(Date.now() - bounds.historyMs)),
            ),
          );
        if (ripe.length === 0) return null;
        const marks = new Map(ripe.map((row) => [row.docKey as DocKey, row.mark]));
        const liveDocs = await build(tx, live, null, freshServerPeerId());
        let after = before;
        let cut = 0;
        let forksCut = 0;
        try {
          const forks = await tx
            .select({ draftId: documentForks.draftId })
            .from(documentForks)
            .where(eq(documentForks.documentId, live.documentId));
          // A fork can still Apply, Undo, or accept offline ops even when Live covers every
          // saved op. Keep the whole paragraph's text history at its existing cutoff while
          // any fork owns part of that history. Structure never merges back into Live.
          const held = new Set<DocKey>();
          for (const { draftId } of forks) {
            const fork = { kind: "fork", draftId, documentId: live.documentId } as const;
            const forkName = loroRoomName(fork);
            const stored = await readFrontiers(tx, forkName);
            for (const { docKey } of stored)
              if (docKey !== STRUCTURE_KEY) held.add(liveDocs.textKey(blockOfText(docKey)));
            const mark = marks.get(STRUCTURE_KEY);
            if (!mark || !stored.some(({ docKey }) => docKey === STRUCTURE_KEY)) continue;
            const docs = await build(tx, fork, liveDocs, freshServerPeerId());
            try {
              const saved = await cutRow(tx, forkName, STRUCTURE_KEY, docs.structure, mark);
              if (saved > 0) forksCut++;
            } finally {
              docs.free();
            }
          }
          for (const [docKey, mark] of marks) {
            if (held.has(docKey)) {
              await tx
                .update(documentSnapshots)
                .set({ historyMarkAt: sql`now()` })
                .where(
                  and(eq(documentSnapshots.roomKey, name), eq(documentSnapshots.docKey, docKey)),
                );
              continue;
            }
            const saved = await cutRow(tx, name, docKey, liveDocs.doc(docKey), mark);
            after -= saved;
            if (saved > 0) cut++;
          }
        } finally {
          liveDocs.free();
        }
        return { before, after, docs: cut, forkDocs: forksCut };
      }),
    );
    if (!result || result.docs + result.forkDocs === 0) return;
    emitEvent(eventSink, {
      level: "info",
      source: "collab.rooms",
      name: "history.compacted",
      correlation: { documentId: live.documentId },
      payload: {
        bytesBefore: result.before,
        bytesAfter: result.after,
        docs: result.docs,
        forkDocs: result.forkDocs,
      },
    });
  }

  /**
   * Rewrites one row as `doc` cut at `mark`, and moves the mark to where the doc stands now, so
   * the next compaction cuts there. Returns the bytes the row lost: 0 for no cut (no mark, or one
   * the doc lacks), and 0 where the cut would not shrink the row (a doc little changed since its
   * mark), which keeps its history. Either way the row holds the doc as it is now: a fork's doc was
   * forwarded to Live before its cut, and a row left behind Live's cut could never forward again.
   */
  async function cutRow(
    tx: DrizzleDb,
    roomKey: string,
    docKey: DocKey,
    doc: LoroDoc | undefined,
    mark: StoredFrontiers | undefined,
  ): Promise<number> {
    if (!doc || !mark || mark.length === 0 || !holdsFrontiers(doc, mark)) return 0;
    const shallow = doc.export({ mode: "shallow-snapshot", frontiers: loroFrontiers(mark) });
    const full = doc.export({ mode: "snapshot" });
    const [row] = await tx
      .select({ bytes: sql<number>`octet_length(${documentSnapshots.snapshot})` })
      .from(documentSnapshots)
      .where(and(eq(documentSnapshots.roomKey, roomKey), eq(documentSnapshots.docKey, docKey)));
    const stored = Number(row?.bytes ?? 0);
    const now = storedFrontiers(doc);
    const shrinks = shallow.byteLength < full.byteLength && shallow.byteLength < stored;
    const written = shrinks ? shallow : full;
    await tx
      .update(documentSnapshots)
      .set({
        snapshot: Buffer.from(written.buffer, written.byteOffset, written.byteLength),
        frontiers: now,
        historyMark: now,
        historyMarkAt: sql`now()`,
      })
      .where(and(eq(documentSnapshots.roomKey, roomKey), eq(documentSnapshots.docKey, docKey)));
    return shrinks ? stored - shallow.byteLength : 0;
  }

  async function endLoaded(match: (room: DocumentRoom) => boolean) {
    // A load in flight would register its room after this one ended.
    await Promise.allSettled([...loading.values()]);
    const victims = [...rooms.values()]
      .filter((r) => match(r.room))
      .sort((a, b) => Number(b.room.kind === "fork") - Number(a.room.kind === "fork"));
    for (const loaded of victims) {
      if (loaded.idleTimer) clearTimeout(loaded.idleTimer);
      loaded.idleTimer = null;
      loaded.dirty = new Set();
      cancelSave(loaded);
      if (rooms.get(loaded.name) === loaded) rooms.delete(loaded.name);
      // A save already running finishes with the docs it started on.
      await loaded.queue;
      loaded.docs.free();
      settleIfIdle(loaded);
    }
  }

  async function copyInTransaction(
    tx: DrizzleDb,
    room: DocumentRoom,
    peer: PeerID,
  ): Promise<RoomDocs> {
    const loaded = rooms.get(loroRoomName(room));
    if (loaded && !loaded.unloading) {
      touch(loaded);
      const copy = loaded.docs.fork(peer);
      try {
        await mergeIntoCopy(tx, room, copy);
      } catch (cause) {
        copy.free();
        throw cause;
      }
      return copy;
    }
    if (room.kind === "live") return build(tx, room, null, peer);
    const live = await copyInTransaction(tx, liveRoomOf(room), freshServerPeerId());
    try {
      const docs = await build(tx, room, live, peer);
      // A copy owns the Live copy it reads through; `fork` makes one that does.
      const copy = docs.fork(peer);
      docs.free();
      return copy;
    } finally {
      live.free();
    }
  }

  async function mergeIntoCopy(tx: DrizzleDb, room: DocumentRoom, copy: RoomDocs) {
    if (copy.live) {
      await mergeStored(tx, loroRoomName(liveRoomOf(room)), copy.live);
      copy.forward();
    }
    await mergeStored(tx, loroRoomName(room), copy);
  }

  return {
    async read(room, options) {
      const peer = options?.peer ?? freshServerPeerId();
      if (isInDrizzleTransaction()) return copyInTransaction(currentDrizzleDb(db), room, peer);
      return (await load(room)).docs.fork(peer);
    },

    async sync(room, version) {
      const loaded = await load(room);
      const update = loaded.docs.exportSince(decodeRoomVersion(version));
      return {
        version: encodeRoomVersion(loaded.docs.version()),
        update: update.size > 0 ? encodeEnvelope(update) : null,
        saved: encodeRoomVersion(loaded.saved),
      };
    },

    async write(room, batch, origin) {
      const { pending } = importInto(await load(room), batch, origin);
      return { pending };
    },

    async commit(_given, room, batch, origin) {
      if (!isInDrizzleTransaction()) throw new Error("room.commit requires a transaction");
      const tx = currentDrizzleDb(db);
      const entries = decodeEnvelope(batch);
      const copy = await copyInTransaction(tx, room, freshServerPeerId());
      let restore: Uint8Array | null = null;
      let written: Written;
      try {
        const result = copy.importBatch(entries);
        if (result.restore.length) restore = encodeChanges(result.restore);
        const dirty = rooms.get(loroRoomName(room))?.dirty;
        const savedBrowserChanges = dirty?.size
          ? new Set(result.changed.filter((key) => dirty.has(key)))
          : undefined;
        written = await writeRows(tx, room, copy, result.changed, savedBrowserChanges);
      } finally {
        copy.free();
      }
      const land = () => {
        const loaded = rooms.get(loroRoomName(room));
        if (loaded && !loaded.unloading) {
          importInto(loaded, batch, origin, written.stored);
          return noteSaved(loaded, written.stored);
        }
        emitTo(room, batch, origin);
        if (restore) emitTo(room, restore, "server:restore");
        emitSaved(loroRoomName(room), written.stored);
      };
      runAfterDrizzleCommit(land);
    },

    async seed(_given, room, snapshots) {
      if (!isInDrizzleTransaction()) throw new Error("room.seed requires a transaction");
      const tx = currentDrizzleDb(db);
      const entries = decodeEnvelope(snapshots);
      const name = loroRoomName(room);
      const docs = RoomDocs.load(shape, freshServerPeerId(), entries);
      let written: Written;
      try {
        written = await writeRows(tx, room, docs, entries.keys());
      } finally {
        docs.free();
      }
      const land = () => {
        const loaded = rooms.get(name);
        if (!loaded || loaded.unloading) {
          emitTo(room, snapshots, "server:seed");
          return emitSaved(name, written.stored);
        }
        importInto(loaded, snapshots, "server:seed", written.stored);
        noteSaved(loaded, written.stored);
      };
      runAfterDrizzleCommit(land);
    },

    subscribe(room, listener) {
      const name = loroRoomName(room);
      let set = listeners.get(name);
      if (!set) {
        set = new Set();
        listeners.set(name, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(name);
        const loaded = rooms.get(name);
        if (loaded) touch(loaded);
      };
    },

    subscribeSaved(room, listener) {
      const name = loroRoomName(room);
      let set = savedListeners.get(name);
      if (!set) {
        set = new Set();
        savedListeners.set(name, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) savedListeners.delete(name);
      };
    },

    // A save opens its own keyed transaction. Flush before the caller's transaction or after commit.
    async flush(room) {
      const loaded = rooms.get(loroRoomName(room));
      if (loaded && !loaded.docs.isFreed) await save(loaded, "flush");
    },

    unload: unloadRoom,

    loaded: () => [...rooms.keys()],

    async end(documentIds) {
      if (documentIds.length === 0) return;
      const ending = new Set<string>(documentIds);
      await endLoaded((room) => ending.has(room.documentId));
      await currentDrizzleDb(db).execute(sql`
        delete from document_snapshots s
        where s.room_key in (${sql.join(
          documentIds.map((id) => sql`${`live:${id}`}`),
          sql`, `,
        )})
          and not exists (select 1 from documents d where 'live:' || d.id::text = s.room_key)`);
    },

    async endRooms(ended) {
      const names = new Set(ended.map(loroRoomName));
      if (names.size > 0) await endLoaded((room) => names.has(loroRoomName(room)));
    },

    async retireEmptyForks(now = new Date()) {
      const cutoff = deletionPurgeCutoff(now);
      const due = await runOutsideDrizzleTransaction(() =>
        db
          .select({
            draftId: documentForks.draftId,
            documentId: documentForks.documentId,
            projectId: drafts.projectId,
          })
          .from(documentForks)
          .innerJoin(drafts, eq(drafts.id, documentForks.draftId))
          .where(or(lte(documentForks.checkedAt, cutoff), lte(documentForks.emptySince, cutoff)))
          .orderBy(documentForks.checkedAt)
          .limit(FORK_RETIRE_BATCH),
      );
      let retired = 0;
      for (const { draftId, documentId, projectId } of due) {
        const room: ForkRoom = { kind: "fork", draftId, documentId };
        if (rooms.has(loroRoomName(room))) continue;
        const writeKeys = await roomWriteKeys(room);
        const gone = await runOutsideDrizzleTransaction(() =>
          runInDrizzleTransaction(db, { label: "room.retire_empty_fork", writeKeys }, async () => {
            const tx = currentDrizzleDb(db);
            const [fork] = await tx
              .select({ draftId: documentForks.draftId })
              .from(documentForks)
              .where(
                and(eq(documentForks.draftId, draftId), eq(documentForks.documentId, documentId)),
              );
            if (!fork || rooms.has(loroRoomName(room))) return false;
            const docs = await copyInTransaction(tx, room, freshServerPeerId());
            try {
              if (await markFork(tx, room, docs))
                await input.onForkPendingChanged?.(
                  projectId,
                  draftId,
                  writeKeys.projects?.includes(projectId) === true,
                );
            } finally {
              docs.free();
            }
            const deleted = await tx
              .delete(documentForks)
              .where(
                and(
                  eq(documentForks.draftId, draftId),
                  eq(documentForks.documentId, documentId),
                  lte(documentForks.emptySince, cutoff),
                ),
              )
              .returning({ draftId: documentForks.draftId });
            if (deleted.length === 0) return false;
            await input.onForkDeleted?.(room);
            return true;
          }),
        );
        if (gone) retired++;
      }
      return retired;
    },

    async close() {
      closed = true;
      await Promise.allSettled([...loading.values()]);
      const live = [...rooms.values()].filter((r) => r.room.kind === "live");
      await Promise.all(live.map((r) => unloadRoom(r.room)));
      await Promise.all([...rooms.values()].map((r) => unloadRoom(r.room)));
    },
  };
}
