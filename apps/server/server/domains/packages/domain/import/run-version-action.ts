import type { ImportFetchFailure, UpdateImportResponse } from "@meridian/contracts/agents";
import type { AgentLevelFiles, FileChanges } from "../../ports/agent-level-files.js";
import type { AgentRevisionStore } from "../../ports/agent-revision-store.js";
import type { FetchBudget, PackageFetcher } from "../../ports/package-fetcher.js";
import { type PackageAction, packageInverse } from "../package-inverse.js";
import type { createPackageSaver } from "../save-packages.js";
import type { BaselineLoader } from "./import-baseline.js";
import type { LevelImport } from "./level-imports.js";
import { planImport } from "./plan-import.js";
import { type planPackageVersion, planVersionWrites } from "./plan-package-version.js";
import type { SelectedRoot } from "./resolve-level.js";
import {
  failImport,
  type ImportLevel,
  type ImportScope,
  type RunWrite,
  writeImportLevel,
} from "./write-import-level.js";

type Settle = ReturnType<typeof createPackageSaver>["settlePackages"];
type Plan = ReturnType<typeof planPackageVersion>;

export type RunVersionAction = ReturnType<typeof createVersionAction>;

export function createVersionAction({
  store,
  levelFiles,
  baseline,
  settlePackages,
}: {
  store: AgentRevisionStore;
  levelFiles: AgentLevelFiles;
  baseline: BaselineLoader;
  settlePackages: Settle;
}) {
  return function runVersionAction<Imported = never>({
    fetcher,
    budget,
    scope,
    runWrite,
    focusOf,
    imported,
    refreshDependencies = true,
  }: {
    fetcher: PackageFetcher;
    budget: FetchBudget;
    scope: ImportScope;
    runWrite: RunWrite<PackageAction<UpdateImportResponse | Imported>>;
    focusOf: (
      here: ImportLevel,
    ) => Promise<ImportFetchFailure | { ok: true; focus: SelectedRoot; target?: LevelImport }>;
    imported?: (input: {
      root: Plan;
      plans: readonly Plan[];
      outcomes: Awaited<ReturnType<Settle>>;
      written: FileChanges;
    }) => Imported;
    refreshDependencies?: boolean;
  }): Promise<PackageAction<UpdateImportResponse | Imported>> {
    return writeImportLevel<PackageAction<UpdateImportResponse | Imported>>(
      levelFiles,
      scope,
      runWrite,
      async (here) => {
        const selected = await focusOf(here);
        if (!selected.ok) return { answer: { response: selected } };
        const { plans, reachable } = await planImport(
          fetcher,
          budget,
          here,
          selected.focus,
          baseline,
          selected.target,
          refreshDependencies,
        );
        const [root] = plans;
        const group = await planVersionWrites(
          here,
          plans,
          baseline,
          root.newFolder ? undefined : reachable,
        );
        if (!Object.keys(group.files).length) {
          return {
            answer: {
              response: { ok: true, status: "up-to-date", folder: root.folder, packages: [] },
            },
          };
        }
        return {
          ...group,
          finish: async (written) => {
            const packages = await group.finish(store, written);
            const outcomes = await group.publish(settlePackages, scope, written);
            return {
              response:
                root.newFolder && imported
                  ? imported({ root, plans, outcomes, written })
                  : { ok: true, status: "updated", folder: root.folder, packages },
              inverse: packageInverse(written, outcomes),
            };
          },
        };
      },
      () => ({
        response: failImport(
          "destination-changed",
          "The installed packages kept changing while planning this write.",
        ),
      }),
    );
  };
}
