import type {
  MarketplaceCatalogFields,
  MarketplaceItemSummary,
  MarketplacePackageWithVersions,
  MarketplaceStore,
} from "../ports/marketplace-store.js";
import {
  type DroppedEntry,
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
  MARKETPLACE_HOST,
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

export type PublishTreeInput = {
  slug: string;
  version: string;
  files: Record<string, Uint8Array>;
  dropped?: DroppedEntry[];
  catalog?: Partial<MarketplaceCatalogFields>;
  releaseNotes?: string;
};

export type SyncFromGithubInput = {
  slug: string;
  githubUrl: string;
  ref?: string;
  subpath?: string;
  version?: string;
  catalog?: Partial<MarketplaceCatalogFields>;
  releaseNotes?: string;
};

export type MarketplacePublishRefusalCode =
  | "invalid-slug"
  | "invalid-version"
  | "dropped-entries"
  | "marketplace-tree"
  | "canonical-mismatch"
  | "catalog-incomplete"
  | "dependency-non-canonical"
  | "version-not-found"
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

  async function finalizePublish(params: {
    slug: string;
    canonicalId: string;
    version: string;
    revision: string;
    treeDigest: string;
    itemsSummary: MarketplaceItemSummary[];
    releaseNotes?: string;
    catalog?: Partial<MarketplaceCatalogFields>;
    warnings: string[];
  }): Promise<MarketplacePublishResult> {
    const published = await marketplaceStore.publishVersion({
      slug: params.slug,
      canonicalId: params.canonicalId,
      version: params.version,
      revision: params.revision,
      treeDigest: params.treeDigest,
      itemsSummary: params.itemsSummary,
      ...(params.releaseNotes !== undefined ? { releaseNotes: params.releaseNotes } : {}),
      ...(params.catalog !== undefined ? { catalog: params.catalog } : {}),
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
      version: params.version,
      revision: params.revision,
      treeDigest: params.treeDigest,
      itemsSummary: params.itemsSummary,
      warnings: params.warnings,
    };
  }

  return {
    async publishTree(request: PublishTreeInput): Promise<MarketplacePublishResult> {
      if (!isValidMarketplaceSlug(request.slug)) {
        return {
          status: "refused",
          code: "invalid-slug",
          message: `Invalid marketplace slug "${request.slug}".`,
        };
      }
      if (!isStrictSemver(request.version)) {
        return {
          status: "refused",
          code: "invalid-version",
          message: `Version "${request.version}" must be strict semver without a leading "v".`,
        };
      }
      if (request.dropped && request.dropped.length > 0) {
        const paths = request.dropped.map((entry) => `${entry.path} (${entry.reason})`).join(", ");
        return {
          status: "refused",
          code: "dropped-entries",
          message: `Cannot publish archive with dropped entries: ${paths}`,
        };
      }

      const canonicalId = `${MARKETPLACE_HOST}/${request.slug}`;
      const existing = await marketplaceStore.findBySlug(request.slug);
      if (existing && existing.canonicalId !== canonicalId) {
        return {
          status: "refused",
          code: "canonical-mismatch",
          message: `Package "${request.slug}" is a mirror of ${existing.canonicalId} and cannot be published directly from a ZIP.`,
        };
      }

      if (inspectTree(request.files).kind === "marketplace") {
        return {
          status: "refused",
          code: "marketplace-tree",
          message:
            "Cannot publish a multi-plugin marketplace repository without isolating a single package.",
        };
      }

      const depCheck = await checkManifestDependencies(request.files, marketplaceStore);
      if (!depCheck.ok) {
        return {
          status: "refused",
          code: "dependency-non-canonical",
          message: depCheck.message,
        };
      }

      const stored = await packageStore.putTree({ files: request.files, dropped: [] });
      const itemsSummary = extractItemsSummary({
        commit: stored.digest,
        repo: request.slug,
        path: "",
        files: request.files,
        dropped: [],
      });

      return finalizePublish({
        slug: request.slug,
        canonicalId,
        version: request.version,
        revision: stored.digest,
        treeDigest: stored.digest,
        itemsSummary,
        releaseNotes: request.releaseNotes,
        catalog: request.catalog,
        warnings: depCheck.warnings,
      });
    },

    async syncFromGithub(request: SyncFromGithubInput): Promise<MarketplacePublishResult> {
      if (!isValidMarketplaceSlug(request.slug)) {
        return {
          status: "refused",
          code: "invalid-slug",
          message: `Invalid marketplace slug "${request.slug}".`,
        };
      }
      if (request.version !== undefined && !isStrictSemver(request.version)) {
        return {
          status: "refused",
          code: "invalid-version",
          message: `Version "${request.version}" must be strict semver without a leading "v".`,
        };
      }

      try {
        const parsed = parsePackageSource(request.githubUrl);
        if (parsed.kind !== "github") {
          return {
            status: "refused",
            code: "fetch-failed",
            message: `Expected a GitHub URL, got "${request.githubUrl}".`,
          };
        }
        const repoUrl = `https://github.com/${parsed.owner}/${parsed.repo}`;
        const budget = createFetchBudget();

        const resolvedSubpath =
          request.subpath !== undefined
            ? request.subpath.replace(/^\/+|\/+$/g, "")
            : parsed.segments.length > 0
              ? await githubFetcher.resolveSubpath(request.githubUrl, budget)
              : "";

        const canonicalId =
          resolvedSubpath === "" ? parsed.canonical : `${MARKETPLACE_HOST}/${request.slug}`;

        const existing = await marketplaceStore.findBySlug(request.slug);
        if (existing && existing.canonicalId !== canonicalId) {
          return {
            status: "refused",
            code: "canonical-mismatch",
            message: `Package "${request.slug}" has canonical id "${existing.canonicalId}", not "${canonicalId}".`,
          };
        }

        const tags =
          !request.ref || !request.version ? await githubFetcher.listTags(repoUrl, budget) : [];

        let commit: string;
        let resolvedVersion: string;

        if (!request.ref) {
          const newest = selectNewestSemverTag(tags);
          if (newest) {
            commit = newest.commit;
            resolvedVersion = request.version ?? newest.version;
          } else if (request.version) {
            commit = await githubFetcher.resolveRef(repoUrl, "HEAD", budget);
            resolvedVersion = request.version;
          } else {
            return {
              status: "refused",
              code: "version-not-found",
              message: `No semver tag found on ${parsed.owner}/${parsed.repo}; provide an explicit version.`,
            };
          }
        } else {
          commit = await githubFetcher.resolveRef(repoUrl, request.ref, budget);
          if (request.version) {
            resolvedVersion = request.version;
          } else {
            const atCommit = selectNewestSemverTag(tags.filter((entry) => entry.commit === commit));
            if (!atCommit) {
              return {
                status: "refused",
                code: "version-not-found",
                message: `No semver tag points at commit ${commit} on ${parsed.owner}/${parsed.repo}; provide an explicit version.`,
              };
            }
            resolvedVersion = atCommit.version;
          }
        }

        const tree = await githubFetcher.fetchTree(
          {
            url: repoUrl,
            revision: { commit, path: resolvedSubpath, version: resolvedVersion },
          },
          budget,
        );

        if (inspectTree(tree.files).kind === "marketplace") {
          return {
            status: "refused",
            code: "marketplace-tree",
            message:
              "Cannot sync a multi-plugin marketplace repository without specifying a single package subpath.",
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
        const revision = resolvedSubpath === "" ? commit : stored.digest;

        return finalizePublish({
          slug: request.slug,
          canonicalId,
          version: resolvedVersion,
          revision,
          treeDigest: stored.digest,
          itemsSummary,
          releaseNotes: request.releaseNotes,
          catalog: request.catalog,
          warnings: depCheck.warnings,
        });
      } catch (error) {
        if (error instanceof PackageFetchError || error instanceof FetchBudgetError) {
          return { status: "refused", code: "fetch-failed", message: error.message };
        }
        throw error;
      }
    },
  };
}
