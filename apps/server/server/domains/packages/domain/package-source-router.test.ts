import { describe, expect, it } from "vitest";
import { createInMemoryPackageStore } from "../adapters/in-memory-package-store.js";
import type { MarketplaceStore } from "../ports/marketplace-store.js";
import {
  type FetchedTree,
  PackageFetchError,
  type PackageFetcher,
} from "../ports/package-fetcher.js";
import { createFetchBudget } from "./fetch-budget.js";
import { createPackageSourceRouter } from "./package-source-router.js";

const enc = (text: string) => Buffer.from(text, "utf8");

type FakePackage = {
  canonicalId: string;
  archived?: boolean;
  versions: Array<{ version: string; revision: string; treeDigest: string; yanked?: boolean }>;
};

function createFakeMarketplaceStore(packages: FakePackage[] = []): MarketplaceStore {
  const unused = (): never => {
    throw new Error("not used by package-source-router");
  };
  return {
    listListed: unused,
    findBySlug: unused,
    publishVersion: unused,
    updatePackage: unused,
    async findByCanonicalId(canonicalId) {
      const pkg = packages.find((p) => p.canonicalId === canonicalId && !p.archived);
      if (!pkg) return undefined;
      const now = "2026-01-01T00:00:00.000Z";
      return {
        id: pkg.canonicalId,
        slug: pkg.canonicalId.split("/").at(-1) ?? "",
        canonicalId: pkg.canonicalId,
        title: pkg.canonicalId,
        summary: "",
        description: "",
        category: "writing",
        authorName: "test",
        listed: true,
        sortOrder: 0,
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
        versions: pkg.versions
          .filter((v) => !v.yanked)
          .map((v) => ({
            id: `${pkg.canonicalId}@${v.version}`,
            version: v.version,
            revision: v.revision,
            treeDigest: v.treeDigest,
            itemsSummary: [],
            releaseNotes: "",
            publishedAt: now,
            yankedAt: null,
          })),
      };
    },
    async findVersionTreeDigest(canonicalId, revision) {
      return packages
        .find((p) => p.canonicalId === canonicalId)
        ?.versions.find((v) => v.revision === revision)?.treeDigest;
    },
  };
}

function createGithubStub(overrides: Partial<PackageFetcher> = {}) {
  const calls: Array<{ method: keyof PackageFetcher; args: unknown[] }> = [];
  const fetcher: PackageFetcher = {
    async resolveSubpath(url, budget) {
      calls.push({ method: "resolveSubpath", args: [url] });
      return overrides.resolveSubpath ? overrides.resolveSubpath(url, budget) : "";
    },
    async listTags(url, budget) {
      calls.push({ method: "listTags", args: [url] });
      return overrides.listTags
        ? overrides.listTags(url, budget)
        : [{ tag: "v1.0.0", commit: "gh-commit-100" }];
    },
    async resolveRef(url, ref, budget) {
      calls.push({ method: "resolveRef", args: [url, ref] });
      return overrides.resolveRef ? overrides.resolveRef(url, ref, budget) : "gh-commit-head";
    },
    async fetchTree(request, budget) {
      calls.push({ method: "fetchTree", args: [request] });
      if (overrides.fetchTree) return overrides.fetchTree(request, budget);
      return {
        commit: request.revision.commit,
        repo: "stub/repo",
        version: request.revision.version,
        path: request.revision.path,
        files: { "mars.toml": enc('name = "from-github"\n') },
        dropped: [],
      } satisfies FetchedTree;
    },
  };
  return { fetcher, calls };
}

