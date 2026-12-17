import type {
  AgentPackageStatus,
  CuratedMarketplaceCard,
  MarketplaceCatalogResponse,
  MarketplaceInstalledEntry,
  MarketplacePackageDetail,
} from "@meridian/contracts/agents";
import type { MarketplaceStore, MarketplaceVersion } from "../ports/marketplace-store.js";
import { selectVersion } from "./mars.js";
import { pickLatestMarketplaceVersion } from "./package-source-router.js";

function normalizeCanonicalId(rawUrl: string): string {
  return rawUrl
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

function isUpdateAvailable(
  installed: NonNullable<AgentPackageStatus["import"]>,
  latest: MarketplaceVersion | undefined,
): boolean {
  if (!latest) return false;
  if (installed.commit === latest.revision) return false;
  if (!installed.version) return true;
  if (installed.version.replace(/^v/, "") === latest.version) return false;
  const choice = selectVersion({
    available: [latest.version, installed.version],
    constraints: [],
  });
  return "tag" in choice && choice.tag === latest.version;
}

function matchInstalled(
  canonicalId: string,
  latest: MarketplaceVersion | undefined,
  packages: readonly AgentPackageStatus[],
): MarketplaceInstalledEntry[] {
  const matches: MarketplaceInstalledEntry[] = [];
  for (const pkg of packages) {
    if (pkg.state === "removed" || !pkg.import?.url) continue;
    if (normalizeCanonicalId(pkg.import.url) !== canonicalId) continue;
    matches.push({
      level: pkg.level,
      folder: pkg.folder,
      version: pkg.import.version,
      updateAvailable: isUpdateAvailable(pkg.import, latest),
      ...(pkg.import.chosen ? {} : { asDependency: true }),
    });
  }
  return matches;
}

export type MarketplaceCatalog = ReturnType<typeof createMarketplaceCatalog>;

export function createMarketplaceCatalog(marketplaceStore: MarketplaceStore) {
  return {
    async listCatalog(
      packages: readonly AgentPackageStatus[],
    ): Promise<MarketplaceCatalogResponse> {
      const listed = await marketplaceStore.listListed();
      const cards: CuratedMarketplaceCard[] = [];
      for (const pkg of listed) {
        const latest = pickLatestMarketplaceVersion(pkg.versions);
        if (!latest) continue;
        cards.push({
          slug: pkg.slug,
          url: `https://${pkg.canonicalId}`,
          title: pkg.title,
          summary: pkg.summary,
          category: pkg.category,
          authorName: pkg.authorName,
          sortOrder: pkg.sortOrder,
          latestVersion: latest.version,
          publishedAt: latest.publishedAt,
          items: latest.itemsSummary,
          installed: matchInstalled(pkg.canonicalId, latest, packages),
        });
      }
      return { packages: cards };
    },

    async getPackageDetail(
      slug: string,
      packages: readonly AgentPackageStatus[],
    ): Promise<MarketplacePackageDetail | undefined> {
      const pkg = await marketplaceStore.findBySlug(slug);
      if (!pkg) return undefined;
      const activeVersions = pkg.versions
        .filter((entry) => entry.yankedAt === null)
        .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
      const latest = pickLatestMarketplaceVersion(activeVersions);
      return {
        slug: pkg.slug,
        url: `https://${pkg.canonicalId}`,
        title: pkg.title,
        summary: pkg.summary,
        description: pkg.description,
        category: pkg.category,
        authorName: pkg.authorName,
        sortOrder: pkg.sortOrder,
        latestVersion: latest?.version ?? null,
        publishedAt: latest?.publishedAt ?? null,
        releaseNotes: latest?.releaseNotes ?? "",
        versions: activeVersions.map((entry) => ({
          version: entry.version,
          revision: entry.revision,
          releaseNotes: entry.releaseNotes,
          publishedAt: entry.publishedAt,
        })),
        items: latest?.itemsSummary ?? [],
        installed: matchInstalled(pkg.canonicalId, latest, packages),
        archivedAt: pkg.archivedAt,
      };
    },
  };
}
