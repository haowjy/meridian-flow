import type { DocKey, RoomVersion } from "@meridian/document-model";

type VersionCodec = Pick<
  typeof import("@meridian/document-model"),
  "decodeRoomVersion" | "encodeRoomVersion" | "mergeVersion"
>;

const VERSION = 1;
const SNAPSHOTS = "snapshots";
const UPDATES = "updates";
const META = "meta";
// The key stays "server": renaming it drops every copy's mark.
export const SAVED_META = "server";
export const INITIALIZED_META = "content-initialization";
const GENERATION_META = "generation";

export type LoadedCopy = {
  snapshots: Map<DocKey, Uint8Array>;
  updates: Uint8Array[];
  updateKeys: IDBValidKey[];
  meta: Map<string, unknown>;
};

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction failed"));
  });
}

export function openCopyDatabase(idb: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = idb.open(name, VERSION);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains(SNAPSHOTS)) db.createObjectStore(SNAPSHOTS);
      if (!db.objectStoreNames.contains(UPDATES))
        db.createObjectStore(UPDATES, { autoIncrement: true });
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error ?? new Error("IndexedDB open failed"));
  });
}

export async function readCopy(db: IDBDatabase): Promise<LoadedCopy> {
  const transaction = db.transaction([SNAPSHOTS, UPDATES, META], "readonly");
  const snapshots = transaction.objectStore(SNAPSHOTS);
  const meta = transaction.objectStore(META);
  const [keys, values, updates, updateKeys, metaKeys, metaValues] = await Promise.all([
    request(snapshots.getAllKeys()),
    request(snapshots.getAll()),
    request(transaction.objectStore(UPDATES).getAll()),
    request(transaction.objectStore(UPDATES).getAllKeys()),
    request(meta.getAllKeys()),
    request(meta.getAll()),
  ]);
  await done(transaction);
  return {
    snapshots: new Map(keys.map((key, i) => [String(key) as DocKey, values[i] as Uint8Array])),
    updates: updates as Uint8Array[],
    updateKeys,
    meta: new Map(metaKeys.map((key, i) => [String(key), metaValues[i]])),
  };
}

/** The meta entry naming whose data the copy holds. */
export type CopyOwner = { key: string; value: string };

async function isOtherOwner(meta: IDBObjectStore, owner: CopyOwner): Promise<boolean> {
  const stored = await request(meta.get(owner.key));
  return stored !== undefined && stored !== owner.value;
}

/** Merged into the stored mark, never over it: each tab writes its own view of the server. */
async function mergeMark(
  meta: IDBObjectStore,
  version: RoomVersion,
  codec: VersionCodec,
): Promise<void> {
  const stored = await request(meta.get(SAVED_META));
  const merged = stored instanceof Uint8Array ? codec.decodeRoomVersion(stored) : new Map();
  codec.mergeVersion(merged, version);
  meta.put(codec.encodeRoomVersion(merged), SAVED_META);
}

export class LocalCopyStore {
  private chain: Promise<void> = Promise.resolve();
  private closed = false;
  // What this tab has in memory: the update keys it read or appended, and the compaction count it read.
  private knownKeys = new Set<IDBValidKey>();
  private knownGeneration: unknown;

  private constructor(readonly db: IDBDatabase) {}

  static async open(idb: IDBFactory, name: string): Promise<LocalCopyStore> {
    return new LocalCopyStore(await openCopyDatabase(idb, name));
  }

  get isClosed(): boolean {
    return this.closed;
  }

  async read(): Promise<LoadedCopy> {
    const loaded = await readCopy(this.db);
    this.knownKeys = new Set(loaded.updateKeys);
    this.knownGeneration = loaded.meta.get(GENERATION_META);
    return loaded;
  }

  readMeta(key: string): Promise<unknown> {
    return request(this.db.transaction(META, "readonly").objectStore(META).get(key));
  }

