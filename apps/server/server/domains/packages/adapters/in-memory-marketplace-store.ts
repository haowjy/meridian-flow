import { randomUUID } from "node:crypto";
import type {
  MarketplacePackage,
  MarketplacePackageWithVersions,
  MarketplaceStore,
  MarketplaceVersion,
  PublishMarketplaceVersionInput,
  PublishMarketplaceVersionResult,
  UpdateMarketplacePackageInput,
} from "../ports/marketplace-store.js";

type StoredEntry = {
  pkg: MarketplacePackage;
  versions: MarketplaceVersion[];
};

function cloneVersions(versions: readonly MarketplaceVersion[], includeYanked: boolean) {
  return versions
    .filter((version) => includeYanked || version.yankedAt === null)
    .map((version) => ({
      ...version,
      itemsSummary: version.itemsSummary.map((item) => ({ ...item })),
    }));
}

function toResult(entry: StoredEntry, includeYanked: boolean): MarketplacePackageWithVersions {
  return {
    ...entry.pkg,
    versions: cloneVersions(entry.versions, includeYanked),
  };
}

export function createInMemoryMarketplaceStore(): MarketplaceStore {
  const bySlug = new Map<string, StoredEntry>();
  const slugByCanonical = new Map<string, string>();

  return {
    async listListed(): Promise<MarketplacePackageWithVersions[]> {
      return [...bySlug.values()]
        .filter(({ pkg }) => pkg.listed && pkg.archivedAt === null)
        .sort((a, b) => a.pkg.sortOrder - b.pkg.sortOrder || a.pkg.title.localeCompare(b.pkg.title))
        .map((entry) => toResult(entry, false));
    },

    async findBySlug(slug: string): Promise<MarketplacePackageWithVersions | undefined> {
      const entry = bySlug.get(slug);
      return entry ? toResult(entry, true) : undefined;
    },

    async findByCanonicalId(
      canonicalId: string,
    ): Promise<MarketplacePackageWithVersions | undefined> {
      const slug = slugByCanonical.get(canonicalId.toLowerCase());
      if (!slug) return undefined;
      const entry = bySlug.get(slug);
      if (!entry || entry.pkg.archivedAt !== null) return undefined;
      return toResult(entry, false);
    },

    async findVersionTreeDigest(
      canonicalId: string,
      revision: string,
    ): Promise<string | undefined> {
      const slug = slugByCanonical.get(canonicalId.toLowerCase());
      if (!slug) return undefined;
      const entry = bySlug.get(slug);
      return entry?.versions.find((version) => version.revision === revision)?.treeDigest;
    },

    async publishVersion(
      input: PublishMarketplaceVersionInput,
    ): Promise<PublishMarketplaceVersionResult> {
      const canonicalId = input.canonicalId.toLowerCase();
      const now = new Date().toISOString();
      let entry = bySlug.get(input.slug);
      let isNew = false;

      if (!entry) {
        const owner = slugByCanonical.get(canonicalId);
        if (owner && owner !== input.slug) {
          return {
            ok: false,
            code: "canonical-mismatch",
            message: `Canonical address "${canonicalId}" is already owned by another package`,
          };
        }
        const c = input.catalog;
        if (!c?.title || !c?.summary || !c?.category || !c?.authorName) {
          return {
            ok: false,
            code: "catalog-incomplete",
            message: `New marketplace package "${input.slug}" requires title, summary, category, and authorName`,
          };
        }
        entry = {
          pkg: {
            id: randomUUID(),
            slug: input.slug,
            canonicalId,
            title: c.title,
            summary: c.summary,
            description: c.description ?? "",
            category: c.category,
            authorName: c.authorName,
            listed: c.listed ?? true,
            sortOrder: c.sortOrder ?? 100,
            archivedAt: null,
            createdAt: now,
            updatedAt: now,
          },
          versions: [],
        };
        isNew = true;
      } else if (entry.pkg.canonicalId !== canonicalId) {
        return {
          ok: false,
          code: "canonical-mismatch",
          message: `Package "${input.slug}" is bound to "${entry.pkg.canonicalId}", not "${canonicalId}"`,
        };
      }

      const existingVersion = entry.versions.find((v) => v.version === input.version);
      if (existingVersion) {
        if (existingVersion.treeDigest !== input.treeDigest) {
          return {
            ok: false,
            code: "version-conflict",
            message: `Version "${input.version}" of "${input.slug}" is already published with a different tree digest`,
          };
        }
      } else {
        entry.versions.unshift({
          id: randomUUID(),
          version: input.version,
          revision: input.revision,
          treeDigest: input.treeDigest,
          itemsSummary: input.itemsSummary.map((item) => ({ ...item })),
          releaseNotes: input.releaseNotes ?? "",
          publishedAt: now,
          yankedAt: null,
        });
      }

      if (isNew) {
        bySlug.set(input.slug, entry);
        slugByCanonical.set(canonicalId, input.slug);
      } else if (input.catalog) {
        const c = input.catalog;
        let changed = false;
        if (c.title !== undefined) {
          entry.pkg.title = c.title;
          changed = true;
        }
        if (c.summary !== undefined) {
          entry.pkg.summary = c.summary;
          changed = true;
        }
        if (c.description !== undefined) {
          entry.pkg.description = c.description;
          changed = true;
        }
        if (c.category !== undefined) {
          entry.pkg.category = c.category;
          changed = true;
        }
        if (c.authorName !== undefined) {
          entry.pkg.authorName = c.authorName;
          changed = true;
        }
        if (c.listed !== undefined) {
          entry.pkg.listed = c.listed;
          changed = true;
        }
        if (c.sortOrder !== undefined) {
          entry.pkg.sortOrder = c.sortOrder;
          changed = true;
        }
        if (changed) entry.pkg.updatedAt = now;
      }

      return { ok: true, created: !existingVersion, package: toResult(entry, true) };
    },

    async updatePackage(
      slug: string,
      patch: UpdateMarketplacePackageInput,
    ): Promise<MarketplacePackageWithVersions | undefined> {
      const entry = bySlug.get(slug);
      if (!entry) return undefined;
      const now = new Date().toISOString();
      let changed = false;
      if (patch.title !== undefined) {
        entry.pkg.title = patch.title;
        changed = true;
      }
      if (patch.summary !== undefined) {
        entry.pkg.summary = patch.summary;
        changed = true;
      }
      if (patch.description !== undefined) {
        entry.pkg.description = patch.description;
        changed = true;
      }
      if (patch.category !== undefined) {
        entry.pkg.category = patch.category;
        changed = true;
      }
      if (patch.authorName !== undefined) {
        entry.pkg.authorName = patch.authorName;
        changed = true;
      }
      if (patch.listed !== undefined) {
        entry.pkg.listed = patch.listed;
        changed = true;
      }
      if (patch.sortOrder !== undefined) {
        entry.pkg.sortOrder = patch.sortOrder;
        changed = true;
      }
      if (patch.archivedAt !== undefined) {
        entry.pkg.archivedAt = patch.archivedAt;
        changed = true;
      }
      if (changed) entry.pkg.updatedAt = now;

      if (patch.yankVersion !== undefined) {
        const target = entry.versions.find((v) => v.version === patch.yankVersion);
        if (target && target.yankedAt === null) target.yankedAt = now;
      }
      return toResult(entry, true);
    },
  };
}
