import { z } from "zod";
import { agentsLevelSchema } from "./save.js";

export const marketplaceSlugSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "Slug must be lowercase alphanumeric with hyphens");

export const marketplaceItemSummarySchema = z.object({
  kind: z.enum(["agent", "skill"]),
  name: z.string(),
  description: z.string(),
});
export type MarketplaceItemSummary = z.infer<typeof marketplaceItemSummarySchema>;

export const marketplaceInstalledEntrySchema = z.object({
  level: agentsLevelSchema,
  folder: z.string(),
  version: z.string().nullable(),
  updateAvailable: z.boolean(),
  asDependency: z.boolean().optional(),
});
export type MarketplaceInstalledEntry = z.infer<typeof marketplaceInstalledEntrySchema>;

export const curatedMarketplaceCardSchema = z.object({
  slug: z.string(),
  url: z.string(),
  title: z.string(),
  summary: z.string(),
  category: z.string(),
  authorName: z.string(),
  sortOrder: z.number().int(),
  latestVersion: z.string(),
  publishedAt: z.string(),
  items: z.array(marketplaceItemSummarySchema),
  installed: z.array(marketplaceInstalledEntrySchema),
});
export type CuratedMarketplaceCard = z.infer<typeof curatedMarketplaceCardSchema>;

export const marketplaceCatalogResponseSchema = z.object({
  packages: z.array(curatedMarketplaceCardSchema),
});
export type MarketplaceCatalogResponse = z.infer<typeof marketplaceCatalogResponseSchema>;

export const marketplaceVersionEntrySchema = z.object({
  version: z.string(),
  revision: z.string(),
  releaseNotes: z.string(),
  publishedAt: z.string(),
});
export type MarketplaceVersionEntry = z.infer<typeof marketplaceVersionEntrySchema>;

export const marketplacePackageDetailSchema = z.object({
  slug: z.string(),
  url: z.string(),
  title: z.string(),
  summary: z.string(),
  description: z.string(),
  category: z.string(),
  authorName: z.string(),
  sortOrder: z.number().int(),
  latestVersion: z.string().nullable(),
  publishedAt: z.string().nullable(),
  releaseNotes: z.string(),
  versions: z.array(marketplaceVersionEntrySchema),
  items: z.array(marketplaceItemSummarySchema),
  installed: z.array(marketplaceInstalledEntrySchema),
  archivedAt: z.string().nullable(),
});
export type MarketplacePackageDetail = z.infer<typeof marketplacePackageDetailSchema>;

const marketplaceCatalogOptionalFields = {
  title: z.string().min(1).optional(),
  summary: z.string().min(1).optional(),
  description: z.string().optional(),
  category: z.string().min(1).optional(),
  authorName: z.string().min(1).optional(),
  listed: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
};

export const adminPublishUploadMetadataSchema = z.strictObject({
  slug: marketplaceSlugSchema,
  version: z.string().min(1),
  releaseNotes: z.string().optional(),
  ...marketplaceCatalogOptionalFields,
});
export type AdminPublishUploadMetadata = z.infer<typeof adminPublishUploadMetadataSchema>;

export const adminSyncGithubRequestSchema = z.strictObject({
  slug: marketplaceSlugSchema,
  githubUrl: z.string().min(1),
  ref: z.string().min(1).optional(),
  subpath: z.string().optional(),
  version: z.string().min(1).optional(),
  releaseNotes: z.string().optional(),
  ...marketplaceCatalogOptionalFields,
});
export type AdminSyncGithubRequest = z.infer<typeof adminSyncGithubRequestSchema>;

export const adminPublishResponseSchema = z.object({
  created: z.boolean(),
  slug: z.string(),
  url: z.string(),
  version: z.string(),
  revision: z.string(),
  treeDigest: z.string(),
  itemsCount: z.number().int(),
  warnings: z.array(z.string()),
});
export type AdminPublishResponse = z.infer<typeof adminPublishResponseSchema>;

export const adminPatchPackageRequestSchema = z.strictObject({
  ...marketplaceCatalogOptionalFields,
  archivedAt: z.iso.datetime().nullable().optional(),
  yankVersion: z.string().min(1).optional(),
});
export type AdminPatchPackageRequest = z.infer<typeof adminPatchPackageRequestSchema>;

export const adminPackageResponseSchema = z.object({
  slug: z.string(),
  url: z.string(),
  title: z.string(),
  summary: z.string(),
  description: z.string(),
  category: z.string(),
  authorName: z.string(),
  listed: z.boolean(),
  sortOrder: z.number().int(),
  archivedAt: z.string().nullable(),
  versions: z.array(
    marketplaceVersionEntrySchema.extend({
      treeDigest: z.string(),
      yankedAt: z.string().nullable(),
    }),
  ),
});
export type AdminPackageResponse = z.infer<typeof adminPackageResponseSchema>;
