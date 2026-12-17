import {
  type AdminPackageResponse,
  adminPatchPackageRequestSchema,
} from "@meridian/contracts/agents";
import { serializeTransport } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, getRouterParam, readBody } from "nitro/h3";
import { getApp } from "../../../../../../lib/app.js";
import { requireMarketplaceAdmin } from "../../../../../../lib/marketplace-admin-auth.js";

export default defineEventHandler(async (event) => {
  const app = await getApp();
  requireMarketplaceAdmin(event, app.marketplace.adminToken);

  const slug = getRouterParam(event, "slug") ?? "";
  const body = await readBody(event);
  const parsed = adminPatchPackageRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      message: parsed.error.issues[0]?.message ?? "Invalid package patch",
    });
  }

  const updated = await app.marketplace.updatePackage(slug, parsed.data);
  if (!updated) throw createError({ statusCode: 404, message: "Package not found" });

  const response: AdminPackageResponse = {
    slug: updated.slug,
    url: `https://${updated.canonicalId}`,
    title: updated.title,
    summary: updated.summary,
    description: updated.description,
    category: updated.category,
    authorName: updated.authorName,
    listed: updated.listed,
    sortOrder: updated.sortOrder,
    archivedAt: updated.archivedAt,
    versions: updated.versions.map((entry) => ({
      version: entry.version,
      revision: entry.revision,
      treeDigest: entry.treeDigest,
      releaseNotes: entry.releaseNotes,
      publishedAt: entry.publishedAt,
      yankedAt: entry.yankedAt,
    })),
  };
  return serializeTransport(response);
});
