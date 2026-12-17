import {
  type AdminPublishResponse,
  adminPublishUploadMetadataSchema,
  adminSyncGithubRequestSchema,
  MAX_IMPORT_UPLOAD_BYTES,
} from "@meridian/contracts/agents";
import { serializeTransport } from "@meridian/contracts/protocol";
import {
  assertBodySize,
  createError,
  defineEventHandler,
  getRequestHeader,
  readBody,
} from "nitro/h3";
import {
  createFetchBudget,
  type MarketplacePublishResult,
  readUploadedPackage,
} from "../../../../../domains/packages/index.js";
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

  const contentType = getRequestHeader(event, "content-type");
  const multipart = contentType?.startsWith("multipart/form-data") ? contentType : undefined;

  if (multipart) {
    await assertBodySize(event, MAX_METADATA_BYTES + MAX_IMPORT_UPLOAD_BYTES);
    const form = await new Response(event.req.body, {
      headers: { "Content-Type": multipart },
    })
      .formData()
      .catch((cause: unknown) => {
        if (!(cause instanceof TypeError)) throw cause;
        throw createError({ statusCode: 400, message: "Invalid multipart upload" });
      });

    const rawMetadata = form.get("request");
    let metadataInput: unknown;
    try {
      if (typeof rawMetadata !== "string") throw new Error();
      metadataInput = JSON.parse(rawMetadata);
    } catch {
      throw createError({ statusCode: 400, message: "Invalid publish metadata" });
    }

    const parsed = adminPublishUploadMetadataSchema.safeParse(metadataInput);
    if (!parsed.success) {
      throw createError({
        statusCode: 400,
        message: parsed.error.issues[0]?.message ?? "Invalid publish metadata",
      });
    }

    const file = form.get("archive");
    if (!file || typeof file === "string") {
      throw createError({ statusCode: 400, message: "Expected ZIP archive field" });
    }
    if (file.size > MAX_IMPORT_UPLOAD_BYTES) {
      throw createError({ statusCode: 413, message: "ZIP upload is too large" });
    }

    const unpacked = await readUploadedPackage(
      {
        name: file.name || `${parsed.data.slug}.zip`,
        bytes: Buffer.from(await file.arrayBuffer()),
      },
      createFetchBudget(),
    );
    if (!unpacked.ok) {
      throw createError({
        statusCode: 422,
        message: unpacked.error.message,
        data: { code: unpacked.error.code },
      });
    }

    const result = await app.marketplace.publishTree({
      slug: parsed.data.slug,
      version: parsed.data.version,
      files: unpacked.tree.files,
      dropped: unpacked.tree.dropped,
      catalog: catalogFieldsFrom(parsed.data),
      releaseNotes: parsed.data.releaseNotes,
    });
    return serializeTransport(respond(result));
  }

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
    subpath: parsed.data.subpath,
    version: parsed.data.version,
    catalog: catalogFieldsFrom(parsed.data),
    releaseNotes: parsed.data.releaseNotes,
  });
  return serializeTransport(respond(result));
});
