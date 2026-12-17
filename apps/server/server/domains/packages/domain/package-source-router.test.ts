import { describe, expect, it } from "vitest";
import { createInMemoryMarketplaceStore } from "../adapters/in-memory-marketplace-store.js";
import { createInMemoryPackageStore } from "../adapters/in-memory-package-store.js";
import {
  type FetchedTree,
  type FetchRequest,
  PackageFetchError,
  type PackageFetcher,
} from "../ports/package-fetcher.js";
import { createFetchBudget } from "./fetch-budget.js";
import { createPackageSourceRouter } from "./package-source-router.js";

const enc = (text: string) => Buffer.from(text, "utf8");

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
  it("serves a github.com/haowjy/x mirror without GitHub calls and picks highest semver on HEAD", async () => {
    const marketplace = createInMemoryMarketplaceStore();
    const store = createInMemoryPackageStore();
    const github = createGithubStub();
    const router = createPackageSourceRouter({ marketplace, store, github: github.fetcher });
    const budget = createFetchBudget();

    const tree120 = await store.putTree({
      files: { "mars.toml": enc('name = "x"\nversion = "1.2.0"\n') },
      dropped: [],
    });
    const tree111 = await store.putTree({
      files: { "mars.toml": enc('name = "x"\nversion = "1.1.1"\n') },
      dropped: [],
    });

    const catalog = {
      title: "X",
      summary: "Test package",
      category: "writing",
      authorName: "haowjy",
    };

    const commit120 = "a".repeat(40);
    const commit111 = "b".repeat(40);

    await marketplace.publishVersion({
      slug: "x",
      canonicalId: "github.com/haowjy/x",
      version: "1.2.0",
      revision: commit120,
      treeDigest: tree120.digest,
      itemsSummary: [],
      catalog,
    });
    // Backported lower patch published after 1.2.0.
    await marketplace.publishVersion({
      slug: "x",
      canonicalId: "github.com/haowjy/x",
      version: "1.1.1",
      revision: commit111,
      treeDigest: tree111.digest,
      itemsSummary: [],
    });

    const url = "https://github.com/haowjy/x";
    const tags = await router.listTags(url, budget);
    expect(tags).toEqual([
      { tag: "1.1.1", commit: commit111 },
      { tag: "1.2.0", commit: commit120 },
    ]);

    const headCommit = await router.resolveRef(url, "HEAD", budget);
    expect(headCommit).toBe(commit120);

    const fetched = await router.fetchTree(
      { url, revision: { commit: commit120, version: "1.2.0", path: "" } },
      budget,
    );
    expect(Buffer.from(fetched.files["mars.toml"] as Uint8Array).toString("utf8")).toBe(
      'name = "x"\nversion = "1.2.0"\n',
    );
    expect(await router.latestFlowServedRevision(url)).toEqual({
      commit: commit120,
      version: "1.2.0",
    });
    expect(github.calls).toEqual([]);
  });

  it("delegates unmirrored GitHub URLs and returns undefined for latestFlowServedRevision", async () => {
    const marketplace = createInMemoryMarketplaceStore();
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
    const marketplace = createInMemoryMarketplaceStore();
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
    const marketplace = createInMemoryMarketplaceStore();
    const store = createInMemoryPackageStore();
    const github = createGithubStub();
    const router = createPackageSourceRouter({ marketplace, store, github: github.fetcher });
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
    const canonicalId = "packages.meridian-flow.com/story-pack";

    await marketplace.publishVersion({
      slug: "story-pack",
      canonicalId,
      version: "1.0.0",
      revision: tree100.digest,
      treeDigest: tree100.digest,
      itemsSummary: [],
      catalog: {
        title: "Story Pack",
        summary: "Summary",
        category: "writing",
        authorName: "Author",
      },
    });
    await marketplace.publishVersion({
      slug: "story-pack",
      canonicalId,
      version: "1.1.0",
      revision: tree110.digest,
      treeDigest: tree110.digest,
      itemsSummary: [],
    });

    await marketplace.updatePackage("story-pack", { yankVersion: "1.0.0" });

    expect(await router.listTags(url, budget)).toEqual([{ tag: "1.1.0", commit: tree110.digest }]);

    const yankedTree = await router.fetchTree(
      { url, revision: { commit: tree100.digest, version: "1.0.0", path: "" } },
      budget,
    );
    expect(Buffer.from(yankedTree.files["mars.toml"] as Uint8Array).toString("utf8")).toBe(
      'version = "1.0.0"\n',
    );

    await marketplace.updatePackage("story-pack", { archivedAt: new Date().toISOString() });

    const archivedTree = await router.fetchTree(
      { url, revision: { commit: tree110.digest, version: "1.1.0", path: "" } },
      budget,
    );
    expect(Buffer.from(archivedTree.files["mars.toml"] as Uint8Array).toString("utf8")).toBe(
      'version = "1.1.0"\n',
    );
    expect(github.calls).toEqual([]);
  });

  it("falls back to GitHub when a mirror's stored tree cannot be read", async () => {
    const marketplace = createInMemoryMarketplaceStore();
    const baseStore = createInMemoryPackageStore();
    const brokenStore = {
      ...baseStore,
      async getTree(): Promise<never> {
        throw new PackageFetchError("upstream", "corrupt stored archive");
      },
    };
    const github = createGithubStub({
      async fetchTree(request: FetchRequest): Promise<FetchedTree> {
        return {
          commit: request.revision.commit,
          repo: "haowjy/broken-mirror",
          version: request.revision.version,
          path: "",
          files: { "mars.toml": enc('name = "github-fallback"\n') },
          dropped: [],
        };
      },
    });
    const router = createPackageSourceRouter({
      marketplace,
      store: brokenStore,
      github: github.fetcher,
    });
    const budget = createFetchBudget();

    const commit = "d".repeat(40);
    await marketplace.publishVersion({
      slug: "broken-mirror",
      canonicalId: "github.com/haowjy/broken-mirror",
      version: "1.0.0",
      revision: commit,
      treeDigest: "e".repeat(64),
      itemsSummary: [],
      catalog: {
        title: "Broken Mirror",
        summary: "Test fallback",
        category: "writing",
        authorName: "haowjy",
      },
    });

    const fetched = await router.fetchTree(
      {
        url: "https://github.com/haowjy/broken-mirror",
        revision: { commit, version: "1.0.0", path: "" },
      },
      budget,
    );

    expect(Buffer.from(fetched.files["mars.toml"] as Uint8Array).toString("utf8")).toBe(
      'name = "github-fallback"\n',
    );
    expect(github.calls.map((c) => c.method)).toEqual(["fetchTree"]);
  });
});
