import { type DocumentRoom, liveRoomOf, loroRoomName } from "@meridian/contracts/protocol";
import type { Frontiers } from "loro-crdt";
import { decodeEnvelope, encodeEnvelope } from "../envelope.js";
import { freshServerPeerId } from "../peer.js";
import { type Imported, RoomDocs } from "../room-docs.js";
import { type DocKey, type ShapeSchema, STRUCTURE_KEY } from "../shape.js";
import {
  type DocVersion,
  decodeRoomVersion,
  docVersion,
  encodeRoomVersion,
  type RoomVersion,
} from "../version.js";
import { encodeChanges } from "../write.js";
import type { DocumentRooms, RoomBatch, RoomOrigin } from "./document-rooms.js";
import { advanceSaved, savedAtLoad } from "./saved.js";

export interface SnapshotRow {
  snapshot: Uint8Array;
  frontiers: Frontiers;
  savedAt: number;
}

export interface MemoryRoomTx {
  readonly rows: Map<string, Map<DocKey, SnapshotRow>>;
  readonly afterCommit: (() => void)[];
}

export interface MemoryDocumentRooms extends DocumentRooms<MemoryRoomTx> {
  transaction<T>(work: (tx: MemoryRoomTx) => Promise<T>): Promise<T>;
  rows(): ReadonlyMap<string, ReadonlyMap<DocKey, SnapshotRow>>;
  close(): Promise<void>;
}

interface Loaded {
  room: DocumentRoom;
  docs: RoomDocs;
  dirty: Set<DocKey>;
  saved: Map<DocKey, DocVersion>;
  inheritsStructure: boolean;
}

