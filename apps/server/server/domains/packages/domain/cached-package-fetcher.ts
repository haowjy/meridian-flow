import type { FetchedTree, PackageFetcher } from "../ports/package-fetcher.js";

const MAX_TREES = 8;
const MAX_BYTES = 64 * 1024 * 1024;

const treeBytes = (tree: FetchedTree) =>
  Object.values(tree.files).reduce((sum, file) => sum + file.byteLength, 0);

export function createPackageFetchCache() {
  const trees = new Map<string, { tree: FetchedTree; bytes: number }>();
  let total = 0;
  return (inner: PackageFetcher, credentialKey: string): PackageFetcher => ({
    resolveSubpath: (url, budget) => inner.resolveSubpath(url, budget),
    listTags: (url, budget) => inner.listTags(url, budget),
    resolveRef: (url, ref, budget) => inner.resolveRef(url, ref, budget),
    async fetchTree(request, budget) {
      const { commit, version, path } = request.revision;
      const key = JSON.stringify([credentialKey, request.url, commit, version, path]);
      const hit = trees.get(key);
      if (hit) {
        trees.delete(key);
        trees.set(key, hit);
        return hit.tree;
      }
      const tree = await inner.fetchTree(request, budget);
      Object.freeze(tree.files);
      Object.freeze(tree.dropped);
      Object.freeze(tree);
      const bytes = treeBytes(tree);
      if (bytes <= MAX_BYTES) {
        const replaced = trees.get(key);
        if (replaced) total -= replaced.bytes;
        trees.delete(key);
        trees.set(key, { tree, bytes });
        total += bytes;
        for (const [oldest, entry] of trees) {
          if (trees.size <= MAX_TREES && total <= MAX_BYTES) break;
          trees.delete(oldest);
          total -= entry.bytes;
        }
      }
      return tree;
    },
  });
}
