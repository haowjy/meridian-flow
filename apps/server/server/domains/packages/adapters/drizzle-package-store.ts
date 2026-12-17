import type { Database } from "@meridian/database";
import { packageSourceTrees, packageTrees } from "@meridian/database/schema";
import { and, eq } from "drizzle-orm";
import type { ObjectStorePort } from "../../storage/ports/object-store.js";
import { buildTreeManifest } from "../domain/package-tree-digest.js";
import type { FetchBudget } from "../ports/package-fetcher.js";
import type {
  PackageStore,
  SourceTreeLocator,
  StoredDroppedEntry,
  StoredTree,
  StoredTreeSummary,
} from "../ports/package-store.js";
import { decodePackageTreeArchive, encodePackageTreeArchive } from "./package-tree-archive.js";

const DEFAULT_MAX_LRU_TREES = 16;
const DEFAULT_MAX_LRU_BYTES = 64 * 1024 * 1024;
const ARCHIVE_MIME_TYPE = "application/gzip";

export function packageTreeObjectKey(digest: string): string {
  return `packages/trees/sha256/${digest.slice(0, 2)}/${digest}.tar.gz`;
}

function chargeTreeBudget(summary: StoredTreeSummary, budget?: FetchBudget): void {
  if (!budget) return;
  budget.checkTime();
  budget.expanded(summary.totalBytes);
  for (let i = 0; i < summary.fileCount; i += 1) budget.entry();
}

function toSummary(row: typeof packageTrees.$inferSelect): StoredTreeSummary {
  return {
    digest: row.digest,
    files: row.files,
    dropped: row.dropped,
    fileCount: row.fileCount,
    totalBytes: row.totalBytes,
    archiveBytes: row.archiveBytes,
  };
}

export function createDrizzlePackageStore(
  database: Database,
  objectStore: ObjectStorePort,
  options: { maxLruTrees?: number; maxLruBytes?: number } = {},
): PackageStore {
  const maxLruTrees = options.maxLruTrees ?? DEFAULT_MAX_LRU_TREES;
  const maxLruBytes = options.maxLruBytes ?? DEFAULT_MAX_LRU_BYTES;
  const lru = new Map<
    string,
    { summary: StoredTreeSummary; filesMap: Record<string, Uint8Array> }
  >();
  let lruBytes = 0;

  function remember(summary: StoredTreeSummary, filesMap: Record<string, Uint8Array>): void {
    if (summary.totalBytes > maxLruBytes || maxLruTrees <= 0) return;
    const existing = lru.get(summary.digest);
    if (existing) {
      lruBytes -= existing.summary.totalBytes;
      lru.delete(summary.digest);
    }
    const frozenFiles = Object.freeze({ ...filesMap });
    lru.set(summary.digest, { summary, filesMap: frozenFiles });
    lruBytes += summary.totalBytes;
    for (const [oldestKey, entry] of lru) {
      if (lru.size <= maxLruTrees && lruBytes <= maxLruBytes) break;
      lru.delete(oldestKey);
      lruBytes -= entry.summary.totalBytes;
    }
  }

  return {
    async putTree(input: {
      files: Record<string, Uint8Array>;
      dropped: StoredDroppedEntry[];
    }): Promise<StoredTreeSummary> {
      const manifest = buildTreeManifest(input);

      // Query database directly so public tree writes never share a writer transaction or advisory lock.
      const existing = await database
        .select()
        .from(packageTrees)
        .where(eq(packageTrees.digest, manifest.digest))
        .limit(1);

      if (existing[0]) {
        const summary = toSummary(existing[0]);
        remember(summary, input.files);
        return summary;
      }

      const archive = await encodePackageTreeArchive(input.files);
      const putResult = await objectStore.put(
        packageTreeObjectKey(manifest.digest),
        archive,
        ARCHIVE_MIME_TYPE,
      );
      if (!putResult.ok) {
        throw new Error(
          `Package store object put failed (${putResult.error.code}): ${putResult.error.message}`,
        );
      }

      await database
        .insert(packageTrees)
        .values({
          digest: manifest.digest,
          files: manifest.files,
          dropped: manifest.dropped,
          fileCount: manifest.fileCount,
          totalBytes: manifest.totalBytes,
          archiveBytes: archive.byteLength,
        })
        .onConflictDoNothing();

      const summary: StoredTreeSummary = {
        ...manifest,
        archiveBytes: archive.byteLength,
      };
      remember(summary, input.files);
      return summary;
    },

    async getTree(digest: string, budget?: FetchBudget): Promise<StoredTree | undefined> {
      const cached = lru.get(digest);
      if (cached) {
        lru.delete(digest);
        lru.set(digest, cached);
        chargeTreeBudget(cached.summary, budget);
        return {
          ...cached.summary,
          filesMap: { ...cached.filesMap },
        };
      }

      const rows = await database
        .select()
        .from(packageTrees)
        .where(eq(packageTrees.digest, digest))
        .limit(1);
      const row = rows[0];
      if (!row) return undefined;

      budget?.checkTime();
      const getResult = await objectStore.get(packageTreeObjectKey(digest), {
        maxBytes: row.archiveBytes,
      });
      if (!getResult.ok) {
        throw new Error(
          `Package store object get failed (${getResult.error.code}): ${getResult.error.message}`,
        );
      }

      const filesMap = await decodePackageTreeArchive(getResult.value.bytes, {
        expectedFiles: row.files,
        budget,
      });
      const summary = toSummary(row);
      remember(summary, filesMap);
      return {
        ...summary,
        filesMap: { ...filesMap },
      };
    },

    async findSourceTree(locator: SourceTreeLocator): Promise<string | undefined> {
      const rows = await database
        .select({ treeDigest: packageSourceTrees.treeDigest })
        .from(packageSourceTrees)
        .where(
          and(
            eq(packageSourceTrees.sourceKind, locator.sourceKind),
            eq(packageSourceTrees.sourceKey, locator.sourceKey),
            eq(packageSourceTrees.revision, locator.revision),
            eq(packageSourceTrees.subpath, locator.subpath),
          ),
        )
        .limit(1);
      return rows[0]?.treeDigest;
    },

    async linkSourceTree(locator: SourceTreeLocator, treeDigest: string): Promise<void> {
      await database
        .insert(packageSourceTrees)
        .values({
          sourceKind: locator.sourceKind,
          sourceKey: locator.sourceKey,
          revision: locator.revision,
          subpath: locator.subpath,
          treeDigest,
        })
        .onConflictDoNothing();
    },
  };
}