export function createMemoryDocumentRooms(shape: ShapeSchema): MemoryDocumentRooms {
  const stored = new Map<string, Map<DocKey, SnapshotRow>>();
  const loadedRooms = new Map<string, Loaded>();
  const listeners = new Map<string, Set<(batch: RoomBatch) => void>>();
  const savedListeners = new Map<string, Set<(saved: Uint8Array) => void>>();

  const load = (room: DocumentRoom): Loaded => {
    const name = loroRoomName(room);
    const existing = loadedRooms.get(name);
    if (existing) return existing;
    const live = room.kind === "fork" ? load(liveRoomOf(room)) : null;
    const rows = new Map([...(stored.get(name) ?? [])].map(([key, row]) => [key, row.snapshot]));
    const docs = RoomDocs.load(shape, freshServerPeerId(), rows, live?.docs ?? null);
    const loaded = {
      room,
      docs,
      saved: savedAtLoad(docs, rows.keys(), live?.saved ?? null),
      inheritsStructure: live !== null && !rows.has(STRUCTURE_KEY),
      dirty: new Set([...docs.forward().changed, ...docs.mergeRetiredText().map(({ key }) => key)]),
    };
    loadedRooms.set(name, loaded);
    return loaded;
  };

  const forks = (documentId: string) =>
    [...loadedRooms.values()].filter(
      (l) => l.room.kind === "fork" && l.room.documentId === documentId,
    );

  const relay = (loaded: Loaded, batch: Uint8Array, origin: RoomOrigin) => {
    for (const listener of listeners.get(loroRoomName(loaded.room)) ?? [])
      listener({ room: loaded.room, batch, origin });
  };

  const landed = (loaded: Loaded, { changed, restore }: Imported) => {
    for (const key of changed) loaded.dirty.add(key);
    if (restore.length) relay(loaded, encodeChanges(restore), "server:restore");
  };

  const importInto = (loaded: Loaded, batch: Uint8Array, origin: RoomOrigin) => {
    const imported = loaded.docs.importBatch(decodeEnvelope(batch));
    relay(loaded, batch, origin);
    landed(loaded, imported);
    if (loaded.room.kind === "live")
      for (const fork of forks(loaded.room.documentId)) landed(fork, fork.docs.forward());
    return { pending: imported.pending };
  };

  const save = (loaded: Loaded, keys: Iterable<DocKey>, into = stored): RoomVersion => {
    const name = loroRoomName(loaded.room);
    let rows = into.get(name);
    if (!rows) {
      rows = new Map();
      into.set(name, rows);
    }
    const written = new Map<DocKey, DocVersion>();
    for (const [key, snapshot] of loaded.docs.snapshots(keys)) {
      const doc = loaded.docs.doc(key);
      if (doc) written.set(key, docVersion(doc));
      rows.set(key, { snapshot, frontiers: doc?.frontiers() ?? [], savedAt: Date.now() });
    }
    return written;
  };

  const noteSaved = (loaded: Loaded, written: RoomVersion) => {
    if (written.has(STRUCTURE_KEY)) loaded.inheritsStructure = false;
    advance(loaded, written);
  };

  const advance = (loaded: Loaded, written: RoomVersion) => {
    const moved = advanceSaved(loaded.saved, written);
    if (moved.size === 0) return;
    const encoded = encodeRoomVersion(moved);
    for (const listener of savedListeners.get(loroRoomName(loaded.room)) ?? []) listener(encoded);
    const structure = moved.get(STRUCTURE_KEY);
    if (structure && loaded.room.kind === "live")
      for (const fork of forks(loaded.room.documentId))
        if (fork.inheritsStructure) advance(fork, new Map([[STRUCTURE_KEY, structure]]));
  };

  const flush = (loaded: Loaded) => {
    noteSaved(loaded, save(loaded, loaded.dirty));
    loaded.dirty.clear();
  };

  const unload = (room: DocumentRoom) => {
    const name = loroRoomName(room);
    const loaded = loadedRooms.get(name);
    if (!loaded) return;
    if (room.kind === "live") for (const fork of forks(room.documentId)) unload(fork.room);
    flush(loaded);
    loaded.docs.free();
    loadedRooms.delete(name);
  };

  return {
    async read(room, options) {
      return load(room).docs.fork(options?.peer ?? freshServerPeerId());
    },
    async readMany(requested) {
      const out = new Map<string, RoomDocs>();
      for (const room of requested) {
        const name = loroRoomName(room);
        if (!out.has(name)) out.set(name, load(room).docs.fork(freshServerPeerId()));
      }
      return out;
    },
    async sync(room, version) {
      const { docs, saved } = load(room);
      const update = docs.exportSince(decodeRoomVersion(version));
      return {
        version: encodeRoomVersion(docs.version()),
        update: update.size > 0 ? encodeEnvelope(update) : null,
        saved: encodeRoomVersion(saved),
      };
    },
    async write(room, batch, origin) {
      return importInto(load(room), batch, origin);
    },
    async commit(tx, room, batch, origin) {
      const loaded = load(room);
      const scratch = loaded.docs.fork(freshServerPeerId());
      let written: RoomVersion;
      try {
        const { changed } = scratch.importBatch(decodeEnvelope(batch));
        written = save({ ...loaded, docs: scratch }, changed, tx.rows);
      } finally {
        scratch.free();
      }
      tx.afterCommit.push(() => {
        const now = loadedRooms.get(loroRoomName(room));
        if (!now) return;
        importInto(now, batch, origin);
        noteSaved(now, written);
      });
    },
    async seed(tx, room, snapshots) {
      const name = loroRoomName(room);
      let rows = tx.rows.get(name);
      if (!rows) {
        rows = new Map();
        tx.rows.set(name, rows);
      }
      const written = new Map<DocKey, DocVersion>();
      for (const [key, snapshot] of decodeEnvelope(snapshots)) {
        const probe = RoomDocs.load(shape, freshServerPeerId(), new Map([[key, snapshot]]));
        try {
          const doc = probe.doc(key);
          if (doc) written.set(key, docVersion(doc));
          rows.set(key, {
            snapshot,
            frontiers: probe.doc(key)?.frontiers() ?? [],
            savedAt: Date.now(),
          });
        } finally {
          probe.free();
        }
      }
      tx.afterCommit.push(() => {
        const now = loadedRooms.get(name);
        if (!now) return;
        importInto(now, snapshots, "server:seed");
        noteSaved(now, written);
      });
    },
    subscribe(room, listener) {
      const name = loroRoomName(room);
      let set = listeners.get(name);
      if (!set) {
        set = new Set();
        listeners.set(name, set);
      }
      set.add(listener);
      return () => set.delete(listener);
    },
    subscribeSaved(room, listener) {
      const name = loroRoomName(room);
      let set = savedListeners.get(name);
      if (!set) {
        set = new Set();
        savedListeners.set(name, set);
      }
      set.add(listener);
      return () => set.delete(listener);
    },
    async flush(room) {
      const loaded = loadedRooms.get(loroRoomName(room));
      if (loaded) flush(loaded);
    },
    async unload(room) {
      unload(room);
    },
    async transaction(work) {
      const tx: MemoryRoomTx = { rows: new Map(), afterCommit: [] };
      const result = await work(tx);
      for (const [name, rows] of tx.rows) {
        let target = stored.get(name);
        if (!target) {
          target = new Map();
          stored.set(name, target);
        }
        for (const [key, row] of rows) target.set(key, row);
      }
      for (const run of tx.afterCommit) run();
      return result;
    },
    rows: () => stored,
    loaded: () => [...loadedRooms.keys()],
    async close() {
      for (const loaded of [...loadedRooms.values()])
        if (loaded.room.kind === "live") unload(loaded.room);
      for (const loaded of [...loadedRooms.values()]) unload(loaded.room);
    },
  };
}
