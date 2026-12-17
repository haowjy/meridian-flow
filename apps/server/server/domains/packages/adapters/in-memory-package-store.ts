import { buildTreeManifest } from "../domain/package-tree-digest.js";
import type { FetchBudget } from "../ports/package-fetcher.js";
import type {
  PackageStore,
  SourceTreeLocator,
  StoredDroppedEntry,
  StoredTree,
  StoredTreeSummary,
} from "../ports/package-store.js";

function locatorKey(locator: SourceTreeLocator): string {
  return JSON.stringify([locator.sourceKind, locator.sourceKey, locator.revision, locator.subpath]);
}

function cloneFiles(files: Record<string, Uint8Array>): Record<string, Uint8Array> {
  const copy: Record<string, Uint8Array> = {};
  for (const [path, bytes] of Object.entries(files)) {
    copy[path] = Uint8Array.from(bytes);
  }
  return copy;
}

export function createInMemoryPackageStore(): PackageStore {
  const trees = new Map<string, StoredTree>();
  const sourceLinks = new Map<string, string>();

  return {
    async putTree(input: {
      files: Record<string, Uint8Array>;
      dropped: StoredDroppedEntry[];
    }): Promise<StoredTreeSummary> {
      const manifest = buildTreeManifest(input);
      const existing = trees.get(manifest.digest);
      if (existing) {
        return {
          digest: existing.digest,
          files: existing.files,
          dropped: existing.dropped,
          fileCount: existing.fileCount,
          totalBytes: existing.totalBytes,
          archiveBytes: existing.archiveBytes,
        };
      }
      const summary: StoredTreeSummary = {
        ...manifest,
        archiveBytes: manifest.totalBytes,
      };
      trees.set(manifest.digest, {
        ...summary,
        filesMap: cloneFiles(input.files),
      });
      return summary;
    },

    async getTree(digest: string, budget?: FetchBudget): Promise<StoredTree | undefined> {
      const entry = trees.get(digest);
      if (!entry) return undefined;
      if (budget) {
        budget.checkTime();
        budget.expanded(entry.totalBytes);
        for (let i = 0; i < entry.fileCount; i += 1) budget.entry();
      }
      return {
        digest: entry.digest,
        files: entry.files,
        dropped: entry.dropped,
        fileCount: entry.fileCount,
        totalBytes: entry.totalBytes,
        archiveBytes: entry.archiveBytes,
        filesMap: cloneFiles(entry.filesMap),
      };
    },

    async findSourceTree(locator: SourceTreeLocator): Promise<string | undefined> {
      return sourceLinks.get(locatorKey(locator));
    },

    async linkSourceTree(locator: SourceTreeLocator, treeDigest: string): Promise<void> {
      if (!trees.has(treeDigest)) {
        throw new Error(`Cannot link unknown package tree digest: ${treeDigest}`);
      }
      const key = locatorKey(locator);
      if (!sourceLinks.has(key)) sourceLinks.set(key, treeDigest);
    },
  };
}
