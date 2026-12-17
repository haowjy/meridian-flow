import {
  agentPackageOf,
  type ImportFetchFailure,
  type UpdateImportRequest,
  type UpdateImportResponse,
  type UpstreamFileResponse,
} from "@meridian/contracts/agents";
import type { AgentLevelFiles } from "../../ports/agent-level-files.js";
import type { PackageFetcher } from "../../ports/package-fetcher.js";
import { createFetchBudget } from "../fetch-budget.js";
import type { PackageAction } from "../package-inverse.js";
import { fetchForImport } from "./fetch-import.js";
import type { BaselineLoader } from "./import-baseline.js";
import { chosenImport, IMPORT_RECORD_PATH, type ImportRecord } from "./import-record.js";
import { importSource } from "./import-source.js";
import { levelImports } from "./level-imports.js";
import { importSelection } from "./plan-import.js";
import { fileAt } from "./plan-update.js";
import type { SelectedRoot } from "./resolve-level.js";
import type { RunVersionAction } from "./run-version-action.js";
import {
  failImport,
  type ImportLevel as Here,
  type RunWrite,
  type ImportScope as Scope,
} from "./write-import-level.js";

type Args<R> = { userId: string; request: UpdateImportRequest; runWrite: RunWrite<R> };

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
  levelFiles,
  baseline: load,
  runVersionAction,
}: {
  levelFiles: AgentLevelFiles;
  baseline: BaselineLoader;
  runVersionAction: RunVersionAction;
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
      const { folder, dependenciesOnly, ...scope } = { ...request, userId };
      const budget = createFetchBudget();
      return runVersionAction({
        fetcher,
        budget,
        scope,
        runWrite,
        refreshDependencies: !dependenciesOnly,
        focusOf: async (here) => {
          const target = here.byFolder.get(folder);
          if (target?.text !== undefined && !target.record)
            return failImport("import_unreadable", "Couldn't read import.toml.");
          if (dependenciesOnly) {
            if (!target?.record)
              return failImport("import_not_found", "There is no import at that folder.");
            const files = (await load(target.record.taken.baseline)) ?? target.files;
            return { ok: true, focus: { record: target.record, files }, target };
          }
          if (!target?.record || !chosenImport(target.record))
            return failImport("import_not_found", "There is no chosen import at that folder.");
          const selected = await updateFocus(fetcher, budget, here, target.record, load);
          return selected.ok ? { ...selected, target } : selected;
        },
      });
    },

    async upstreamFile(
      userId: string,
      { path, ...scope }: Pick<Scope, "level" | "projectId"> & { path: string },
    ): Promise<UpstreamFileResponse> {
      const pkg = agentPackageOf(path);
      if (!pkg?.file) return { text: null, commit: null, version: null };
      const { folder, file } = pkg;
      const here = levelImports(scope.level, await levelFiles.read({ ...scope, userId }));
      const record = here.byFolder.get(folder)?.record;
      const baseline = await load(record?.taken.baseline);
      return {
        text: baseline && file !== IMPORT_RECORD_PATH ? (fileAt(baseline, file) ?? null) : null,
        commit: record?.taken.commit ?? null,
        version: record?.taken.version ?? null,
      };
    },
  };
}
