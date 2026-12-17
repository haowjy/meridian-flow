import {
  type AdminPublishResponse,
  adminSyncGithubRequestSchema,
} from "@meridian/contracts/agents";
import { serializeTransport } from "@meridian/contracts/protocol";
import { assertBodySize, createError, defineEventHandler, readBody } from "nitro/h3";
import type { MarketplacePublishResult } from "../../../../../domains/packages/index.js";
import { getApp } from "../../../../../lib/app.js";
import { requireMarketplaceAdmin } from "../../../../../lib/marketplace-admin-auth.js";

const MAX_METADATA_BYTES = 2 * 1024 * 1024;

function catalogFieldsFrom(input: {
  title?: string;
  summary?: string;
  description?: string;
  category?: string;
  authorName?: string;
  listed?: boolean;
  sortOrder?: number;
}) {
  const catalog = {
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.summary !== undefined ? { summary: input.summary } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.category !== undefined ? { category: input.category } : {}),
    ...(input.authorName !== undefined ? { authorName: input.authorName } : {}),
    ...(input.listed !== undefined ? { listed: input.listed } : {}),
    ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
  };
  return Object.keys(catalog).length > 0 ? catalog : undefined;
}

function respond(result: MarketplacePublishResult): AdminPublishResponse {
  if (result.status === "conflict") {
    throw createError({
      statusCode: 409,
      message: result.message,
      data: { code: result.code },
    });
  }
  if (result.status === "refused") {
    throw createError({
      statusCode: 422,
      message: result.message,
      data: { code: result.code },
    });
  }
  return {
    created: result.created,
    slug: result.package.slug,
    url: `https://${result.package.canonicalId}`,
    version: result.version,
    revision: result.revision,
    treeDigest: result.treeDigest,
    itemsCount: result.itemsSummary.length,
    warnings: result.warnings,
  };
}

export default defineEventHandler(async (event) => {
  const app = await getApp();
  requireMarketplaceAdmin(event, app.marketplace.adminToken);

  await assertBodySize(event, MAX_METADATA_BYTES);
  const body = await readBody(event);
  const parsed = adminSyncGithubRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      message: parsed.error.issues[0]?.message ?? "Invalid sync request",
    });
  }

  const result = await app.marketplace.syncFromGithub({
    slug: parsed.data.slug,
    githubUrl: parsed.data.githubUrl,
    ref: parsed.data.ref,
    catalog: catalogFieldsFrom(parsed.data),
    releaseNotes: parsed.data.releaseNotes,
  });
  return serializeTransport(respond(result));
});
