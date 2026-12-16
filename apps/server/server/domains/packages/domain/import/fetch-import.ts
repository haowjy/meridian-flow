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
      const [path, release] = await Promise.all([
        subpath ?? fetcher.resolveSubpath(url, budget),
        latestRelease(fetcher, url, budget),
      ]);
      revision = {
        commit: release?.commit ?? (await fetcher.resolveRef(url, "HEAD", budget)),
        version: release?.tag,
        path,
      };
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
