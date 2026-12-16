import type { AgentPackageStatus, AgentPackageUpdate } from "@meridian/contracts/agents";
import {
  FetchBudgetError,
  PackageFetchError,
  type PackageFetcher,
} from "../../ports/package-fetcher.js";
import { createFetchBudget } from "../fetch-budget.js";
import { selectVersion } from "../mars.js";
import { latestRevision } from "./fetch-import.js";
import { parseGithubUrl } from "./github-source.js";

const CHECK_INTERVAL = 3 * 60 * 60 * 1000;
const RETRY_INTERVAL = 60 * 60 * 1000;
type Pending = ReturnType<typeof latestRevision>;

export function createPackageUpdateCheck() {
  const checks = new Map<string, { until: number; revision: Pending }>();
  let sweepAt = 0;

  function lookup(fetcher: PackageFetcher, credentialKey: string, source: string): Pending {
    const now = Date.now();
    if (now >= sweepAt) {
      for (const [key, check] of checks) if (check.until <= now) checks.delete(key);
      sweepAt = now + CHECK_INTERVAL;
    }
    const { owner, repo } = parseGithubUrl(
      source.startsWith("https://") ? source : `https://${source}`,
    );
    const url = `https://github.com/${owner}/${repo}`.toLowerCase();
    const key = JSON.stringify([credentialKey, url]);
    const existing = checks.get(key);
    if (existing && existing.until > now) return existing.revision;
    const entry = {
      until: now + CHECK_INTERVAL,
      revision: latestRevision(fetcher, url, createFetchBudget()).catch((error) => {
        entry.until = now + RETRY_INTERVAL;
        throw error;
      }),
    };
    checks.set(key, entry);
    return entry.revision;
  }

  return {
    withCachedRelease(fetcher: PackageFetcher, credentialKey: string): PackageFetcher {
      return {
        ...fetcher,
        async listTags(url) {
          const { commit, version } = await lookup(fetcher, credentialKey, url);
          return version ? [{ tag: version, commit }] : [];
        },
        async resolveRef(url, ref, budget) {
          return ref === "HEAD"
            ? (await lookup(fetcher, credentialKey, url)).commit
            : fetcher.resolveRef(url, ref, budget);
        },
      };
    },

    async checkPackageUpdates(
      fetcher: PackageFetcher,
      credentialKey: string,
      packages: readonly AgentPackageStatus[],
    ): Promise<AgentPackageUpdate[]> {
      const updates = await Promise.all(
        packages.map(async ({ level, folder, state, import: installed }) => {
          if (state === "removed" || !installed?.chosen || !installed.url) return;
          try {
            const { commit, version } = await lookup(fetcher, credentialKey, installed.url);
            if (commit === installed.commit) return;
            if (version && installed.version) {
              const choice = selectVersion({
                available: [version, installed.version],
                constraints: [],
              });
              if (!("tag" in choice) || choice.tag !== version) return;
            }
            return { level, folder, fromCommit: installed.commit, version: version ?? null };
          } catch (error) {
            if (!(error instanceof PackageFetchError || error instanceof FetchBudgetError))
              throw error;
          }
        }),
      );
      return updates.filter((update) => update !== undefined);
    },
  };
}
