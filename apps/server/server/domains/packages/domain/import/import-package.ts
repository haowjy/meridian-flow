import { isDeepStrictEqual } from "node:util";
import type {
  ImportPackageRequest,
  ImportPackageResponse,
  InspectImportRequest,
  InspectImportResponse,
} from "@meridian/contracts/agents";
import type {
  AgentLevelFiles,
  ApplyFilesInput,
  LevelFiles,
} from "../../ports/agent-level-files.js";
import type { AgentRevisionStore } from "../../ports/agent-revision-store.js";
import type { FetchBudget, FetchedTree, PackageFetcher } from "../../ports/package-fetcher.js";
import { sourceDigest } from "../compile-package.js";
import { createFetchBudget } from "../fetch-budget.js";
import { folderOf } from "../package-levels.js";
import type { createPackageSaver } from "../save-packages.js";
import { fetchForImport } from "./fetch-import.js";
import { type BaselineLoader, UPSTREAM_COORDINATE } from "./import-baseline.js";
import { IMPORT_TRANSLATOR } from "./import-files.js";
import { IMPORT_RECORD_PATH, type ImportRecord, writeImportRecord } from "./import-record.js";
import { importSource } from "./import-source.js";
import { destination, levelImports } from "./level-imports.js";
import { previewImport } from "./preview-import.js";
import { resolvedContent, resolveLevel } from "./resolve-level.js";

import {
  type ImportScope,
  type ImportLevel as Level,
  type RunWrite,
  writeImportLevel,
} from "./write-import-level.js";

type Files = Record<string, string>;
type ImportPlan = {
  record: ImportRecord;
  title: string;
  baseline: Files;
  creates: Files;
  root?: true;
};

function extendSelection(prior: ImportRecord | undefined, request?: readonly string[]) {
  if (request === undefined || (prior?.url && prior.items === undefined)) return undefined;
  return [...new Set([...(prior?.items ?? []), ...request])].sort();
}

function placePlans({ occupied, held }: Level, plans: ImportPlan[]) {
  const used = new Set(occupied);
  return plans.map((plan) => {
    const prior = held.get(plan.record.name);
    return {
      ...plan,
      prior,
      folderName: prior?.record ? prior.folderName : destination(used, plan.record.name),
    };
  });
}

function writesFor(level: Level, live: LevelFiles, plans: ImportPlan[]) {
  const changes: ApplyFilesInput["files"] = {};
  const writes: Array<{ folder: string; files: Files }> = [];
  for (const { record, baseline, creates, root, prior, folderName } of placePlans(level, plans)) {
    const folder = folderOf(folderName);
    const target = writeImportRecord(record);
    let changed = false;
    for (const [path, text] of Object.entries(creates)) {
      const key = folder + path;
      if (Object.hasOwn(live.files, key) || Object.hasOwn(live.problems, key)) continue;
      changes[key] = { target: text };
      changed = true;
    }
    if (prior?.text !== target) {
      changes[folder + IMPORT_RECORD_PATH] = {
        base: prior?.record ? prior.text : undefined,
        target,
      };
      changed = true;
    }
    if (root || changed) writes.push({ folder, files: baseline });
  }
  return { changes, writes };
}

