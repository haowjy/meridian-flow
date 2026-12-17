import type { MarketplaceStore } from "../ports/marketplace-store.js";
import type { MarketplacePublisher } from "./marketplace-publish.js";

export type CuratedPackageEntry = {
  slug: string;
  githubUrl: string;
  ref?: string;
  subpath?: string;
  title: string;
  summary: string;
  description?: string;
  category: string;
  authorName: string;
  listed?: boolean;
  sortOrder?: number;
};

export type SyncCuratedResult = {
  published: string[];
  upToDate: string[];
  skipped: string[];
  failed: string[];
};

/** Syncs missing curated entries always, and refreshes existing ones when a GitHub token is set. */
export async function syncCuratedPackages(input: {
  entries: readonly CuratedPackageEntry[];
  marketplaceStore: MarketplaceStore;
  publisher: MarketplacePublisher;
  hasGithubToken: boolean;
  onError: (slug: string, error: unknown) => void;
}): Promise<SyncCuratedResult> {
  const { entries, marketplaceStore, publisher, hasGithubToken, onError } = input;
  const published: string[] = [];
  const upToDate: string[] = [];
  const skipped: string[] = [];
  const failed: string[] = [];

  for (const entry of entries) {
    try {
      const existing = await marketplaceStore.findBySlug(entry.slug);
      if (existing && existing.versions.length > 0 && !hasGithubToken) {
        skipped.push(entry.slug);
        continue;
      }

      const result = await publisher.syncFromGithub({
        slug: entry.slug,
        githubUrl: entry.githubUrl,
        ...(entry.ref !== undefined ? { ref: entry.ref } : {}),
        ...(entry.subpath !== undefined ? { subpath: entry.subpath } : {}),
        catalog: {
          title: entry.title,
          summary: entry.summary,
          ...(entry.description !== undefined ? { description: entry.description } : {}),
          category: entry.category,
          authorName: entry.authorName,
          ...(entry.listed !== undefined ? { listed: entry.listed } : {}),
          ...(entry.sortOrder !== undefined ? { sortOrder: entry.sortOrder } : {}),
        },
      });

      if (result.status === "published") {
        if (result.created) published.push(entry.slug);
        else upToDate.push(entry.slug);
      } else {
        failed.push(entry.slug);
        onError(entry.slug, new Error(`${result.code}: ${result.message}`));
      }
    } catch (error) {
      failed.push(entry.slug);
      onError(entry.slug, error);
    }
  }

  return { published, upToDate, skipped, failed };
}