  /** With an `owner`, a copy stored for a different owner is left alone: this tab's batch belongs to a copy that was replaced. */
  append(batch: Uint8Array, owner?: CopyOwner): Promise<void> {
    return this.queue(async () => {
      const transaction = this.db.transaction([UPDATES, META], "readwrite");
      if (owner && (await isOtherOwner(transaction.objectStore(META), owner))) {
        await done(transaction);
        return;
      }
      const added = request(transaction.objectStore(UPDATES).add(batch));
      await done(transaction);
      this.knownKeys.add(await added);
    });
  }

  /**
   * Replaces the stored log with `snapshots`, unless another tab wrote or compacted since this tab
   * last read: its edits are not in `snapshots`, and clearing them would lose them. A skipped
   * compaction leaves the log intact; the next open reads it all and compacts again.
   */
  compact(snapshots: ReadonlyMap<DocKey, Uint8Array>): Promise<void> {
    return this.queue(async () => {
      const transaction = this.db.transaction([SNAPSHOTS, UPDATES, META], "readwrite");
      const updates = transaction.objectStore(UPDATES);
      const meta = transaction.objectStore(META);
      const [keys, generation] = await Promise.all([
        request(updates.getAllKeys()),
        request(meta.get(GENERATION_META)),
      ]);
      if (generation === this.knownGeneration && keys.every((key) => this.knownKeys.has(key))) {
        const store = transaction.objectStore(SNAPSHOTS);
        for (const [key, bytes] of snapshots) store.put(bytes, key);
        updates.clear();
        const next = typeof generation === "number" ? generation + 1 : 1;
        meta.put(next, GENERATION_META);
        this.knownKeys.clear();
        this.knownGeneration = next;
      }
      await done(transaction);
    });
  }

  /**
   * Swaps in the copy for `owner` in one transaction: `snapshots` replace every stored snapshot,
   * the log is cleared and the owner is recorded. Unlike `compact` it is never skipped for another
   * tab's writes, because they belong to the copy being dropped. When another tab already stored
   * this owner, its snapshots and log are kept (they may hold edits made since), and this tab's
   * known generation is marked unloaded so its compactions skip until it has read that snapshot.
   */
  replace(snapshots: ReadonlyMap<DocKey, Uint8Array>, owner: CopyOwner): Promise<void> {
    return this.queue(async () => {
      const transaction = this.db.transaction([SNAPSHOTS, UPDATES, META], "readwrite");
      const metaStore = transaction.objectStore(META);
      const [generation, stored] = await Promise.all([
        request(metaStore.get(GENERATION_META)),
        request(metaStore.get(owner.key)),
      ]);
      let next: unknown = Symbol("unloaded");
      if (stored !== owner.value) {
        const snapshotStore = transaction.objectStore(SNAPSHOTS);
        snapshotStore.clear();
        for (const [key, bytes] of snapshots) snapshotStore.put(bytes, key);
        transaction.objectStore(UPDATES).clear();
        metaStore.put(owner.value, owner.key);
        next = typeof generation === "number" ? generation + 1 : 1;
        metaStore.put(next, GENERATION_META);
      }
      await done(transaction);
      this.knownKeys.clear();
      this.knownGeneration = next;
    });
  }

  markSaved(version: RoomVersion): Promise<void> {
    return this.queue(async () => {
      const codec = await import("@meridian/document-model");
      const transaction = this.db.transaction(META, "readwrite");
      await mergeMark(transaction.objectStore(META), version, codec);
      await done(transaction);
    });
  }

  putMeta(key: string, value: unknown): Promise<void> {
    return this.queue(async () => {
      const transaction = this.db.transaction(META, "readwrite");
      transaction.objectStore(META).put(value, key);
      await done(transaction);
    });
  }

  close(): Promise<void> {
    if (this.closed) return this.chain;
    this.closed = true;
    return this.chain.finally(() => this.db.close());
  }

  private queue(write: () => Promise<void>): Promise<void> {
    if (this.closed) return Promise.reject(new Error(`copy ${this.db.name} is closed`));
    const next = this.chain.then(write);
    this.chain = next.catch((error) => reportError(error));
    return next;
  }
}
