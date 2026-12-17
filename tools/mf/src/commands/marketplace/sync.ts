import { adminPublishResponseSchema } from "@meridian/contracts/agents";
import curatedEntries from "../../../../../apps/server/server/domains/packages/curated.json" with {
  type: "json",
};
import { EXIT, usageError } from "../../core/cli-error";
import { type CommandSpec, flag, requirePositional, stringOption } from "../../core/command";
import { jsonResponse } from "../../core/session";
import {
  formatPublishResult,
  marketplaceCatalogOptions,
  readAdminToken,
  readCatalogOptions,
} from "./shared";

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

export const marketplaceSyncCommand: CommandSpec = {
  path: ["marketplace", "sync"],
  summary: "Sync a GitHub repository (or all curated entries) into the curated marketplace",
  args: "[<github-url>]",
  route: "POST /api/agents/marketplace/admin/publish",
  options: {
    all: { type: "boolean", description: "Sync every entry in curated.json" },
    slug: { type: "string", description: "Package slug (defaults to lowercase repo name)" },
    ref: {
      type: "string",
      description: "Git tag, branch, or commit SHA (defaults to newest semver tag)",
    },
    subpath: { type: "string", description: "Subdirectory inside the repository" },
    version: { type: "string", description: "Explicit strict semver version without leading v" },
    ...marketplaceCatalogOptions,
  },
  examples: [
    "./mf marketplace sync https://github.com/haowjy/creative-writing-skills",
    "./mf marketplace sync https://github.com/haowjy/creative-writing-skills --ref v0.12.7",
    "./mf marketplace sync --all",
  ],
  async run(ctx) {
    const token = readAdminToken(ctx);
    const syncAll = flag(ctx, "all");

    if (syncAll) {
      if (ctx.positionals.length > 0) {
        throw usageError("Cannot pass <github-url> with --all.");
      }
      const session = await ctx.session();
      let failures = 0;
      for (const entry of curatedEntries) {
        try {
          const result = await session.request(
            "POST",
            "/api/agents/marketplace/admin/publish",
            entry,
            {
              timeoutMs: 120_000,
              headers: { authorization: `Bearer ${token}` },
              decode: jsonResponse(adminPublishResponseSchema),
            },
          );
          ctx.out.result(result, formatPublishResult);
        } catch (error) {
          failures += 1;
          const message = error instanceof Error ? error.message : String(error);
          ctx.out.record(
            { type: "error", slug: entry.slug, message },
            `FAIL ${entry.slug}: ${message}`,
            "err",
          );
        }
      }
      return failures > 0 ? EXIT.failed : undefined;
    }

    const githubUrl = requirePositional(ctx, 0, "<github-url>");
    const slug = stringOption(ctx, "slug") ?? inferSlugFromGithubUrl(githubUrl);
    const ref = stringOption(ctx, "ref");
    const subpath = stringOption(ctx, "subpath");
    const version = stringOption(ctx, "version");

    const payload = {
      slug,
      githubUrl,
      ...(ref !== undefined ? { ref } : {}),
      ...(subpath !== undefined ? { subpath } : {}),
      ...(version !== undefined ? { version } : {}),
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
