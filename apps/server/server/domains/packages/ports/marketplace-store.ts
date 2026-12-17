export type MarketplaceItemSummary = {
  kind: "agent" | "skill";
  name: string;
  description: string;
};

export type MarketplacePackage = {
  id: string;
  slug: string;
  /** Lowercase address without a scheme: `github.com/<owner>/<repo>` or `packages.meridian-flow.com/<slug>`. */
  canonicalId: string;
  title: string;
  summary: string;
  description: string;
  category: string;
  authorName: string;
  listed: boolean;
  sortOrder: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type MarketplaceVersion = {
  id: string;
  version: string;
  /** 40-hex commit for github.com/* packages, 64-hex tree digest for Flow-hosted ones. */
  revision: string;
  treeDigest: string;
  itemsSummary: MarketplaceItemSummary[];
  releaseNotes: string;
  publishedAt: string;
  yankedAt: string | null;
};

export type MarketplacePackageWithVersions = MarketplacePackage & {
  versions: MarketplaceVersion[];
};

export type MarketplaceCatalogFields = {
  title: string;
  summary: string;
  description?: string;
  category: string;
  authorName: string;
  listed?: boolean;
  sortOrder?: number;
};

export type PublishMarketplaceVersionInput = {
  slug: string;
  /** Required when the slug is new; must match the existing row otherwise. */
  canonicalId: string;
  version: string;
  revision: string;
  treeDigest: string;
  itemsSummary: MarketplaceItemSummary[];
  releaseNotes?: string;
  /** Required in full for a new slug; on an existing slug only the given fields change. */
  catalog?: Partial<MarketplaceCatalogFields>;
};

export type PublishMarketplaceVersionResult =
  | { ok: true; created: boolean; package: MarketplacePackageWithVersions }
  | {
      ok: false;
      code: "version-conflict" | "canonical-mismatch" | "catalog-incomplete";
      message: string;
    };

export type UpdateMarketplacePackageInput = Partial<
  Omit<MarketplaceCatalogFields, "authorName"> & { authorName: string }
> & {
  archivedAt?: string | null;
  yankVersion?: string;
};

export interface MarketplaceStore {
  /** Listed, non-archived packages with their non-yanked versions. */
  listListed(): Promise<MarketplacePackageWithVersions[]>;

  /** Any package by slug, with every version (yanked included) for detail and admin views. */
  findBySlug(slug: string): Promise<MarketplacePackageWithVersions | undefined>;

  /** The non-archived package at this address, with its non-yanked versions. */
  findByCanonicalId(canonicalId: string): Promise<MarketplacePackageWithVersions | undefined>;

  /** Includes yanked versions and archived packages, so retained installs keep resolving. */
  findVersionTreeDigest(canonicalId: string, revision: string): Promise<string | undefined>;

  /** The same (slug, version, treeDigest) is a no-op; the same (slug, version) with another digest is a conflict. */
  publishVersion(input: PublishMarketplaceVersionInput): Promise<PublishMarketplaceVersionResult>;

  updatePackage(
    slug: string,
    patch: UpdateMarketplacePackageInput,
  ): Promise<MarketplacePackageWithVersions | undefined>;
}
