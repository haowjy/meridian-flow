import type { MarketplaceStore, MarketplaceVersion } from "../ports/marketplace-store.js";
import {
  type FetchBudget,
  FetchBudgetError,
  type FetchedTree,
  type FetchRequest,
  PackageFetchError,
  type PackageFetcher,
} from "../ports/package-fetcher.js";
import type { PackageStore } from "../ports/package-store.js";
import { parsePackageSource } from "./import/package-source.js";
import { selectVersion } from "./mars.js";

export type PackageSourceRouter = PackageFetcher & {
  latestFlowServedRevision(url: string): Promise<{ commit: string; version: string } | undefined>;
};

export function pickLatestMarketplaceVersion(
  versions: readonly MarketplaceVersion[],
): MarketplaceVersion | undefined {
  if (versions.length === 0) return undefined;
  const choice = selectVersion({
    available: versions.map(({ version }) => version),
    constraints: [],
  });
  return "tag" in choice ? versions.find(({ version }) => version === choice.tag) : undefined;
}

export function createPackageSourceRouter({
  marketplace,
  store,
  github,
}: {
  marketplace: MarketplaceStore;
  store: PackageStore;
  github: PackageFetcher;
}): PackageSourceRouter {
  return {
    async resolveSubpath(url: string, budget: FetchBudget): Promise<string> {
      const parsed = parsePackageSource(url);
      if (parsed.kind === "marketplace") return "";
      return github.resolveSubpath(url, budget);
    },

    async listTags(url: string, budget: FetchBudget): Promise<{ tag: string; commit: string }[]> {
      const parsed = parsePackageSource(url);
      budget.checkTime();
      const pkg = await marketplace.findByCanonicalId(parsed.canonical);
      if (pkg && pkg.versions.length > 0) {
        return pkg.versions.map(({ version, revision }) => ({ tag: version, commit: revision }));
      }
      if (parsed.kind === "github") return github.listTags(url, budget);
      throw new PackageFetchError("not-found", `Package "${parsed.slug}" was not found`);
    },

    async resolveRef(url: string, ref: string, budget: FetchBudget): Promise<string> {
      const parsed = parsePackageSource(url);
      budget.checkTime();
      if (ref === "HEAD") {
        const pkg = await marketplace.findByCanonicalId(parsed.canonical);
        const latest = pkg ? pickLatestMarketplaceVersion(pkg.versions) : undefined;
        if (latest) return latest.revision;
      }
      if (parsed.kind === "github") return github.resolveRef(url, ref, budget);
      throw new PackageFetchError(
        "not-found",
        `Package "${parsed.slug}" ref "${ref}" was not found`,
      );
    },

    async fetchTree(request: FetchRequest, budget: FetchBudget): Promise<FetchedTree> {
      const parsed = parsePackageSource(request.url);
      budget.checkTime();
      if (request.revision.path === "") {
        try {
          const treeDigest = await marketplace.findVersionTreeDigest(
            parsed.canonical,
            request.revision.commit,
          );
          const stored = treeDigest ? await store.getTree(treeDigest, budget) : undefined;
          if (stored) {
            return {
              commit: request.revision.commit,
              repo: parsed.kind === "github" ? `${parsed.owner}/${parsed.repo}` : parsed.canonical,
              version: request.revision.version,
              path: "",
              files: stored.filesMap,
              dropped: stored.dropped,
            };
          }
        } catch (error) {
          // A mirror that can't be read falls back to GitHub, which reports its own store failure.
          if (parsed.kind !== "github" || error instanceof FetchBudgetError) throw error;
        }
      }
      if (parsed.kind === "github") return github.fetchTree(request, budget);
      if (request.revision.path !== "") {
        throw new PackageFetchError(
          "path-not-found",
          `Subpaths are not supported for ${parsed.canonical}`,
        );
      }
      throw new PackageFetchError(
        "not-found",
        `Package "${parsed.slug}" at ${request.revision.commit} was not found`,
      );
    },

    async latestFlowServedRevision(
      url: string,
    ): Promise<{ commit: string; version: string } | undefined> {
      const parsed = parsePackageSource(url);
      const pkg = await marketplace.findByCanonicalId(parsed.canonical);
      const latest = pkg ? pickLatestMarketplaceVersion(pkg.versions) : undefined;
      return latest ? { commit: latest.revision, version: latest.version } : undefined;
    },
  };
}
