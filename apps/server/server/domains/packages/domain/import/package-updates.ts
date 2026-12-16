import type { AgentPackageStatus, AgentPackageUpdate } from "@meridian/contracts/agents";
import {
  FetchBudgetError,
  PackageFetchError,
  type PackageFetcher,
} from "../../ports/package-fetcher.js";
import { createFetchBudget } from "../fetch-budget.js";
import { selectVersion } from "../mars.js";
import { latestRelease } from "./fetch-import.js";
import { parseGithubUrl } from "./github-source.js";

const CHECK_INTERVAL = 3 * 60 * 60 * 1000;
type Pending = ReturnType<typeof latestRelease>;

export function createPackageUpdateCheck() {
  const checks = new Map<string, { until: number; release: Pending }>();
  let sweepAt = 0;

  return async function checkPackageUpdates(
    fetcher: PackageFetcher,
    credentialKey: string,
    packages: readonly AgentPackageStatus[],
  ): Promise<AgentPackageUpdate[]> {
    const now = Date.now();
    if (now >= sweepAt) {
      for (const [key, check] of checks) if (check.until <= now) checks.delete(key);
      sweepAt = now + CHECK_INTERVAL;
    }
    const updates = await Promise.all(
      packages.map(async ({ level, folder, state, import: installed }) => {
        if (state === "removed" || !installed?.chosen || !installed.url) return;
        try {
          const { owner, repo } = parseGithubUrl(
            installed.url.startsWith("https://") ? installed.url : `https://${installed.url}`,
          );
          const url = `https://github.com/${owner}/${repo}`.toLowerCase();
          const key = JSON.stringify([credentialKey, url]);
          let check = checks.get(key);
          if (!check || check.until <= now) {
            check = {
              until: now + CHECK_INTERVAL,
              // Keep failed checks for the interval too so an outage doesn't spend the API budget.
              release: latestRelease(fetcher, url, createFetchBudget()).catch((error) => {
                if (error instanceof PackageFetchError || error instanceof FetchBudgetError)
                  return undefined;
                throw error;
              }),
            };
            checks.set(key, check);
          }
          const release = await check.release;
          if (!release || release.commit === installed.commit) return;
          if (installed.version) {
            const choice = selectVersion({
              available: [release.tag, installed.version],
              constraints: [],
            });
            if (!("tag" in choice) || choice.tag !== release.tag) return;
          }
          return { level, folder, fromCommit: installed.commit, version: release.tag };
        } catch (error) {
          if (!(error instanceof PackageFetchError)) throw error;
        }
      }),
    );
    return updates.filter((update) => update !== undefined);
  };
}
