import type {
  UpdateImportRequest,
  UpdateImportResponse,
  UpstreamFileResponse,
} from "@meridian/contracts/agents";
import type { AgentLevelFiles } from "../../ports/agent-level-files.js";
import type { AgentRevisionStore } from "../../ports/agent-revision-store.js";
import type { PackageFetcher } from "../../ports/package-fetcher.js";
import { createFetchBudget } from "../fetch-budget.js";
import { PACKAGES_DIR } from "../level-packages.js";
import { fileInverse, type PackageAction } from "../package-inverse.js";
import { folderOf } from "../package-levels.js";
import { fetchForImport } from "./fetch-import.js";
import type { BaselineLoader } from "./import-baseline.js";
import { IMPORT_TRANSLATOR } from "./import-files.js";
import { IMPORT_RECORD_PATH, type ImportRecord, type ImportTaken } from "./import-record.js";
import { importSource } from "./import-source.js";
import { destination, levelImports } from "./level-imports.js";
import { planPackageVersion, planVersionWrites } from "./plan-package-version.js";
import { fileAt } from "./plan-update.js";
import { resolvedContent, resolveLevel } from "./resolve-level.js";
import {
  failImport,
  type ImportLevel as Here,
  type RunWrite,
  type ImportScope as Scope,
  writeImportLevel,
} from "./write-import-level.js";

type Files = Record<string, string>;
type Args<R> = { userId: string; request: UpdateImportRequest; runWrite: RunWrite<R> };

function requestedImport(here: Here, folder: string) {
  const entry = here.byFolder.get(folder.slice(PACKAGES_DIR.length, -1));
  if (!entry || entry.text === undefined)
    return failImport("import_not_found", "There is no readable import.toml in that package.");
  if (!entry.record) return failImport("import_unreadable", "Couldn't read import.toml.");
  return { ok: true as const, entry, record: entry.record };
}

function sourceOf(record: ImportRecord) {
  const url = record.url ?? record.taken.url;
  if (!url) return;
  return {
    url: url.startsWith("https://") ? url : `https://${url}`,
    version: record.version,
    subpath: record.subpath ?? (record.url ? undefined : record.taken.subpath),
    hint: record.plugin
      ? { plugin: record.plugin }
      : record.dialect
        ? { dialect: record.dialect }
        : undefined,
  };
}

export function createPackageUpdater({
  store,
  levelFiles,
  baseline: load,
}: {
  store: AgentRevisionStore;
  levelFiles: AgentLevelFiles;
  baseline: BaselineLoader;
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
          const { record } = target;
          const source = sourceOf(record);
          if (!source)
            return {
              answer: {
                response: failImport(
                  "import_unreadable",
                  "import.toml doesn't name an upstream source.",
                ),
              },
            };
          const old = await load(record.taken.baseline);
          const resolved = await resolveLevel({
            fetcher,
            budget,
            baseline: ({ taken }) => load(taken.baseline),
            held: here.held,
            focus: { record, files: old ?? target.entry.files },
            refresh: [record.name],
          });

          let upstream: Files;
          let taken: ImportTaken;
          if (resolved.upstream) {
            const { row, files, commit } = resolved.upstream;
            upstream = files;
            taken = {
              url: row.url,
              version: row.version ?? undefined,
              commit,
              subpath: row.subpath ?? undefined,
              content: resolvedContent(row),
              translator: IMPORT_TRANSLATOR,
              unresolved: resolved.unresolved,
            };
          } else {
            if (!record.url)
              return {
                answer: {
                  response: failImport(
                    "dependency_unresolved",
                    resolved.unresolved ?? "No chosen import reaches this dependency.",
                  ),
                },
              };
            // A graph error must not stop the chosen import's own files from updating.
            const fetched = await fetchForImport(fetcher, source, budget);
            if (!fetched.ok) return { answer: { response: fetched } };
            const translated = importSource(fetched.tree, source);
            if (record.plugin && translated.plugin?.name !== record.plugin)
              return {
                answer: {
                  response: failImport(
                    "plugin_not_found",
                    "The selected plugin is no longer in this repository.",
                  ),
                },
              };
            upstream = translated.build(record.items).files;
            taken = {
              url: translated.upstream,
              version: fetched.tree.ref ?? undefined,
              commit: fetched.tree.commit,
              subpath: translated.subpath,
              content: translated.plugin?.content,
              translator: IMPORT_TRANSLATOR,
              unresolved: resolved.unresolved,
            };
          }

          const occupied = new Set(here.occupied);
          const plan = async (
            name: string,
            next: ImportTaken,
            upstream: Files,
            prior = here.held.get(name),
          ) => {
            const current = prior?.record;
            const baseline = await load(current?.taken.baseline);
            const nextRecord: ImportRecord = { ...current, name, taken: next };
            const change = planPackageVersion({
              prior: current ? prior : undefined,
              record: nextRecord,
              baseline: current ? (baseline ?? null) : {},
              upstream,
              folder: folderOf(current && prior ? prior.folderName : destination(occupied, name)),
            });
            return Object.keys(change.files).length ? change : undefined;
          };

          const plans = (
            await Promise.all([
              plan(record.name, taken, upstream, target.entry),
              ...resolved.dependencies.map(({ name, row, files, commit }) =>
                plan(
                  name,
                  {
                    url: row.url,
                    version: row.version ?? undefined,
                    commit,
                    subpath: row.subpath ?? undefined,
                    content: resolvedContent(row),
                    translator: IMPORT_TRANSLATOR,
                    unresolved: here.held.get(name)?.record?.taken.unresolved,
                  },
                  files,
                ),
              ),
            ])
          ).filter((item) => item !== undefined);
          const group = await planVersionWrites(here, plans, load, resolved.reachable);
          if (!Object.keys(group.files).length)
            return {
              answer: { response: { ok: true, status: "up-to-date", folder, packages: [] } },
            };
          return {
            ...group,
            finish: async (result) => {
              const packages = await group.finish(store, result);
              return {
                response: { ok: true, status: "updated", folder, packages },
                affectedFolders: packages.map(({ folder }) => folder),
                inverse: fileInverse(result),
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
