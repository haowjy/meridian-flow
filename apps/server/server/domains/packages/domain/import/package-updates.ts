import type { AgentPackageStatus, AgentPackageUpdate } from "@meridian/contracts/agents";
import { PackageFetchError } from "../../ports/package-fetcher.js";
import { selectVersion } from "../mars.js";
import type { PackageSourceRouter } from "../package-source-router.js";
import { canonicalHttpsUrl } from "./package-source.js";

/** Whether `latest` replaces what is installed; `v0.12.7` and `0.12.7` are the same release. */
export function isNewerRelease(
  installed: { commit: string; version?: string | null },
  latest: { commit: string; version: string },
): boolean {
  if (latest.commit === installed.commit) return false;
  if (!installed.version) return true;
  if (installed.version.replace(/^v/, "") === latest.version.replace(/^v/, "")) return false;
  const choice = selectVersion({ available: [latest.version, installed.version], constraints: [] });
  return "tag" in choice && choice.tag === latest.version;
}

export async function checkPackageUpdates(
  router: Pick<PackageSourceRouter, "latestFlowServedRevision">,
  packages: readonly AgentPackageStatus[],
): Promise<AgentPackageUpdate[]> {
  const updates = await Promise.all(
    packages.map(async ({ level, folder, state, import: installed }) => {
      if (state === "removed" || !installed?.chosen || !installed.url) return;
      try {
        const latest = await router.latestFlowServedRevision(canonicalHttpsUrl(installed.url));
        if (!latest || !isNewerRelease(installed, latest)) return;
        return { level, folder, fromCommit: installed.commit, version: latest.version };
      } catch (error) {
        if (!(error instanceof PackageFetchError)) throw error;
      }
    }),
  );
  return updates.filter((update) => update !== undefined);
}
