import type { ImportFetchFailure } from "@meridian/contracts/agents";
import {
  type FetchBudget,
  FetchBudgetError,
  type FetchedTree,
  type FetchRequest,
  PackageFetchError,
  type PackageFetcher,
} from "../../ports/package-fetcher.js";
import { selectVersion } from "../mars.js";

export async function fetchForImport(
  fetcher: PackageFetcher,
  {
    url,
    revision,
    subpath,
  }: { url: string; revision?: FetchRequest["revision"]; subpath?: string },
  budget: FetchBudget,
): Promise<ImportFetchFailure | { ok: true; tree: FetchedTree }> {
  try {
    if (!revision) {
      const [path, latest] = await Promise.all([
        subpath ?? fetcher.resolveSubpath(url, budget),
        latestRevision(fetcher, url, budget),
      ]);
      revision = { ...latest, path };
    }
    return { ok: true, tree: await fetcher.fetchTree({ url, revision }, budget) };
  } catch (error) {
    if (error instanceof PackageFetchError)
      return { ok: false, error: { code: error.code, message: error.message } };
    if (error instanceof FetchBudgetError)
      return { ok: false, error: { code: error.budget, message: error.message } };
    throw error;
  }
}

export async function latestRelease(fetcher: PackageFetcher, url: string, budget: FetchBudget) {
  const available = await fetcher.listTags(url, budget);
  const choice = selectVersion({ available: available.map(({ tag }) => tag), constraints: [] });
  return "tag" in choice ? available.find(({ tag }) => tag === choice.tag) : undefined;
}

export async function latestRevision(fetcher: PackageFetcher, url: string, budget: FetchBudget) {
  const release = await latestRelease(fetcher, url, budget);
  return release
    ? { commit: release.commit, version: release.tag }
    : { commit: await fetcher.resolveRef(url, "HEAD", budget) };
}
