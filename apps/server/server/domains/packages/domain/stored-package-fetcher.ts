import {
  type FetchBudget,
  FetchBudgetError,
  type FetchedTree,
  type FetchRequest,
  PackageFetchError,
  type PackageFetcher,
} from "../ports/package-fetcher.js";
import type { PackageStore, SourceTreeLocator } from "../ports/package-store.js";
import { createFetchBudget } from "./fetch-budget.js";
import { parseGithubUrl } from "./import/github-source.js";
import { normalizeSegments } from "./package-tree-digest.js";

const SHA = /^[0-9a-f]{40}$/;
const RELEASE_TTL_MS = 5 * 60 * 1000;
const MAX_RELEASE_ENTRIES = 512;

export type PackageStoreEvent = {
  name: "read.failed" | "write.failed";
  locator: SourceTreeLocator;
  error: unknown;
};

export type StoredPackageFetcherOptions = {
  store: PackageStore;
  upstream: PackageFetcher;
  cacheReleases?: boolean;
  onEvent?: (event: PackageStoreEvent) => void;
  now?: () => number;
};

type SharedTreeResult = {
  tree: FetchedTree;
  downloadBytes: number;
  totalBytes: number;
  fileCount: number;
};

type SharedReleaseResult<T> = {
  value: T;
  downloadBytes: number;
};

function raceWithBudget<T>(promise: Promise<T>, budget: FetchBudget): Promise<T> {
  budget.checkTime();
  const { signal } = budget;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new FetchBudgetError("wall-time", "Fetch timed out while waiting for shared request"));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function createReleaseCache<T>(now: () => number) {
  const entries = new Map<string, { value: T; expiresAt: number }>();
  const inFlight = new Map<string, Promise<SharedReleaseResult<T>>>();

  function set(key: string, value: T): void {
    const currentTime = now();
    if (entries.size >= MAX_RELEASE_ENTRIES) {
      for (const [k, entry] of entries) {
        if (entry.expiresAt <= currentTime) entries.delete(k);
      }
      while (entries.size >= MAX_RELEASE_ENTRIES) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    }
    entries.delete(key);
    entries.set(key, { value, expiresAt: currentTime + RELEASE_TTL_MS });
  }

  async function getOrFetch(
    key: string,
    budget: FetchBudget,
    load: (sharedBudget: FetchBudget) => Promise<T>,
  ): Promise<T> {
    const cached = entries.get(key);
    if (cached && cached.expiresAt > now()) {
      budget.checkTime();
      return cached.value;
    }

    let pending = inFlight.get(key);
    if (!pending) {
      const sharedBudget = createFetchBudget();
      pending = (async (): Promise<SharedReleaseResult<T>> => {
        const value = await load(sharedBudget);
        set(key, value);
        return { value, downloadBytes: sharedBudget.used().downloadBytes };
      })().finally(() => {
        if (inFlight.get(key) === pending) inFlight.delete(key);
      });
      // Prevent unhandled rejection when every waiter aborts before upstream settles.
      pending.catch(() => {});
      inFlight.set(key, pending);
    }

    const result = await raceWithBudget(pending, budget);
    budget.download(result.downloadBytes);
    return result.value;
  }

  return { getOrFetch };
}

export function createStoredPackageFetcher(options: StoredPackageFetcherOptions): PackageFetcher {
  const { store, upstream, onEvent } = options;
  const cacheReleases = options.cacheReleases ?? true;
  const now = options.now ?? Date.now;

  const inFlightTrees = new Map<string, Promise<SharedTreeResult>>();
  const tagsCache = createReleaseCache<{ tag: string; commit: string }[]>(now);
  const headCache = createReleaseCache<string>(now);

  return {
    resolveSubpath: (url, budget) => upstream.resolveSubpath(url, budget),

    async listTags(url, budget) {
      if (!cacheReleases) return upstream.listTags(url, budget);
      const parsed = parseGithubUrl(url);
      const key = `${parsed.owner}/${parsed.repo}`.toLowerCase();
      const rows = await tagsCache.getOrFetch(key, budget, (sharedBudget) =>
        upstream.listTags(url, sharedBudget),
      );
      return rows.map((row) => ({ ...row }));
    },

    async resolveRef(url, ref, budget) {
      if (!cacheReleases || ref !== "HEAD") return upstream.resolveRef(url, ref, budget);
      const parsed = parseGithubUrl(url);
      const key = `${parsed.owner}/${parsed.repo}`.toLowerCase();
      return headCache.getOrFetch(key, budget, (sharedBudget) =>
        upstream.resolveRef(url, "HEAD", sharedBudget),
      );
    },

    async fetchTree(request: FetchRequest, budget: FetchBudget): Promise<FetchedTree> {
      const parsed = parseGithubUrl(request.url);
      const subpath = normalizeSegments(request.revision.path, "The URL path").join("/");
      const commit = request.revision.commit;
      if (!SHA.test(commit)) {
        throw new PackageFetchError("bad-url", `Not a full commit SHA: ${commit}`);
      }

      const locator: SourceTreeLocator = {
        sourceKind: "github",
        sourceKey: `${parsed.owner}/${parsed.repo}`.toLowerCase(),
        revision: commit,
        subpath,
      };
      const callerRepo = `${parsed.owner}/${parsed.repo}`;

      try {
        const digest = await store.findSourceTree(locator);
        if (digest) {
          const stored = await store.getTree(digest, budget);
          if (stored) {
            return {
              commit,
              repo: callerRepo,
              version: request.revision.version,
              path: subpath,
              files: stored.filesMap,
              dropped: stored.dropped,
            };
          }
        }
      } catch (error) {
        if (error instanceof FetchBudgetError) throw error;
        onEvent?.({ name: "read.failed", locator, error });
      }

      const flightKey = JSON.stringify([
        locator.sourceKind,
        locator.sourceKey,
        locator.revision,
        locator.subpath,
      ]);

      let pending = inFlightTrees.get(flightKey);
      if (!pending) {
        const sharedBudget = createFetchBudget();
        pending = (async (): Promise<SharedTreeResult> => {
          const tree = await upstream.fetchTree(
            {
              url: request.url,
              revision: { commit, version: undefined, path: subpath },
            },
            sharedBudget,
          );
          let totalBytes = 0;
          let fileCount = 0;
          for (const bytes of Object.values(tree.files)) {
            totalBytes += bytes.byteLength;
            fileCount += 1;
          }
          try {
            const summary = await store.putTree({ files: tree.files, dropped: tree.dropped });
            await store.linkSourceTree(locator, summary.digest);
          } catch (error) {
            onEvent?.({ name: "write.failed", locator, error });
          }
          return {
            tree,
            downloadBytes: sharedBudget.used().downloadBytes,
            totalBytes,
            fileCount,
          };
        })().finally(() => {
          if (inFlightTrees.get(flightKey) === pending) inFlightTrees.delete(flightKey);
        });
        // Prevent unhandled rejection when every waiter aborts before upstream settles.
        pending.catch(() => {});
        inFlightTrees.set(flightKey, pending);
      }

      const result = await raceWithBudget(pending, budget);
      budget.download(result.downloadBytes);
      budget.expanded(result.totalBytes);
      for (let i = 0; i < result.fileCount; i += 1) budget.entry();
      budget.checkTime();

      return {
        commit,
        repo: callerRepo,
        version: request.revision.version,
        path: subpath,
        files: { ...result.tree.files },
        dropped: result.tree.dropped,
      };
    },
  };
}
