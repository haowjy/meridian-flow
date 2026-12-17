import type { FetchBudget, FetchRequest, PackageFetcher } from "../ports/package-fetcher.js";

export function shareInspectionFetches(inner: PackageFetcher, budget: FetchBudget): PackageFetcher {
  function once<Args extends unknown[], T>(fetch: (...args: Args) => Promise<T>) {
    const reads = new Map<string, Promise<T>>();
    return (...args: Args) => {
      const key = JSON.stringify(args);
      const pending = reads.get(key);
      if (pending) return pending;
      const read = fetch(...args);
      reads.set(key, read);
      return read;
    };
  }
  return {
    resolveSubpath: once((url: string) => inner.resolveSubpath(url, budget)),
    listTags: once((url: string) => inner.listTags(url, budget)),
    resolveRef: once((url: string, ref: string) => inner.resolveRef(url, ref, budget)),
    fetchTree: once((request: FetchRequest) => inner.fetchTree(request, budget)),
  };
}
