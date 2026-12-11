import { AsyncLocalStorage } from "node:async_hooks";

export interface ToolReadCache {
  listIds: Map<string, Promise<string | null>>;
  treeListSources: Map<string, unknown>;
  folderChains: Map<string, Map<string, readonly unknown[]>>;
  placedDocs: Map<string, Map<string, unknown>>;
  documentAddresses: Map<string, Map<string, unknown>>;
  documentPlacements: Map<string, unknown>;
}

const storage = new AsyncLocalStorage<ToolReadCache>();

export function runWithToolReadCache<T>(operation: () => Promise<T>): Promise<T> {
  return storage.run(
    {
      listIds: new Map(),
      treeListSources: new Map(),
      folderChains: new Map(),
      placedDocs: new Map(),
      documentAddresses: new Map(),
      documentPlacements: new Map(),
    },
    operation,
  );
}

export function getToolReadCache(): ToolReadCache | undefined {
  return storage.getStore();
}

export function invalidateToolReadCacheTree(): void {
  const cache = storage.getStore();
  if (!cache) return;
  cache.folderChains.clear();
  cache.placedDocs.clear();
  cache.documentAddresses.clear();
  cache.documentPlacements.clear();
}

export function invalidateToolReadCacheListIds(): void {
  const cache = storage.getStore();
  if (!cache) return;
  cache.listIds.clear();
  cache.treeListSources.clear();
}
