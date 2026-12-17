import { z } from "zod";

export const marketplaceSlugSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "Slug must be lowercase alphanumeric with hyphens");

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
