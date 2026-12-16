import { openIndexedDbDatabase, settled } from "../indexeddb-database";

type IgnoredParagraphEntry = {
  textHash: string;
  keys: readonly string[];
};

const DB_NAME = "flow-prose-check-ignores";
const STORE_NAME = "ignores";

/**
 * Written after an ignore or restore commits to IndexedDB so other tabs
 * re-read ignored span keys for their open document.
 */
export const IGNORE_CHANGE_STORAGE_KEY = "flow:prose-check-ignores-change";

function announceIgnoreChange(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(IGNORE_CHANGE_STORAGE_KEY, `${Date.now()}:${Math.random()}`);
  } catch {
    // Ignore storage write errors in restricted contexts.
  }
}

let dbInstance: ReturnType<typeof openIndexedDbDatabase> | null = null;

function getDb() {
  if (typeof indexedDB === "undefined") return null;
  dbInstance ??= openIndexedDbDatabase(DB_NAME, (db) => {
    if (!db.objectStoreNames.contains(STORE_NAME)) {
      db.createObjectStore(STORE_NAME, { keyPath: "textHash" });
    }
  });
  return dbInstance;
}

/** Write-free batch lookup of ignored span keys by canonical paragraph hash. */
export async function getIgnoredFindingKeys(
  textHashes: readonly string[],
): Promise<Map<string, readonly string[]>> {
  const result = new Map<string, readonly string[]>();
  const unique = [...new Set(textHashes)];
  if (unique.length === 0) return result;
  const db = getDb();
  if (!db) return result;

  try {
    await db.transact([STORE_NAME], "readonly", async (tx) => {
      const store = tx.objectStore(STORE_NAME);
      const entries = await Promise.all(
        unique.map((hash) =>
          settled(store.get(hash) as IDBRequest<IgnoredParagraphEntry | undefined>),
        ),
      );
      for (const entry of entries) {
        if (entry?.keys.length) result.set(entry.textHash, entry.keys);
      }
    });
  } catch {
    // Best-effort read; treat IDB read failures as no ignores.
  }
  return result;
}

export async function addIgnoredFindingKeys(
  updates: ReadonlyMap<string, readonly string[]>,
): Promise<void> {
  if (updates.size === 0) return;
  const db = getDb();
  if (!db) return;

  let wrote = false;
  try {
    await db.transact([STORE_NAME], "readwrite", async (tx) => {
      const store = tx.objectStore(STORE_NAME);
      const entries = await Promise.all(
        [...updates.entries()].map(async ([textHash, keys]) => ({
          textHash,
          keys,
          existing: await settled(
            store.get(textHash) as IDBRequest<IgnoredParagraphEntry | undefined>,
          ),
        })),
      );
      const writes: Promise<unknown>[] = [];
      for (const { textHash, existing, keys } of entries) {
        if (keys.length === 0) continue;
        const next = new Set(existing?.keys ?? []);
        const before = next.size;
        for (const key of keys) next.add(key);
        if (next.size === before) continue;
        wrote = true;
        writes.push(settled(store.put({ textHash, keys: [...next] })));
      }
      if (writes.length > 0) await Promise.all(writes);
    });
  } catch {
    return;
  }
  if (wrote) announceIgnoreChange();
}

export async function clearIgnoredFindingKeys(textHashes: readonly string[]): Promise<void> {
  const unique = [...new Set(textHashes)];
  if (unique.length === 0) return;
  const db = getDb();
  if (!db) return;

  let wrote = false;
  try {
    await db.transact([STORE_NAME], "readwrite", async (tx) => {
      const store = tx.objectStore(STORE_NAME);
      const existing = await Promise.all(
        unique.map((hash) =>
          settled(store.get(hash) as IDBRequest<IgnoredParagraphEntry | undefined>),
        ),
      );
      const deletes: Promise<unknown>[] = [];
      for (const entry of existing) {
        if (!entry) continue;
        wrote = true;
        deletes.push(settled(store.delete(entry.textHash)));
      }
      if (deletes.length > 0) await Promise.all(deletes);
    });
  } catch {
    return;
  }
  if (wrote) announceIgnoreChange();
}
