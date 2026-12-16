import { openIndexedDbDatabase, settled } from "../indexeddb-database";
import type { CanonicalHotspot } from "./meld-math";

export type CachedScoreEntry = {
  key: string;
  score: number;
  truncated: boolean;
  canonicalHotspots: readonly CanonicalHotspot[];
  scoredAt: number;
};

const DB_NAME = "flow-prose-check";
const STORE_NAME = "scores";
const SCORED_AT_INDEX = "by_scored_at";
const MAX_ENTRIES = 10_500;
const PRUNE_BATCH = 1_000;

let dbInstance: ReturnType<typeof openIndexedDbDatabase> | null = null;

function getDb() {
  if (typeof indexedDB === "undefined") return null;
  dbInstance ??= openIndexedDbDatabase(DB_NAME, (db) => {
    if (!db.objectStoreNames.contains(STORE_NAME)) {
      const store = db.createObjectStore(STORE_NAME, { keyPath: "key" });
      store.createIndex(SCORED_AT_INDEX, "scoredAt", { unique: false });
    }
  });
  return dbInstance;
}

export function buildScoreCacheKey(
  modelVersion: string,
  scoringVersion: number,
  maxTokens: number,
  canonicalHash: string,
): string {
  return `${modelVersion}:s${scoringVersion}:${maxTokens}:${canonicalHash}`;
}

/** Write-free batch lookup of cached scores. */
export async function getCachedScores(
  keys: readonly string[],
): Promise<Map<string, CachedScoreEntry>> {
  const result = new Map<string, CachedScoreEntry>();
  if (keys.length === 0) return result;
  const db = getDb();
  if (!db) return result;

  try {
    await db.transact([STORE_NAME], "readonly", async (tx) => {
      const store = tx.objectStore(STORE_NAME);
      const entries = await Promise.all(
        keys.map((key) => settled(store.get(key) as IDBRequest<CachedScoreEntry | undefined>)),
      );
      for (const entry of entries) {
        if (entry) result.set(entry.key, entry);
      }
    });
  } catch {
    // Cache is best-effort; treat IDB read failures as cache misses.
  }
  return result;
}

export async function putCachedScore(entry: CachedScoreEntry): Promise<void> {
  const db = getDb();
  if (!db) return;

  let shouldPrune = false;
  try {
    await db.transact([STORE_NAME], "readwrite", async (tx) => {
      const store = tx.objectStore(STORE_NAME);
      await settled(store.put(entry));
      const count = await settled(store.count());
      if (count > MAX_ENTRIES) shouldPrune = true;
    });
  } catch {
    return;
  }

  if (shouldPrune) {
    void pruneOldestEntries();
  }
}

async function pruneOldestEntries(): Promise<void> {
  const db = getDb();
  if (!db) return;

  try {
    await db.transact([STORE_NAME], "readwrite", async (tx) => {
      const store = tx.objectStore(STORE_NAME);
      const index = store.index(SCORED_AT_INDEX);
      await new Promise<void>((resolve, reject) => {
        let removed = 0;
        const req = index.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor || removed >= PRUNE_BATCH) {
            resolve();
            return;
          }
          cursor.delete();
          removed++;
          cursor.continue();
        };
        req.onerror = () => reject(req.error);
      });
    });
  } catch {
    // Best-effort background pruning.
  }
}

export async function clearScoreCache(): Promise<void> {
  const db = getDb();
  if (!db) return;

  try {
    await db.transact([STORE_NAME], "readwrite", async (tx) => {
      await settled(tx.objectStore(STORE_NAME).clear());
    });
  } catch {
    // Best-effort clear.
  }
}
