import type {
  ImportFetchFailure,
  UpdateImportRequest,
  UpdateImportResponse,
  UpstreamFileResponse,
} from "@meridian/contracts/agents";
import type { AgentLevelFiles } from "../../ports/agent-level-files.js";
import type { AgentRevisionStore } from "../../ports/agent-revision-store.js";
import type { PackageFetcher } from "../../ports/package-fetcher.js";
import { createFetchBudget } from "../fetch-budget.js";
import { PACKAGES_DIR } from "../level-packages.js";
import { type PackageAction, packageInverse } from "../package-inverse.js";
import type { createPackageSaver } from "../save-packages.js";
import { fetchForImport } from "./fetch-import.js";
import type { BaselineLoader } from "./import-baseline.js";
import { IMPORT_RECORD_PATH, type ImportRecord } from "./import-record.js";
import { importSource } from "./import-source.js";
import { levelImports } from "./level-imports.js";
import { importSelection, planImport } from "./plan-import.js";
import { planVersionWrites } from "./plan-package-version.js";
import { fileAt } from "./plan-update.js";
import type { SelectedRoot } from "./resolve-level.js";
import {
  failImport,
  type ImportLevel as Here,
  type RunWrite,
  type ImportScope as Scope,
  writeImportLevel,
} from "./write-import-level.js";

type Args<R> = { userId: string; request: UpdateImportRequest; runWrite: RunWrite<R> };

function requestedImport(here: Here, folder: string) {
  const entry = here.byFolder.get(folder.slice(PACKAGES_DIR.length, -1));
  if (!entry || entry.text === undefined)
    return failImport("import_not_found", "There is no readable import.toml in that package.");
  if (!entry.record) return failImport("import_unreadable", "Couldn't read import.toml.");
  return { ok: true as const, entry, record: entry.record };
}

async function updateFocus(
  fetcher: PackageFetcher,
  budget: ReturnType<typeof createFetchBudget>,
  here: Here,
  record: ImportRecord,
  load: BaselineLoader,
): Promise<{ ok: true; focus: SelectedRoot } | ImportFetchFailure> {
  if (record.url) {
    const request = {
      url: record.url,
      subpath: record.subpath ?? record.taken.subpath,
      hint: record.plugin
        ? { plugin: record.plugin }
        : record.dialect
          ? { dialect: record.dialect }
          : undefined,
    };
    const fetched = await fetchForImport(fetcher, request, budget);
    if (!fetched.ok) return fetched;
    const source = importSource(fetched.tree, request);
    if (record.plugin && source.plugin?.name !== record.plugin)
      return failImport("plugin_not_found", "The selected plugin is no longer in this repository.");
    return {
      ok: true,
      ...importSelection(fetched.tree, source, here.held, {
        selection: record.items,
        current: record,
      }),
    };
  }
  if (!record.upload && !record.taken.url)
    return failImport("import_unreadable", "import.toml doesn't name an upstream source.");
  const files = await load(record.taken.baseline);
  if (record.upload && !files)
    return failImport("import_unreadable", "The kept baseline for this upload is missing.");
  return { ok: true, focus: { record, files: files ?? {} } };
}

export function createPackageUpdater({
  store,
  levelFiles,
  baseline: load,
  settlePackages,
}: {
  store: AgentRevisionStore;
  levelFiles: AgentLevelFiles;
  baseline: BaselineLoader;
  settlePackages: ReturnType<typeof createPackageSaver>["settlePackages"];
}) {
  return {
    async updateImport({
      fetcher,
      userId,
      request,
      runWrite,
    }: Args<PackageAction<UpdateImportResponse>> & { fetcher: PackageFetcher }): Promise<
      PackageAction<UpdateImportResponse>
    > {
      const { folder, ...scope } = { ...request, userId };
      const budget = createFetchBudget();
      return writeImportLevel<PackageAction<UpdateImportResponse>>(
        levelFiles,
        scope,
        runWrite,
        async (here) => {
          const target = requestedImport(here, folder);
          if (!target.ok) return { answer: { response: target } };
          const selected = await updateFocus(fetcher, budget, here, target.record, load);
          if (!selected.ok) return { answer: { response: selected } };
          const planned = await planImport(
            fetcher,
            budget,
            here,
            selected.focus,
            load,
            target.entry,
          );
          if (!planned.ok) return { answer: { response: planned } };
          const group = await planVersionWrites(here, planned.plans, load, planned.reachable);
          if (!Object.keys(group.files).length)
            return {
              answer: { response: { ok: true, status: "up-to-date", folder, packages: [] } },
            };
          return {
            ...group,
            finish: async (result) => {
              const packages = await group.finish(store, result);
              const publications = await group.publish(settlePackages, scope, result);
              return {
                response: { ok: true, status: "updated", folder, packages },
                affectedFolders: packages.map(({ folder }) => folder),
                inverse: packageInverse(result, publications),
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
    },

    async upstreamFile(
      userId: string,
      { path, ...scope }: Pick<Scope, "level" | "projectId"> & { path: string },
    ): Promise<UpstreamFileResponse> {
      const folder = /^packages\/[^/]+\//.exec(path)?.[0];
      if (!folder) return { text: null, commit: null, version: null };
      const here = levelImports(scope.level, await levelFiles.read({ ...scope, userId }));
      const record = here.byFolder.get(folder.slice(PACKAGES_DIR.length, -1))?.record;
      const file = path.slice(folder.length);
      const baseline = await load(record?.taken.baseline);
      return {
        text: baseline && file !== IMPORT_RECORD_PATH ? (fileAt(baseline, file) ?? null) : null,
        commit: record?.taken.commit ?? null,
        version: record?.taken.version ?? null,
      };
    },
  };
}
