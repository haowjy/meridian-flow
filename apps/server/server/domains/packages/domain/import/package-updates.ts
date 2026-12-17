import type { AgentPackageStatus, AgentPackageUpdate } from "@meridian/contracts/agents";
import { PackageFetchError } from "../../ports/package-fetcher.js";
import { selectVersion } from "../mars.js";
import type { PackageSourceRouter } from "../package-source-router.js";
import { canonicalHttpsUrl } from "./package-source.js";

export async function checkPackageUpdates(
  router: Pick<PackageSourceRouter, "latestFlowServedRevision">,
  packages: readonly AgentPackageStatus[],
): Promise<AgentPackageUpdate[]> {
  const updates = await Promise.all(
    packages.map(async ({ level, folder, state, import: installed }) => {
      if (state === "removed" || !installed?.chosen || !installed.url) return;
      try {
        const latest = await router.latestFlowServedRevision(canonicalHttpsUrl(installed.url));
        if (!latest || latest.commit === installed.commit) return;
        if (installed.version) {
          const choice = selectVersion({
            available: [latest.version, installed.version],
            constraints: [],
          });
          if (!("tag" in choice) || choice.tag !== latest.version) return;
        }
        return { level, folder, fromCommit: installed.commit, version: latest.version };
      } catch (error) {
        if (!(error instanceof PackageFetchError)) throw error;
      }
    }),
  );
  return updates.filter((update) => update !== undefined);
}