export function createPackageImporter(deps: {
  store: AgentRevisionStore;
  levelFiles: AgentLevelFiles;
  baseline: BaselineLoader;
  settlePackages: ReturnType<typeof createPackageSaver>["settlePackages"];
  preview: Parameters<typeof previewImport>[0];
}) {
  const { levelFiles, store, baseline: loadBaseline, settlePackages } = deps;

  async function planImport(
    fetcher: PackageFetcher,
    budget: FetchBudget,
    tree: FetchedTree,
    source: ReturnType<typeof importSource>,
    { held }: Level,
    selection?: string[],
  ) {
    const prior = held.get(source.name)?.record;
    const items = extendSelection(prior, selection);
    const built = source.build(items);
    const record: ImportRecord = {
      name: source.name,
      url: `https://${source.upstream}`,
      version: source.explicitRef,
      subpath: source.plugin ? undefined : source.subpath,
      plugin: source.plugin?.name,
      dialect: source.plugin ? undefined : source.dialect,
      items,
      taken: {
        url: source.upstream,
        version: tree.ref ?? undefined,
        commit: tree.commit,
        subpath: source.subpath,
        content: source.plugin?.content,
        translator: IMPORT_TRANSLATOR,
      },
    };
    async function plan(
      record: ImportRecord,
      title: string,
      files: Files,
      root?: true,
    ): Promise<ImportPlan> {
      const prior = held.get(record.name)?.record;
      const was =
        prior &&
        prior.taken.commit === record.taken.commit &&
        prior.taken.url === record.taken.url &&
        prior.taken.subpath === record.taken.subpath
          ? await loadBaseline(prior.taken.baseline)
          : undefined;
      const baseline = { ...was, ...files };
      return {
        record: {
          ...record,
          taken: {
            ...record.taken,
            baseline: sourceDigest({ coordinate: UPSTREAM_COORDINATE, files: baseline }),
          },
        },
        title,
        baseline,
        creates:
          root || !was
            ? files
            : Object.fromEntries(
                Object.entries(files).filter(([path]) => !Object.hasOwn(was, path)),
              ),
        root,
      };
    }
    const { dependencies, root, unresolved } = await resolveLevel({
      fetcher,
      budget,
      baseline: ({ taken }) => loadBaseline(taken.baseline),
      held,
      focus: { record, files: built.files },
    });
    const plans = await Promise.all([
      plan(
        {
          ...record,
          taken: {
            ...record.taken,
            ...(root && { url: root.url, version: root.version, subpath: root.subpath }),
            unresolved,
          },
        },
        source.name,
        built.files,
        true,
      ),
      ...dependencies.map(({ name, row, commit, title, files }) => {
        const prior = held.get(name)?.record;
        return plan(
          {
            ...prior,
            name,
            plugin: prior?.plugin ?? row.plugin,
            taken: prior?.taken ?? {
              url: row.url,
              version: row.version,
              commit,
              subpath: row.subpath,
              content: resolvedContent(row),
              translator: IMPORT_TRANSLATOR,
            },
          },
          title,
          files,
        );
      }),
    ]);
    return { plans, dropped: built.dropped };
  }

  return {
    async inspectImport({
      fetcher,
      userId,
      request,
    }: {
      fetcher: PackageFetcher;
      userId: string;
      request: InspectImportRequest;
    }): Promise<InspectImportResponse> {
      const budget = createFetchBudget();
      const fetched = await fetchForImport(fetcher, request, budget);
      if (!fetched.ok) return fetched;
      const { tree } = fetched;
      const source = importSource(tree, request);
      const { level, projectId } = request;
      const live = levelImports(level, await levelFiles.read({ level, userId, projectId }));
      const { plans, dropped } = await planImport(fetcher, budget, tree, source, live);
      const [root, ...dependencies] = placePlans(live, plans);
      const { findings, taken } = await previewImport(deps.preview, userId, {
        projectId,
        level,
        folderName: root.folderName,
        files: { ...root.baseline, [IMPORT_RECORD_PATH]: writeImportRecord(root.record) },
        items: source.items,
        held: new Set([...live.held.keys(), ...dependencies.map(({ record }) => record.name)]),
        dependencies: dependencies.map(({ folderName, baseline }) => ({
          folderName,
          files: baseline,
        })),
      });
      const absent = new Set(dropped.map(({ path }) => path));
      return {
        ok: true,
        pin: { commit: tree.commit, ref: tree.ref, path: tree.path },
        title: source.name,
        plugin: source.plugin?.name ?? null,
        plugins: source.plugins,
        items: source.items.filter(({ sourcePath }) => !absent.has(source.pathInTree(sourcePath))),
        leftOut: [...source.leftOut, ...dropped].sort((a, b) => a.path.localeCompare(b.path)),
        findings: [...source.translationFindings, ...findings],
        taken,
        dependencies: dependencies
          .filter(({ record }) => !live.held.has(record.name))
          .map(({ record, title }) => ({
            name: record.name,
            title,
            ...(record.taken.url ? { url: record.taken.url } : {}),
          })),
        ...(request.includeTree
          ? {
              tree: {
                repo: tree.repo,
                used: budget.used(),
                files: Object.entries(tree.files).map(([path, bytes]) => ({
                  path,
                  bytes: bytes.byteLength,
                })),
              },
            }
          : {}),
      };
    },

    async importPackage({
      fetcher,
      userId,
      request,
      runWrite,
    }: {
      fetcher: PackageFetcher;
      userId: string;
      request: ImportPackageRequest;
      runWrite: RunWrite;
    }): Promise<ImportPackageResponse> {
      const budget = createFetchBudget();
      const fetched = await fetchForImport(fetcher, request, budget);
      if (!fetched.ok) return fetched;
      const source = importSource(fetched.tree, request);
      const { level, projectId } = request;
      const scope: ImportScope = { level, userId, projectId };
      return writeImportLevel<ImportPackageResponse>(
        levelFiles,
        scope,
        runWrite,
        async (here, live) => {
          const { plans } = await planImport(
            fetcher,
            budget,
            fetched.tree,
            source,
            here,
            request.selection,
          );
          const { changes, writes } = writesFor(here, live, plans);
          return {
            files: changes,
            recheck: (current, live) =>
              isDeepStrictEqual({ changes, writes }, writesFor(current, live, plans)),
            finish: async (written) => {
              await Promise.all(
                writes.map(({ files }) => store.keepSource(UPSTREAM_COORDINATE, files)),
              );
              const outcomes = await settlePackages(userId, {
                projectId,
                packages: writes.map(({ folder }) => ({ level, folder })),
              });
              for (const saved of outcomes) {
                for (const [path, change] of Object.entries(written)) {
                  if (change.outcome !== "skipped" || !path.startsWith(saved.folder)) continue;
                  const file = path.slice(saved.folder.length);
                  saved.leftOut.push(file);
                  saved.findings.push({
                    file,
                    code: "flow.import-path-occupied",
                    severity: "warning",
                    path: [],
                    message: `${file} is already occupied; Import kept what's there.`,
                  });
                }
              }
              const writesByFolder = new Map(writes.map(({ folder, files }) => [folder, files]));
              return {
                ok: true,
                packages: outcomes.map(({ textFiles: liveText, ...saved }) => {
                  const baseline = writesByFolder.get(saved.folder);
                  const textFiles =
                    liveText &&
                    baseline &&
                    saved.findings.every((item) => item.severity !== "error")
                      ? liveText.filter((path) => Object.hasOwn(baseline, path)).sort()
                      : undefined;
                  return {
                    level,
                    folder: saved.folder,
                    outcome: saved,
                    ...(textFiles?.length ? { textFiles } : {}),
                  };
                }),
              };
            },
          };
        },
        { dependencies: true },
      );
    },
  };
}
