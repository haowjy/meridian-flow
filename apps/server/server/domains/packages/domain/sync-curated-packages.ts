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
  failed: string[];
};

/** Publishes each curated entry's newest semver tag; failures go to onError and never throw. */
export async function syncCuratedPackages(input: {
  entries: readonly CuratedPackageEntry[];
  publisher: MarketplacePublisher;
  onError: (slug: string, error: unknown) => void;
}): Promise<SyncCuratedResult> {
  const { entries, publisher, onError } = input;
  const published: string[] = [];
  const upToDate: string[] = [];
  const failed: string[] = [];

  for (const entry of entries) {
    try {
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

  return { published, upToDate, failed };
}
