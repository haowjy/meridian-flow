import { type AdminPublishResponse, adminPublishResponseSchema } from "@meridian/contracts/agents";
import { usageError } from "../../core/cli-error";
import {
  type CommandContext,
  type CommandSpec,
  flag,
  requirePositional,
  stringOption,
} from "../../core/command";
import { jsonResponse } from "../../core/session";

function inferSlugFromGithubUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw usageError(`Not a valid URL: ${rawUrl}`);
  }
  const segments = parsed.pathname.split("/").filter(Boolean);
  const repo = segments[1]?.replace(/\.git$/i, "").toLowerCase();
  if (!repo) throw usageError(`Cannot infer --slug from ${rawUrl}; pass --slug explicitly.`);
  return repo;
}

function readAdminToken(ctx: CommandContext): string {
  const token = ctx.env.FLOW_MARKETPLACE_ADMIN_TOKEN?.trim();
  if (!token) {
    throw usageError("FLOW_MARKETPLACE_ADMIN_TOKEN must be set in the environment.");
  }
  return token;
}

function readCatalogOptions(ctx: CommandContext) {
  const title = stringOption(ctx, "title");
  const summary = stringOption(ctx, "summary");
  const description = stringOption(ctx, "description");
  const category = stringOption(ctx, "category");
  const authorName = stringOption(ctx, "author");
  const unlisted = flag(ctx, "unlisted");
  const sortOrderRaw = stringOption(ctx, "sort-order");
  const releaseNotes = stringOption(ctx, "release-notes");

  let sortOrder: number | undefined;
  if (sortOrderRaw !== undefined) {
    sortOrder = Number(sortOrderRaw);
    if (!Number.isInteger(sortOrder)) {
      throw usageError(`--sort-order must be an integer, got "${sortOrderRaw}".`);
    }
  }

  return {
    ...(title !== undefined ? { title } : {}),
    ...(summary !== undefined ? { summary } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(category !== undefined ? { category } : {}),
    ...(authorName !== undefined ? { authorName } : {}),
    ...(unlisted ? { listed: false } : {}),
    ...(sortOrder !== undefined ? { sortOrder } : {}),
    ...(releaseNotes !== undefined ? { releaseNotes } : {}),
  };
}

function formatPublishResult(result: AdminPublishResponse): string {
  const verb = result.created ? "Published" : "Up to date";
  return [
    `${verb} ${result.slug}@${result.version} (${result.url})`,
    `revision: ${result.revision}`,
    `tree: ${result.treeDigest}`,
    `items: ${result.itemsCount}`,
    ...result.warnings.map((warning) => `warn: ${warning}`),
  ].join("\n");
}

export const marketplaceSyncCommand: CommandSpec = {
  path: ["marketplace", "sync"],
  summary: "Sync a GitHub repository into the curated marketplace",
  args: "<github-url>",
  route: "POST /api/agents/marketplace/admin/publish",
  options: {
    slug: { type: "string", description: "Package slug (defaults to lowercase repo name)" },
    ref: {
      type: "string",
      description: "Semver git tag (defaults to newest semver tag)",
    },
    title: { type: "string", description: "Display title (required on first publish)" },
    summary: {
      type: "string",
      description: "One-line Discover card summary (required on first publish)",
    },
    description: { type: "string", description: "Optional Markdown detail description" },
    category: { type: "string", description: "Catalog category (required on first publish)" },
    author: { type: "string", description: "Display author name (required on first publish)" },
    unlisted: { type: "boolean", description: "Hide from Discover (dependency-only pack)" },
    "sort-order": { type: "string", description: "Curated Discover sort order (integer)" },
    "release-notes": { type: "string", description: "Release notes for this version" },
  },
  examples: [
    "./mf marketplace sync https://github.com/haowjy/creative-writing-skills",
    "./mf marketplace sync https://github.com/haowjy/creative-writing-skills --ref v0.12.7",
  ],
  async run(ctx) {
    const token = readAdminToken(ctx);
    const githubUrl = requirePositional(ctx, 0, "<github-url>");
    const slug = stringOption(ctx, "slug") ?? inferSlugFromGithubUrl(githubUrl);
    const ref = stringOption(ctx, "ref");

    const payload = {
      slug,
      githubUrl,
      ...(ref !== undefined ? { ref } : {}),
      ...readCatalogOptions(ctx),
    };

    const session = await ctx.session();
    const result = await session.request("POST", "/api/agents/marketplace/admin/publish", payload, {
      timeoutMs: 120_000,
      headers: { authorization: `Bearer ${token}` },
      decode: jsonResponse(adminPublishResponseSchema),
    });

    ctx.out.result(result, formatPublishResult);
  },
};
