import type { Database } from "@meridian/database";
import { marketplacePackages, marketplacePackageVersions } from "@meridian/database/schema";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import type {
  MarketplaceCatalogFields,
  MarketplacePackage,
  MarketplacePackageWithVersions,
  MarketplaceStore,
  MarketplaceVersion,
  PublishMarketplaceVersionInput,
  PublishMarketplaceVersionResult,
  UpdateMarketplacePackageInput,
} from "../ports/marketplace-store.js";

type PackageRow = typeof marketplacePackages.$inferSelect;
type VersionRow = typeof marketplacePackageVersions.$inferSelect;
type Queryable = Pick<Database, "select">;

class RollbackPublish extends Error {
  constructor(readonly result: PublishMarketplaceVersionResult) {
    super();
  }
}

function toPackage(row: PackageRow): MarketplacePackage {
  return {
    id: row.id,
    slug: row.slug,
    canonicalId: row.canonicalId,
    title: row.title,
    summary: row.summary,
    description: row.description,
    category: row.category,
    authorName: row.authorName,
    listed: row.listed,
    sortOrder: row.sortOrder,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toVersion(row: VersionRow): MarketplaceVersion {
  return {
    id: row.id,
    version: row.version,
    revision: row.revision,
    treeDigest: row.treeDigest,
    itemsSummary: row.itemsSummary,
    releaseNotes: row.releaseNotes,
    publishedAt: row.publishedAt.toISOString(),
    yankedAt: row.yankedAt ? row.yankedAt.toISOString() : null,
  };
}

function catalogUpdatePatch(catalog?: Partial<MarketplaceCatalogFields>) {
  if (!catalog) return {};
  return {
    ...(catalog.title !== undefined && { title: catalog.title }),
    ...(catalog.summary !== undefined && { summary: catalog.summary }),
    ...(catalog.description !== undefined && { description: catalog.description }),
    ...(catalog.category !== undefined && { category: catalog.category }),
    ...(catalog.authorName !== undefined && { authorName: catalog.authorName }),
    ...(catalog.listed !== undefined && { listed: catalog.listed }),
    ...(catalog.sortOrder !== undefined && { sortOrder: catalog.sortOrder }),
  };
}

async function loadVersionsByPackage(
  db: Queryable,
  packageIds: readonly string[],
  includeYanked: boolean,
): Promise<Map<string, MarketplaceVersion[]>> {
  const byPackage = new Map<string, MarketplaceVersion[]>();
  if (packageIds.length === 0) return byPackage;
  const rows = await db
    .select()
    .from(marketplacePackageVersions)
    .where(
      includeYanked
        ? inArray(marketplacePackageVersions.packageId, [...packageIds])
        : and(
            inArray(marketplacePackageVersions.packageId, [...packageIds]),
            isNull(marketplacePackageVersions.yankedAt),
          ),
    )
    .orderBy(desc(marketplacePackageVersions.publishedAt), asc(marketplacePackageVersions.version));
  for (const row of rows) {
    const list = byPackage.get(row.packageId) ?? [];
    list.push(toVersion(row));
    byPackage.set(row.packageId, list);
  }
  return byPackage;
}

export function createDrizzleMarketplaceStore(database: Database): MarketplaceStore {
  return {
    async listListed(): Promise<MarketplacePackageWithVersions[]> {
      const rows = await database
        .select()
        .from(marketplacePackages)
        .where(and(eq(marketplacePackages.listed, true), isNull(marketplacePackages.archivedAt)))
        .orderBy(asc(marketplacePackages.sortOrder), asc(marketplacePackages.title));
      const versions = await loadVersionsByPackage(
        database,
        rows.map((row) => row.id),
        false,
      );
      return rows.map((row) => ({
        ...toPackage(row),
        versions: versions.get(row.id) ?? [],
      }));
    },

    async findBySlug(slug: string): Promise<MarketplacePackageWithVersions | undefined> {
      const [row] = await database
        .select()
        .from(marketplacePackages)
        .where(eq(marketplacePackages.slug, slug))
        .limit(1);
      if (!row) return undefined;
      const versions = await loadVersionsByPackage(database, [row.id], true);
      return { ...toPackage(row), versions: versions.get(row.id) ?? [] };
    },

    async findByCanonicalId(
      canonicalId: string,
    ): Promise<MarketplacePackageWithVersions | undefined> {
      const normalized = canonicalId.toLowerCase();
      const [row] = await database
        .select()
        .from(marketplacePackages)
        .where(
          and(
            eq(marketplacePackages.canonicalId, normalized),
            isNull(marketplacePackages.archivedAt),
          ),
        )
        .limit(1);
      if (!row) return undefined;
      const versions = await loadVersionsByPackage(database, [row.id], false);
      return { ...toPackage(row), versions: versions.get(row.id) ?? [] };
    },

    async findVersionTreeDigest(
      canonicalId: string,
      revision: string,
    ): Promise<string | undefined> {
      const normalized = canonicalId.toLowerCase();
      const [row] = await database
        .select({ treeDigest: marketplacePackageVersions.treeDigest })
        .from(marketplacePackageVersions)
        .innerJoin(
          marketplacePackages,
          eq(marketplacePackageVersions.packageId, marketplacePackages.id),
        )
        .where(
          and(
            eq(marketplacePackages.canonicalId, normalized),
            eq(marketplacePackageVersions.revision, revision),
          ),
        )
        .limit(1);
      return row?.treeDigest;
    },

    async publishVersion(
      input: PublishMarketplaceVersionInput,
    ): Promise<PublishMarketplaceVersionResult> {
      const canonicalId = input.canonicalId.toLowerCase();
      try {
        return await database.transaction(async (tx) => {
          const [existing] = await tx
            .select()
            .from(marketplacePackages)
            .where(eq(marketplacePackages.slug, input.slug))
            .limit(1);

          let pkg = existing;
          let insertedNewPackage = false;

          if (!pkg) {
            const c = input.catalog;
            if (!c?.title || !c?.summary || !c?.category || !c?.authorName) {
              throw new RollbackPublish({
                ok: false,
                code: "catalog-incomplete",
                message: `New marketplace package "${input.slug}" requires title, summary, category, and authorName`,
              });
            }
            const [inserted] = await tx
              .insert(marketplacePackages)
              .values({
                slug: input.slug,
                canonicalId,
                title: c.title,
                summary: c.summary,
                description: c.description ?? "",
                category: c.category,
                authorName: c.authorName,
                listed: c.listed ?? true,
                sortOrder: c.sortOrder ?? 100,
              })
              .onConflictDoNothing()
              .returning();
            if (inserted) {
              pkg = inserted;
              insertedNewPackage = true;
            } else {
              const [raced] = await tx
                .select()
                .from(marketplacePackages)
                .where(eq(marketplacePackages.slug, input.slug))
                .limit(1);
              if (!raced) {
                throw new RollbackPublish({
                  ok: false,
                  code: "canonical-mismatch",
                  message: `Canonical address "${canonicalId}" is already owned by another package`,
                });
              }
              pkg = raced;
            }
          }

          if (pkg.canonicalId !== canonicalId) {
            throw new RollbackPublish({
              ok: false,
              code: "canonical-mismatch",
              message: `Package "${input.slug}" is bound to "${pkg.canonicalId}", not "${canonicalId}"`,
            });
          }

          const [insertedVersion] = await tx
            .insert(marketplacePackageVersions)
            .values({
              packageId: pkg.id,
              version: input.version,
              revision: input.revision,
              treeDigest: input.treeDigest,
              itemsSummary: input.itemsSummary,
              releaseNotes: input.releaseNotes ?? "",
            })
            .onConflictDoNothing({
              target: [marketplacePackageVersions.packageId, marketplacePackageVersions.version],
            })
            .returning();

          const created = Boolean(insertedVersion);
          if (!insertedVersion) {
            const [existingVersion] = await tx
              .select()
              .from(marketplacePackageVersions)
              .where(
                and(
                  eq(marketplacePackageVersions.packageId, pkg.id),
                  eq(marketplacePackageVersions.version, input.version),
                ),
              )
              .limit(1);
            if (!existingVersion || existingVersion.treeDigest !== input.treeDigest) {
              throw new RollbackPublish({
                ok: false,
                code: "version-conflict",
                message: `Version "${input.version}" of "${input.slug}" is already published with a different tree digest`,
              });
            }
          }

          if (!insertedNewPackage) {
            const patch = catalogUpdatePatch(input.catalog);
            if (Object.keys(patch).length > 0) {
              const [updated] = await tx
                .update(marketplacePackages)
                .set({ ...patch, updatedAt: new Date() })
                .where(eq(marketplacePackages.id, pkg.id))
                .returning();
              if (updated) pkg = updated;
            }
          }

          const versions = await loadVersionsByPackage(tx, [pkg.id], true);
          return {
            ok: true,
            created,
            package: { ...toPackage(pkg), versions: versions.get(pkg.id) ?? [] },
          };
        });
      } catch (error) {
        if (error instanceof RollbackPublish) return error.result;
        throw error;
      }
    },

    async updatePackage(
      slug: string,
      patch: UpdateMarketplacePackageInput,
    ): Promise<MarketplacePackageWithVersions | undefined> {
      return database.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(marketplacePackages)
          .where(eq(marketplacePackages.slug, slug))
          .limit(1);
        if (!existing) return undefined;

        let pkg = existing;
        const updates = {
          ...catalogUpdatePatch(patch),
          ...(patch.archivedAt !== undefined && {
            archivedAt: patch.archivedAt === null ? null : new Date(patch.archivedAt),
          }),
        };
        if (Object.keys(updates).length > 0) {
          const [updated] = await tx
            .update(marketplacePackages)
            .set({ ...updates, updatedAt: new Date() })
            .where(eq(marketplacePackages.id, pkg.id))
            .returning();
          if (updated) pkg = updated;
        }

        if (patch.yankVersion !== undefined) {
          await tx
            .update(marketplacePackageVersions)
            .set({ yankedAt: new Date() })
            .where(
              and(
                eq(marketplacePackageVersions.packageId, pkg.id),
                eq(marketplacePackageVersions.version, patch.yankVersion),
                isNull(marketplacePackageVersions.yankedAt),
              ),
            );
        }

        const versions = await loadVersionsByPackage(tx, [pkg.id], true);
        return { ...toPackage(pkg), versions: versions.get(pkg.id) ?? [] };
      });
    },
  };
}
