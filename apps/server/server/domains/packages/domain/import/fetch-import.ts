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
import { parseGithubUrl } from "./github-source.js";

export async function fetchForImport(
  fetcher: PackageFetcher,
  request: FetchRequest & { version?: string; subpath?: string },
  budget: FetchBudget,
): Promise<ImportFetchFailure | { ok: true; tree: FetchedTree }> {
  const { url } = request;
  let { pin } = request;
  try {
    if (!pin && parseGithubUrl(url).segments.length === 0) {
      const available = await fetcher.listTags(url, budget);
      const choice = selectVersion({
        available: available.map(({ tag }) => tag),
        constraints: [["import", request.version ?? null]],
      });
      if ("tag" in choice) {
        const tag = available.find(({ tag }) => tag === choice.tag);
        if (tag) pin = { commit: tag.commit, ref: tag.tag, path: request.subpath ?? "" };
      } else if ("pin" in choice || request.subpath) {
        const ref = "pin" in choice ? choice.pin : "HEAD";
        pin = {
          commit: await fetcher.resolveRef(url, ref, budget),
          ref: "pin" in choice ? ref : null,
          path: request.subpath ?? "",
        };
      }
    }
    return { ok: true, tree: await fetcher.fetchTree({ url, pin }, budget) };
  } catch (error) {
    if (error instanceof PackageFetchError)
      return { ok: false, error: { code: error.code, message: error.message } };
    if (error instanceof FetchBudgetError)
      return { ok: false, error: { code: error.budget, message: error.message } };
    throw error;
  }
}
