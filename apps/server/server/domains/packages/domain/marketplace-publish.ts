import type {
  MarketplaceCatalogFields,
  MarketplaceItemSummary,
  MarketplacePackageWithVersions,
  MarketplaceStore,
} from "../ports/marketplace-store.js";
import {
  FetchBudgetError,
  type FetchedTree,
  PackageFetchError,
  type PackageFetcher,
} from "../ports/package-fetcher.js";
import type { PackageStore } from "../ports/package-store.js";
import { createFetchBudget } from "./fetch-budget.js";
import { importSource } from "./import/import-source.js";
import {
  canonicalPackageId,
  MARKETPLACE_SLUG,
  parsePackageSource,
} from "./import/package-source.js";
import { inspectTree, MANIFEST_PATH, readManifest, selectVersion } from "./mars.js";

const STRICT_SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;

export function isValidMarketplaceSlug(slug: string): boolean {
  return MARKETPLACE_SLUG.test(slug);
}

export function isStrictSemver(version: string): boolean {
  return STRICT_SEMVER_RE.test(version);
}

function stripLeadingV(tag: string): string {
  return tag.startsWith("v") ? tag.slice(1) : tag;
}

function selectNewestSemverTag(
  tags: readonly { tag: string; commit: string }[],
): { tag: string; commit: string; version: string } | undefined {
  const valid = tags.filter((entry) => isStrictSemver(stripLeadingV(entry.tag)));
  if (valid.length === 0) return undefined;
  const choice = selectVersion({ available: valid.map((entry) => entry.tag), constraints: [] });
  if (!("tag" in choice)) return undefined;
  const match = valid.find((entry) => entry.tag === choice.tag);
  return match ? { ...match, version: stripLeadingV(match.tag) } : undefined;
}

/** Mirrors Mars `canonicalize_git_url` (mars-schema/src/git_url.rs): lowercases host only and preserves path case. */
function marsCanonicalGitUrl(url: string): string {
  let s = url;
  for (const prefix of ["https://", "http://", "ssh://", "git://"]) {
    if (s.startsWith(prefix)) {
      s = s.slice(prefix.length);
      break;
    }
  }
  const atPos = s.indexOf("@");
  if (atPos !== -1) {
    const slashPos = s.indexOf("/");
    if (atPos < (slashPos === -1 ? s.length : slashPos)) {
      s = s.slice(atPos + 1);
    }
  }
  const colonPos = s.indexOf(":");
  if (colonPos !== -1) {
    const beforeColon = s.slice(0, colonPos);
    const afterColon = s.slice(colonPos + 1);
    if (!beforeColon.includes("/") && !afterColon.startsWith("//")) {
      const portCandidate = afterColon.split("/", 1)[0] ?? "";
      const isPort = portCandidate.length > 0 && /^\d+$/.test(portCandidate);
      if (!isPort) {
        s = `${beforeColon}/${afterColon}`;
      }
    }
  }
  if (s.endsWith(".git")) s = s.slice(0, -4);
  if (s.endsWith("/")) s = s.slice(0, -1);
  const slashPos = s.indexOf("/");
  if (slashPos !== -1) {
    return `${s.slice(0, slashPos).toLowerCase()}${s.slice(slashPos)}`;
  }
  return s.toLowerCase();
}

async function checkManifestDependencies(
  files: Record<string, Uint8Array>,
  marketplaceStore: MarketplaceStore,
): Promise<{ ok: true; warnings: string[] } | { ok: false; message: string }> {
  const rawManifest = files[MANIFEST_PATH];
  if (!rawManifest) return { ok: true, warnings: [] };
  const manifest = readManifest(new TextDecoder().decode(rawManifest));
  const deps = manifest.dependencies ?? {};
  const warnings: string[] = [];

  for (const [depName, entry] of Object.entries(deps)) {
    if (!entry.url) continue;
    const rawUrl = entry.url.trim();
    const canonicalId = canonicalPackageId(rawUrl);

    const existing = canonicalId
      ? await marketplaceStore.findByCanonicalId(canonicalId)
      : undefined;

    if (existing) {
      if (marsCanonicalGitUrl(rawUrl) !== existing.canonicalId) {
        const expectedUrl = `https://${existing.canonicalId}`;
        return {
          ok: false,
          message: `Dependency "${depName}" names curated package "${existing.slug}" as "${rawUrl}", which Mars treats as a different source than "${expectedUrl}".`,
        };
      }
      continue;
    }

    if (canonicalId?.startsWith("github.com/")) {
      warnings.push(
        `Dependency "${depName}" (${rawUrl}) points to a GitHub repository that is not curated yet.`,
      );
    }
  }

  return { ok: true, warnings };
}

function extractItemsSummary(tree: FetchedTree): MarketplaceItemSummary[] {
  const source = importSource(tree, {});
  return source.items.map(({ kind, name, description }) => ({ kind, name, description }));
}

export type SyncFromGithubInput = {
  slug: string;
  githubUrl: string;
  ref?: string;
  catalog?: Partial<MarketplaceCatalogFields>;
  releaseNotes?: string;
};

export type MarketplacePublishRefusalCode =
  | "invalid-slug"
  | "invalid-version"
  | "marketplace-tree"
  | "canonical-mismatch"
  | "catalog-incomplete"
  | "dependency-non-canonical"
  | "version-not-found"
  | "bad-url"
  | "fetch-failed";