describe("createPackageSourceRouter", () => {
  it("serves a github.com/haowjy/x mirror's tags from the catalog and delegates fetchTree to the GitHub fetcher", async () => {
    const store = createInMemoryPackageStore();
    const github = createGithubStub();
    const budget = createFetchBudget();

    const commit120 = "a".repeat(40);
    const commit111 = "b".repeat(40);
    // Backported lower patch listed after 1.2.0 to verify semver ordering on HEAD.
    const marketplace = createFakeMarketplaceStore([
      {
        canonicalId: "github.com/haowjy/x",
        versions: [
          { version: "1.2.0", revision: commit120, treeDigest: "1".repeat(64) },
          { version: "1.1.1", revision: commit111, treeDigest: "2".repeat(64) },
        ],
      },
    ]);
    const router = createPackageSourceRouter({ marketplace, store, github: github.fetcher });

    const url = "https://github.com/haowjy/x";
    const tags = await router.listTags(url, budget);
    expect(tags).toEqual([
      { tag: "1.2.0", commit: commit120 },
      { tag: "1.1.1", commit: commit111 },
    ]);

    const headCommit = await router.resolveRef(url, "HEAD", budget);
    expect(headCommit).toBe(commit120);

    expect(await router.latestFlowServedRevision(url)).toEqual({
      commit: commit120,
      version: "1.2.0",
    });
    expect(github.calls).toEqual([]);

    // In production, `github` is the stored fetcher, which serves the mirrored commit from `package_source_trees`.
    const fetched = await router.fetchTree(
      { url, revision: { commit: commit120, version: "1.2.0", path: "" } },
      budget,
    );
    expect(fetched.repo).toBe("stub/repo");
    expect(github.calls.map((c) => c.method)).toEqual(["fetchTree"]);
  });

  it("delegates unmirrored GitHub URLs and returns undefined for latestFlowServedRevision", async () => {
    const marketplace = createFakeMarketplaceStore();
    const store = createInMemoryPackageStore();
    const github = createGithubStub();
    const router = createPackageSourceRouter({ marketplace, store, github: github.fetcher });
    const budget = createFetchBudget();

    const url = "https://github.com/other/unmirrored";
    expect(await router.latestFlowServedRevision(url)).toBeUndefined();
    expect(await router.resolveSubpath(url, budget)).toBe("");
    expect(await router.listTags(url, budget)).toEqual([
      { tag: "v1.0.0", commit: "gh-commit-100" },
    ]);
    expect(await router.resolveRef(url, "HEAD", budget)).toBe("gh-commit-head");
    const tree = await router.fetchTree(
      { url, revision: { commit: "gh-commit-100", version: "1.0.0", path: "" } },
      budget,
    );
    expect(tree.repo).toBe("stub/repo");
    expect(github.calls.map((c) => c.method)).toEqual([
      "resolveSubpath",
      "listTags",
      "resolveRef",
      "fetchTree",
    ]);
  });

  it("returns not-found for unknown marketplace slugs and path-not-found for non-empty paths", async () => {
    const marketplace = createFakeMarketplaceStore();
    const store = createInMemoryPackageStore();
    const github = createGithubStub();
    const router = createPackageSourceRouter({ marketplace, store, github: github.fetcher });
    const budget = createFetchBudget();

    const unknownUrl = "https://packages.meridian-flow.com/unknown-slug";
    await expect(router.listTags(unknownUrl, budget)).rejects.toMatchObject({
      name: PackageFetchError.name,
      code: "not-found",
    });
    await expect(router.resolveRef(unknownUrl, "HEAD", budget)).rejects.toMatchObject({
      code: "not-found",
    });
    await expect(
      router.fetchTree({ url: unknownUrl, revision: { commit: "c".repeat(64), path: "" } }, budget),
    ).rejects.toMatchObject({
      code: "not-found",
    });

    await expect(
      router.fetchTree(
        {
          url: "https://packages.meridian-flow.com/some-slug",
          revision: { commit: "c".repeat(64), path: "nested/dir" },
        },
        budget,
      ),
    ).rejects.toMatchObject({
      code: "path-not-found",
    });

    expect(github.calls).toEqual([]);
  });

  it("hides yanked versions from listTags while keeping yanked and archived packages fetchable", async () => {
    const store = createInMemoryPackageStore();
    const github = createGithubStub();
    const budget = createFetchBudget();

    const tree100 = await store.putTree({
      files: { "mars.toml": enc('version = "1.0.0"\n') },
      dropped: [],
    });
    const tree110 = await store.putTree({
      files: { "mars.toml": enc('version = "1.1.0"\n') },
      dropped: [],
    });

    const url = "https://packages.meridian-flow.com/story-pack";
    const pkg: FakePackage = {
      canonicalId: "packages.meridian-flow.com/story-pack",
      versions: [
        { version: "1.0.0", revision: tree100.digest, treeDigest: tree100.digest, yanked: true },
        { version: "1.1.0", revision: tree110.digest, treeDigest: tree110.digest },
      ],
    };
    const marketplace = createFakeMarketplaceStore([pkg]);
    const router = createPackageSourceRouter({ marketplace, store, github: github.fetcher });

    expect(await router.listTags(url, budget)).toEqual([{ tag: "1.1.0", commit: tree110.digest }]);

    const yankedTree = await router.fetchTree(
      { url, revision: { commit: tree100.digest, version: "1.0.0", path: "" } },
      budget,
    );
    expect(Buffer.from(yankedTree.files["mars.toml"] as Uint8Array).toString("utf8")).toBe(
      'version = "1.0.0"\n',
    );

    pkg.archived = true;

    const archivedTree = await router.fetchTree(
      { url, revision: { commit: tree110.digest, version: "1.1.0", path: "" } },
      budget,
    );
    expect(Buffer.from(archivedTree.files["mars.toml"] as Uint8Array).toString("utf8")).toBe(
      'version = "1.1.0"\n',
    );
    expect(github.calls).toEqual([]);
  });
});
