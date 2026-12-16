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
  documentEditParts,
  documentEdits,
  documentForks,
  documentSnapshots,
  documents,
  drafts,
  type StoredFrontiers,
} from "@meridian/database/schema";
import {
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
  holdsEdit,
  type Imported,
  isServerPeer,
  type PeerId,
  RoomDocs,
  type RoomVersion,
  STRUCTURE_KEY,
  type StoredEdit,
} from "@meridian/document-model";
import {
  advanceSaved,
  type DocumentRooms,
  type RoomBatch,
  type RoomOrigin,
  savedAtLoad,
} from "@meridian/document-model/rooms";
import { shapeSchemaOf } from "@meridian/loro-prosemirror";
import {
  type CollabSchemaVersion,
  cmpMajorMinor,
  packCollabSchemaVersion,
  unpackCollabSchemaVersion,
} from "@meridian/prosemirror-schema";
import { and, eq, inArray, isNotNull, lte, or, sql } from "drizzle-orm";
import type { LoroDoc, PeerID } from "loro-crdt";
import type { Schema } from "prosemirror-model";
import { chunks } from "../../../shared/chunks.js";
import { processDetachedWork } from "../../../shared/detached-work.js";
import {
  holdsFrontiers,
  loroFrontiers,
  sameFrontiers,
  storedFrontiers,
  writeSnapshots,
} from "../../../shared/document-snapshots.js";
import {
  currentDrizzleDb,
  currentWriteKeys,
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
import {
  reconcileOwnedInline,
  snapshotOwnedInline,
  upgradeRoomDocsInternalLinks,
} from "./upgrade-internal-links.js";

const REFERENCE_ATOM_VERSION: CollabSchemaVersion = { major: 4, minor: 2, patch: 0 };
const PACKED_REFERENCE_ATOM_VERSION = packCollabSchemaVersion(REFERENCE_ATOM_VERSION);

function needsInternalLinkUpgrade(packedVersion: number): boolean {
  const version = unpackCollabSchemaVersion(packedVersion);
  return (
    version.major === REFERENCE_ATOM_VERSION.major &&
    cmpMajorMinor(version, REFERENCE_ATOM_VERSION) < 0
  );
}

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
const SNAPSHOT_READ_BATCH = 1_000;

export interface PostgresDocumentRooms extends DocumentRooms<DrizzleDb> {
  close(): Promise<void>;
  hasBufferedWrites(room: DocumentRoom): boolean;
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
  /**
   * Upgrades a document's Live and fork text docs from legacy internal `link` marks
   * to `reference` inline atoms when its stored schema stamp is below 4.2, then stamps 4.2.
   * Serialized under the document's write key; no-op when already at or above 4.2.
   */
  ensureUpgraded(documentId: DocumentId): Promise<CollabSchemaVersion | null>;
}

interface Loaded {
  readonly room: DocumentRoom;
  readonly name: string;
  readonly docs: RoomDocs;
  readonly writeKeys: WriteKeys;
  readonly live: Loaded | null;
  readonly forks: Set<Loaded>;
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
  holds: number;
  onReleased: (() => void)[];
  unloading: Promise<void> | null;
}

interface InFlightLoad {
  readonly promise: Promise<Loaded>;
  addWaiter(): void;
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
  const loading = new Map<string, InFlightLoad>();
  const upgrading = new Map<DocumentId, Promise<CollabSchemaVersion | null>>();
  const listeners = new Map<string, Set<(batch: RoomBatch) => void>>();
  const savedListeners = new Map<string, Set<(saved: Uint8Array) => void>>();
  let closed = false;

  async function readRowsMany(
    tx: DrizzleDb,
    names: readonly string[],
  ): Promise<Map<string, Row[]>> {
    const byRoom = new Map<string, Row[]>();
    if (names.length === 0) return byRoom;
    const rows = await tx
      .select({
        roomKey: documentSnapshots.roomKey,
        docKey: documentSnapshots.docKey,
        snapshot: documentSnapshots.snapshot,
        frontiers: documentSnapshots.frontiers,
      })
      .from(documentSnapshots)
      .where(inArray(documentSnapshots.roomKey, [...names]));
    for (const row of rows) {
      const list = byRoom.get(row.roomKey);
      const item: Row = {
        docKey: row.docKey as DocKey,
        snapshot: row.snapshot,
        frontiers: row.frontiers,
      };
      if (list) list.push(item);
      else byRoom.set(row.roomKey, [item]);
    }
    return byRoom;
  }

  async function readRows(tx: DrizzleDb, name: string, keys?: readonly DocKey[]): Promise<Row[]> {
    if (!keys) return (await readRowsMany(tx, [name])).get(name) ?? [];
    if (keys.length === 0) return [];
    const out: Row[] = [];
    for (const chunk of chunks(keys, SNAPSHOT_READ_BATCH)) {
      const rows = await tx
        .select({
          docKey: documentSnapshots.docKey,
          snapshot: documentSnapshots.snapshot,
          frontiers: documentSnapshots.frontiers,
        })
        .from(documentSnapshots)
        .where(and(eq(documentSnapshots.roomKey, name), inArray(documentSnapshots.docKey, chunk)));
      for (const row of rows) out.push({ ...row, docKey: row.docKey as DocKey });
    }
    return out;
  }

  async function readFrontiers(tx: DrizzleDb, name: string) {
    const rows = await tx
      .select({ docKey: documentSnapshots.docKey, frontiers: documentSnapshots.frontiers })
      .from(documentSnapshots)
      .where(eq(documentSnapshots.roomKey, name));
    return rows.map((row) => ({ ...row, docKey: row.docKey as DocKey }));
  }

  function buildFromRows(rows: readonly Row[], live: RoomDocs | null, peer: PeerID): RoomDocs {
    const docs = RoomDocs.load(shape, peer, snapshotsOf(rows), live);
    docs.forward();
    return docs;
  }

  async function build(
    tx: DrizzleDb,
    room: DocumentRoom,
    live: RoomDocs | null,
    peer: PeerID,
  ): Promise<RoomDocs> {
    return buildFromRows(await readRows(tx, loroRoomName(room)), live, peer);
  }

  const subscribed = (name: string) => (listeners.get(name)?.size ?? 0) > 0;

  function isHeld(loaded: Loaded): boolean {
    if (loaded.holds > 0) return true;
    for (const fork of loaded.forks) if (fork.holds > 0) return true;
    return false;
  }

  function isActive(loaded: Loaded): boolean {
    if (subscribed(loaded.name)) return true;
    for (const fork of loaded.forks) if (!fork.unloading && subscribed(fork.name)) return true;
    return false;
  }

  const isPinned = (loaded: Loaded) => isHeld(loaded) || isActive(loaded);

  function touch(loaded: Loaded) {
    loaded.lastUsed = Date.now();
    if (loaded.idleTimer) clearTimeout(loaded.idleTimer);
    loaded.idleTimer = null;
    if (!isPinned(loaded)) {
      loaded.idleTimer = runDetachedFromDrizzleTransaction(() =>
        setTimeout(() => {
          loaded.idleTimer = null;
          if (!isPinned(loaded)) void unloadRoom(loaded.room).catch(saveFailed(loaded));
        }, bounds.idleMs),
      );
      loaded.idleTimer.unref?.();
    }
    if (loaded.live && !loaded.live.unloading) touch(loaded.live);
  }

  function waitReleased(loaded: Loaded): Promise<void> {
    if (loaded.holds === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      loaded.onReleased.push(resolve);
    });
  }

  function release(loaded: Loaded) {
    loaded.holds--;
    if (loaded.holds > 0) return;
    for (const wake of loaded.onReleased.splice(0)) wake();
    if (!loaded.unloading && !loaded.docs.isFreed) {
      touch(loaded);
      enforceBounds();
    }
  }

  async function upgradeDocumentInTx(
    tx: DrizzleDb,
    documentId: DocumentId,
  ): Promise<CollabSchemaVersion | null> {
    const [docRow] = await tx
      .select({
        schemaVersion: documents.schemaVersion,
        purgedAt: documents.contentPurgedAt,
        projectId: documents.projectId,
        userId: documents.userId,
      })
      .from(documents)
      .where(eq(documents.id, documentId));
    if (!docRow) return null;
    if (docRow.purgedAt || !needsInternalLinkUpgrade(docRow.schemaVersion)) {
      return unpackCollabSchemaVersion(docRow.schemaVersion);
    }
    requireWriteKeys(keysForOwner(docRow));

    const liveRoom: DocumentRoom = { kind: "live", documentId };
    const liveName = loroRoomName(liveRoom);
    const liveRows = await readRows(tx, liveName);
    const liveDocs = RoomDocs.load(shape, freshServerPeerId(), snapshotsOf(liveRows), null);
    const loadedForks: Array<{
      forkName: string;
      forkDocs: RoomDocs;
      changed: Set<DocKey>;
      desired: ReturnType<typeof snapshotOwnedInline>;
    }> = [];
    try {
      const forks = await tx
        .select({ draftId: documentForks.draftId })
        .from(documentForks)
        .where(eq(documentForks.documentId, documentId));

      // Upgrade each fork's owned text docs BEFORE Live's upgrade so forwarding Live's
      // new sentinels later cannot duplicate pills or resurrect links the fork deleted.
      for (const { draftId } of forks) {
        const forkRoom: ForkRoom = { kind: "fork", draftId, documentId };
        const forkName = loroRoomName(forkRoom);
        const forkRows = await readRows(tx, forkName);
        if (!forkRows.some((row) => row.docKey !== STRUCTURE_KEY)) continue;
        const forkDocs = RoomDocs.load(shape, freshServerPeerId(), snapshotsOf(forkRows), liveDocs);
        forkDocs.forward();
        const changed = new Set(upgradeRoomDocsInternalLinks(forkDocs));
        const desired = snapshotOwnedInline(forkDocs);
        loadedForks.push({ forkName, forkDocs, changed, desired });
      }

      const changedLive = upgradeRoomDocsInternalLinks(liveDocs);
      if (changedLive.length > 0) {
        const rowsToWrite = changedLive.flatMap((docKey) => {
          const doc = liveDocs.doc(docKey);
          return doc ? [{ roomKey: liveName, docKey, doc }] : [];
        });
        if (rowsToWrite.length > 0) await writeSnapshots(tx, rowsToWrite);
      }

      for (const { forkName, forkDocs, changed, desired } of loadedForks) {
        if (changedLive.length > 0) {
          for (const key of forkDocs.forward().changed) {
            if (key !== STRUCTURE_KEY) changed.add(key);
          }
          for (const key of reconcileOwnedInline(forkDocs, desired)) {
            changed.add(key);
          }
        }
        if (changed.size > 0) {
          const rowsToWrite = [...changed].flatMap((docKey) => {
            const doc = forkDocs.doc(docKey);
            return doc ? [{ roomKey: forkName, docKey, doc }] : [];
          });
          if (rowsToWrite.length > 0) await writeSnapshots(tx, rowsToWrite);
        }
      }
    } finally {
      for (const { forkDocs } of loadedForks) forkDocs.free();
      liveDocs.free();
    }

    await tx
      .update(documents)
      .set({
        schemaVersion: sql`greatest(${documents.schemaVersion}, ${PACKED_REFERENCE_ATOM_VERSION})`,
      })
      .where(eq(documents.id, documentId));
    return REFERENCE_ATOM_VERSION;
  }

  async function ensureUpgraded(documentId: DocumentId): Promise<CollabSchemaVersion | null> {
    const inFlight = upgrading.get(documentId);
    if (inFlight) return inFlight;
    const [row] = await runOutsideDrizzleTransaction(() =>
      db
        .select({
          schemaVersion: documents.schemaVersion,
          purgedAt: documents.contentPurgedAt,
        })
        .from(documents)
        .where(eq(documents.id, documentId)),
    );
    if (!row) return null;
    if (row.purgedAt || !needsInternalLinkUpgrade(row.schemaVersion)) {
      return unpackCollabSchemaVersion(row.schemaVersion);
    }
    const run = (async () => {
      const writeKeys = await documentWriteKeys(db, documentId);
      if (!namesOfWriteKeys(writeKeys).length) {
        return unpackCollabSchemaVersion(row.schemaVersion);
      }
      return runOutsideDrizzleTransaction(() =>
        runInDrizzleTransaction(
          db,
          { label: "room.upgrade_internal_links", writeKeys, retryMissingWriteKeys: true },
          () => upgradeDocumentInTx(currentDrizzleDb(db), documentId),
        ),
      );
    })();
    upgrading.set(documentId, run);
    try {
      return await run;
    } finally {
      if (upgrading.get(documentId) === run) upgrading.delete(documentId);
    }
  }

  // Any use of a room's docs that spans an await must hold the room (`withLoaded`, or acquire then
  // release): eviction and idle unloads skip held rooms, and teardown waits for them before free().
  async function acquire(room: DocumentRoom): Promise<Loaded> {
    if (closed) throw new Error("Document rooms are closed");
    const name = loroRoomName(room);
    const existing = rooms.get(name);
    if (existing && !existing.unloading) {
      existing.holds++;
      touch(existing);
      return existing;
    }
    const inFlight = loading.get(name);
    if (inFlight) {
      inFlight.addWaiter();
      return inFlight.promise;
    }
    let waiters = 1;
    let settled = false;
    let entry: InFlightLoad | undefined;
    const started = (async () => {
      try {
        if (existing?.unloading) await Promise.allSettled([existing.unloading]);
        if (closed) throw new Error("Document rooms are closed");
        const again = rooms.get(name);
        if (again && !again.unloading) {
          again.holds += waiters;
          settled = true;
          loading.delete(name);
          touch(again);
          return again;
        }
        const live = room.kind === "fork" ? await acquire(liveRoomOf(room)) : null;
        try {
          if (room.kind === "live") await ensureUpgraded(room.documentId);
          const [rows, writeKeys] = await Promise.all([
            runOutsideDrizzleTransaction(() => readRows(db, name)),
            roomWriteKeys(room),
          ]);
          if (!namesOfWriteKeys(writeKeys).length) throw new Error(`No owner for room ${name}`);
          const docs = RoomDocs.load(
            shape,
            freshServerPeerId(),
            snapshotsOf(rows),
            live?.docs ?? null,
          );
          // Stamp all waiting callers' holds before registering so no eviction can free this
          // room in the microtask between `rooms.set` and callers resuming.
          const loaded: Loaded = {
            room,
            name,
            docs,
            writeKeys,
            live,
            forks: new Set(),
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
            holds: waiters,
            onReleased: [],
            unloading: null,
          };
          rooms.set(name, loaded);
          live?.forks.add(loaded);
          settled = true;
          loading.delete(name);
          if (loaded.dirty.size > 0) schedule(loaded);
          touch(loaded);
          enforceBounds();
          return loaded;
        } finally {
          if (live) release(live);
        }
      } catch (cause) {
        settled = true;
        if (loading.get(name) === entry) loading.delete(name);
        throw cause;
      }
    })();
    if (!settled) {
      entry = {
        promise: started,
        addWaiter: () => {
          waiters++;
        },
      };
      loading.set(name, entry);
    }
    return started;
  }

  async function withLoaded<T>(
    room: DocumentRoom,
    use: (loaded: Loaded) => T extends PromiseLike<unknown> ? never : T,
  ): Promise<T> {
    if (closed) throw new Error("Document rooms are closed");
    const existing = rooms.get(loroRoomName(room));
    if (existing && !existing.unloading) {
      touch(existing);
      return use(existing);
    }
    const loaded = await acquire(room);
    try {
      return use(loaded);
    } finally {
      release(loaded);
    }
  }

  function enforceBounds() {
    let count = 0;
    let estimate = 0;
    for (const r of rooms.values()) {
      if (r.unloading) continue;
      count++;
      estimate += r.snapshotBytes * LOADED_SIZE_FACTOR;
    }
    if (count <= bounds.maxRooms && estimate <= bounds.maxBytes) return;
    const candidates = [...rooms.values()]
      .filter((r) => !r.unloading && !isHeld(r))
      .sort((a, b) => Number(isActive(a)) - Number(isActive(b)) || a.lastUsed - b.lastUsed);
    for (const victim of candidates) {
      if (count <= bounds.maxRooms && estimate <= bounds.maxBytes) break;
      if (victim.unloading) continue;
      let removed = 1;
      let removedBytes = victim.snapshotBytes;
      for (const fork of victim.forks) {
        if (fork.unloading) continue;
        removed++;
        removedBytes += fork.snapshotBytes;
      }
      count -= removed;
      estimate -= removedBytes * LOADED_SIZE_FACTOR;
      void runDetachedFromDrizzleTransaction(() => unloadRoom(victim.room)).catch(
        saveFailed(victim),
      );
    }
  }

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
    if (structure)
      for (const fork of loaded.forks)
        if (!fork.unloading && fork.inheritsStructure)
          advance(fork, new Map([[STRUCTURE_KEY, structure]]));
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
    for (const fork of loaded.forks)
      if (!fork.unloading) imported(fork, fork.docs.forward(), null, origin);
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

  function teardownRoom(loaded: Loaded, mode: "save" | "discard"): Promise<void> {
    if (loaded.unloading) {
      if (mode === "discard") {
        loaded.dirty = new Set();
        cancelSave(loaded);
        return loaded.unloading
          .catch(() => {})
          .then(() => {
            if (rooms.get(loaded.name) === loaded && !loaded.docs.isFreed)
              return teardownRoom(loaded, "discard");
          });
      }
      return loaded.unloading;
    }
    const { room } = loaded;
    const run = (async () => {
      try {
        if (loaded.idleTimer) clearTimeout(loaded.idleTimer);
        loaded.idleTimer = null;
        if (mode === "discard") {
          loaded.dirty = new Set();
          cancelSave(loaded);
        }
        // A fork can finish loading or a batch can land while awaiting saves or holds: loop until
        // no forks, holds, queued saves, or unsaved changes remain, then free in the same tick.
        while (true) {
          if (loaded.forks.size > 0) {
            await Promise.all([...loaded.forks].map((fork) => teardownRoom(fork, mode)));
            continue;
          }
          if (loaded.holds > 0) {
            await waitReleased(loaded);
            continue;
          }
          await loaded.queue;
          if (mode === "save" && loaded.dirty.size > 0) {
            await save(loaded, "unload");
            continue;
          }
          if (loaded.holds > 0 || loaded.forks.size > 0) continue;
          break;
        }
        if (mode === "discard") loaded.dirty = new Set();
        cancelSave(loaded);
        if (rooms.get(loaded.name) === loaded) rooms.delete(loaded.name);
        loaded.live?.forks.delete(loaded);
        loaded.docs.free();
        settleIfIdle(loaded);
        if (loaded.live && !loaded.live.unloading) touch(loaded.live);
        if (mode === "save" && room.kind === "live" && loaded.snapshotBytes > bounds.compactBytes)
          await compact(room, loaded.writeKeys).catch((cause) =>
            emitEvent(eventSink, {
              level: "error",
              source: "collab.rooms",
              name: "history.compact_failed",
              correlation: { documentId: room.documentId },
              payload: { room: loaded.name, error: String(cause) },
            }),
          );
      } catch (cause) {
        if (mode === "save" && !loaded.docs.isFreed) {
          loaded.unloading = null;
          touch(loaded);
        }
        throw cause;
      }
    })();
    loaded.unloading = run;
    return run;
  }

  function unloadRoom(room: DocumentRoom): Promise<void> {
    const loaded = rooms.get(loroRoomName(room));
    if (!loaded) return Promise.resolve();
    return teardownRoom(loaded, "save");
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
        let prunedEdits = 0;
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
        if (cut > 0) {
          prunedEdits = await pruneCompactedLiveEditParts(tx, live);
        }
        return { before, after, docs: cut, forkDocs: forksCut, prunedEdits };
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
        prunedEdits: result.prunedEdits,
      },
    });
  }

  async function pruneCompactedLiveEditParts(
    tx: DrizzleDb,
    live: DocumentRoom & { kind: "live" },
  ): Promise<number> {
    const candidates = await tx
      .select({
        id: documentEditParts.id,
        edit: documentEditParts.edit,
      })
      .from(documentEditParts)
      .innerJoin(documentEdits, eq(documentEdits.id, documentEditParts.editId))
      .where(
        and(
          eq(documentEdits.documentId, live.documentId),
          sql`${documentEditParts.origin}->>'kind' = 'live'`,
          isNotNull(documentEditParts.edit),
        ),
      );
    if (candidates.length === 0) return 0;
    const compactedDocs = await build(tx, live, null, freshServerPeerId());
    try {
      const prunableIds = candidates
        .filter((part) => !holdsEdit(compactedDocs, part.edit as StoredEdit))
        .map((part) => part.id);
      if (prunableIds.length === 0) return 0;
      await tx
        .update(documentEditParts)
        .set({ delta: null, edit: null })
        .where(inArray(documentEditParts.id, prunableIds));
      return prunableIds.length;
    } finally {
      compactedDocs.free();
    }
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
    await Promise.allSettled([...loading.values()].map((entry) => entry.promise));
    const victimSet = new Set<Loaded>();
    for (const loaded of rooms.values()) {
      if (!match(loaded.room)) continue;
      victimSet.add(loaded);
      for (const fork of loaded.forks) victimSet.add(fork);
    }
    const victims = [...victimSet].sort(
      (a, b) => Number(b.room.kind === "fork") - Number(a.room.kind === "fork"),
    );
    for (const loaded of victims) await teardownRoom(loaded, "discard");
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
    if (room.kind === "live") {
      // Upgrading Live upgrades its forks too, and a fork copy reads its rows only after this.
      const [docRow] = await tx
        .select({
          schemaVersion: documents.schemaVersion,
          purgedAt: documents.contentPurgedAt,
          projectId: documents.projectId,
          userId: documents.userId,
        })
        .from(documents)
        .where(eq(documents.id, room.documentId));
      if (docRow && !docRow.purgedAt && needsInternalLinkUpgrade(docRow.schemaVersion)) {
        const held = currentWriteKeys();
        const canWrite =
          held !== undefined &&
          namesOfWriteKeys(keysForOwner(docRow)).every((key) => held.has(key));
        if (canWrite) await upgradeDocumentInTx(tx, room.documentId);
      }
      return build(tx, room, null, peer);
    }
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
      return withLoaded(room, (loaded) => loaded.docs.fork(peer));
    },

    async readMany(requested) {
      const result = new Map<string, RoomDocs>();
      if (requested.length === 0) return result;
      const inTx = isInDrizzleTransaction();
      const loadedDoc = (name: string) => {
        if (inTx) return undefined;
        const existing = rooms.get(name);
        return existing && !existing.unloading ? existing.docs : undefined;
      };
      const unique = new Map<string, DocumentRoom>();
      for (const room of requested) unique.set(loroRoomName(room), room);
      const coldKeys = new Set<string>();
      const coldRooms: { name: string; room: DocumentRoom }[] = [];
      for (const [name, room] of unique) {
        const held = loadedDoc(name);
        if (held) {
          result.set(name, held.fork(freshServerPeerId()));
          continue;
        }
        coldRooms.push({ name, room });
        coldKeys.add(name);
        if (room.kind === "fork") {
          const liveName = loroRoomName(liveRoomOf(room));
          if (!loadedDoc(liveName)) coldKeys.add(liveName);
        }
      }
      if (coldRooms.length === 0) return result;
      const byRoom = inTx
        ? await readRowsMany(currentDrizzleDb(db), [...coldKeys])
        : await runOutsideDrizzleTransaction(() => readRowsMany(db, [...coldKeys]));
      try {
        for (const { name, room } of coldRooms) {
          const peer = freshServerPeerId();
          if (room.kind !== "fork") {
            result.set(name, buildFromRows(byRoom.get(name) ?? [], null, peer));
            continue;
          }
          const liveName = loroRoomName(liveRoomOf(room));
          const heldLive = loadedDoc(liveName);
          const liveDocs = heldLive
            ? heldLive.fork(freshServerPeerId())
            : buildFromRows(byRoom.get(liveName) ?? [], null, freshServerPeerId());
          try {
            const docs = buildFromRows(byRoom.get(name) ?? [], liveDocs, peer);
            try {
              // A copy owns the Live copy it reads through; `fork` makes one that does.
              result.set(name, docs.fork(peer));
            } finally {
              docs.free();
            }
          } finally {
            liveDocs.free();
          }
        }
      } catch (cause) {
        for (const docs of result.values()) docs.free();
        throw cause;
      }
      return result;
    },

    async sync(room, version) {
      return withLoaded(room, (loaded) => {
        const update = loaded.docs.exportSince(decodeRoomVersion(version));
        return {
          version: encodeRoomVersion(loaded.docs.version()),
          update: update.size > 0 ? encodeEnvelope(update) : null,
          saved: encodeRoomVersion(loaded.saved),
        };
      });
    },

    async write(room, batch, origin) {
      return withLoaded(room, (loaded) => {
        const { pending } = importInto(loaded, batch, origin);
        return { pending };
      });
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
      const loaded = rooms.get(name);
      if (loaded && !loaded.unloading) touch(loaded);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(name);
        const current = rooms.get(name);
        if (current && !current.unloading) touch(current);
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

    hasBufferedWrites: (room) => Boolean(rooms.get(loroRoomName(room))?.dirty.size),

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

    ensureUpgraded,

    async close() {
      closed = true;
      while (loading.size > 0)
        await Promise.allSettled([...loading.values()].map((entry) => entry.promise));
      const live = [...rooms.values()].filter((r) => r.room.kind === "live");
      await Promise.all(live.map((r) => unloadRoom(r.room)));
      await Promise.all([...rooms.values()].map((r) => unloadRoom(r.room)));
    },
  };
}