export type MarketplacePublishResult =
  | {
      status: "published";
      created: boolean;
      package: MarketplacePackageWithVersions;
      version: string;
      revision: string;
      treeDigest: string;
      itemsSummary: MarketplaceItemSummary[];
      warnings: string[];
    }
  | { status: "conflict"; code: "version-conflict"; message: string }
  | { status: "refused"; code: MarketplacePublishRefusalCode; message: string };

export type MarketplacePublisher = ReturnType<typeof createMarketplacePublisher>;

export function createMarketplacePublisher(input: {
  packageStore: PackageStore;
  marketplaceStore: MarketplaceStore;
  githubFetcher: PackageFetcher;
}) {
  const { packageStore, marketplaceStore, githubFetcher } = input;

  return {
    async syncFromGithub(
      request: SyncFromGithubInput,
      stop?: AbortSignal,
    ): Promise<MarketplacePublishResult> {
      if (!isValidMarketplaceSlug(request.slug)) {
        return {
          status: "refused",
          code: "invalid-slug",
          message: `Invalid marketplace slug "${request.slug}".`,
        };
      }

      if (request.ref !== undefined && !isStrictSemver(stripLeadingV(request.ref))) {
        return {
          status: "refused",
          code: "invalid-version",
          message: `Ref "${request.ref}" is not a semver tag (expected e.g. v1.2.3 or 1.2.3).`,
        };
      }

      try {
        const parsed = parsePackageSource(request.githubUrl);
        if (parsed.kind !== "github") {
          return {
            status: "refused",
            code: "bad-url",
            message: `Expected a GitHub URL, got "${request.githubUrl}".`,
          };
        }
        if (parsed.segments.length > 0) {
          return {
            status: "refused",
            code: "bad-url",
            message: `Subpath URLs are not supported for marketplace sync; pass the repository root https://github.com/${parsed.owner}/${parsed.repo}.`,
          };
        }

        const repoUrl = `https://github.com/${parsed.owner}/${parsed.repo}`;
        const canonicalId = parsed.canonical;

        const existing = await marketplaceStore.findBySlug(request.slug);
        if (existing && existing.canonicalId !== canonicalId) {
          return {
            status: "refused",
            code: "canonical-mismatch",
            message: `Package "${request.slug}" has canonical id "${existing.canonicalId}", not "${canonicalId}".`,
          };
        }

        const budget = createFetchBudget(undefined, undefined, stop);
        const tags = await githubFetcher.listTags(repoUrl, budget);

        let commit: string;
        let resolvedVersion: string;

        if (!request.ref) {
          const newest = selectNewestSemverTag(tags);
          if (!newest) {
            return {
              status: "refused",
              code: "version-not-found",
              message: `No semver tag found on ${parsed.owner}/${parsed.repo}.`,
            };
          }
          commit = newest.commit;
          resolvedVersion = newest.version;
        } else {
          const wantedVersion = stripLeadingV(request.ref);
          const matched =
            tags.find((entry) => entry.tag === request.ref) ??
            tags.find((entry) => stripLeadingV(entry.tag) === wantedVersion);
          if (!matched) {
            return {
              status: "refused",
              code: "version-not-found",
              message: `Tag "${request.ref}" was not found on ${parsed.owner}/${parsed.repo}.`,
            };
          }
          commit = matched.commit;
          resolvedVersion = stripLeadingV(matched.tag);
        }

        const tree = await githubFetcher.fetchTree(
          {
            url: repoUrl,
            revision: { commit, path: "", version: resolvedVersion },
          },
          budget,
        );

        if (inspectTree(tree.files).kind === "marketplace") {
          return {
            status: "refused",
            code: "marketplace-tree",
            message:
              "Cannot sync a multi-plugin marketplace repository into the curated marketplace.",
          };
        }

        const depCheck = await checkManifestDependencies(tree.files, marketplaceStore);
        if (!depCheck.ok) {
          return {
            status: "refused",
            code: "dependency-non-canonical",
            message: depCheck.message,
          };
        }

        const stored = await packageStore.putTree({ files: tree.files, dropped: tree.dropped });
        const itemsSummary = extractItemsSummary(tree);

        const published = await marketplaceStore.publishVersion({
          slug: request.slug,
          canonicalId,
          version: resolvedVersion,
          revision: commit,
          treeDigest: stored.digest,
          itemsSummary,
          ...(request.releaseNotes !== undefined ? { releaseNotes: request.releaseNotes } : {}),
          ...(request.catalog !== undefined ? { catalog: request.catalog } : {}),
        });

        if (!published.ok) {
          if (published.code === "version-conflict") {
            return { status: "conflict", code: "version-conflict", message: published.message };
          }
          return { status: "refused", code: published.code, message: published.message };
        }

        return {
          status: "published",
          created: published.created,
          package: published.package,
          version: resolvedVersion,
          revision: commit,
          treeDigest: stored.digest,
          itemsSummary,
          warnings: depCheck.warnings,
        };
      } catch (error) {
        if (error instanceof PackageFetchError || error instanceof FetchBudgetError) {
          return { status: "refused", code: "fetch-failed", message: error.message };
        }
        throw error;
      }
    },
  };
}
