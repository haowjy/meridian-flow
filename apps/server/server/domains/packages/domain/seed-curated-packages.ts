import type { MarketplaceStore } from "../ports/marketplace-store.js";
import type { MarketplacePublisher } from "./marketplace-publish.js";

export type CuratedSeedEntry = {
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

export type SeedCuratedResult = {
  seeded: string[];
  skipped: string[];
  failed: string[];
};

/** Syncs every curated entry that has no version yet, logging failures without throwing. */
export async function seedCuratedPackages(input: {
  entries: readonly CuratedSeedEntry[];
  marketplaceStore: MarketplaceStore;
  publisher: MarketplacePublisher;
  onError: (slug: string, error: unknown) => void;
}): Promise<SeedCuratedResult> {
  const { entries, marketplaceStore, publisher, onError } = input;
  const seeded: string[] = [];
  const skipped: string[] = [];
  const failed: string[] = [];

  for (const entry of entries) {
    try {
      const existing = await marketplaceStore.findBySlug(entry.slug);
      if (existing && existing.versions.length > 0) {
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
        seeded.push(entry.slug);
      } else {
        failed.push(entry.slug);
        onError(entry.slug, new Error(`${result.code}: ${result.message}`));
      }
    } catch (error) {
      failed.push(entry.slug);
      onError(entry.slug, error);
    }
  }

  return { seeded, skipped, failed };
}
