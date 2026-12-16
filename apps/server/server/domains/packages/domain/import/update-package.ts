import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  UndoUpdateResponse,
  UpdateImportRequest,
  UpdateImportResponse,
  UpstreamFileResponse,
} from "@meridian/contracts/agents";
import type {
  AgentLevelFiles,
  ApplyFilesInput,
  FileChanges,
} from "../../ports/agent-level-files.js";
import type { AgentRevisionStore } from "../../ports/agent-revision-store.js";
import type { PackageFetcher } from "../../ports/package-fetcher.js";
import { sourceDigest } from "../compile-package.js";
import { createFetchBudget } from "../fetch-budget.js";
import { PACKAGES_DIR } from "../level-packages.js";
import { MANIFEST_PATH } from "../mars.js";
import { folderOf } from "../package-levels.js";
import { fetchForImport } from "./fetch-import.js";
import { type BaselineLoader, UPSTREAM_COORDINATE } from "./import-baseline.js";
import { IMPORT_TRANSLATOR } from "./import-files.js";
import {
  chosenImport,
  IMPORT_RECORD_PATH,
  type ImportPrevious,
  type ImportRecord,
  type ImportTaken,
  writeImportRecord,
} from "./import-record.js";
import { importSource } from "./import-source.js";
import {
  dependenciesOf,
  destination,
  levelImports,
  reachableDependencies,
} from "./level-imports.js";
import { fileAt, planUndoUpdate, planUpdate } from "./plan-update.js";
import { resolvedContent, resolveLevel } from "./resolve-level.js";
import { hasPrevious, updateHistory } from "./update-history.js";
import {
  failImport as fail,
  type ImportLevel as Here,
  type RunWrite,
  type ImportScope as Scope,
  writeImportLevel,
} from "./write-import-level.js";

type Files = Record<string, string>;
type Edits = ApplyFilesInput["files"];
type Args<R> = { userId: string; request: UpdateImportRequest; runWrite: RunWrite<R> };

const unavailable = () => fail("baseline_unavailable", "The earlier version isn't available.");
const noUndo = () => fail("nothing_to_undo", "There is no update to undo.");
const inFolder = (folder: string, files: Edits): Edits =>
  Object.fromEntries(Object.entries(files).map(([path, edit]) => [folder + path, edit]));

function requestedImport(here: Here, folder: string) {
  const entry = here.byFolder.get(folder.slice(PACKAGES_DIR.length, -1));
  if (!entry || entry.text === undefined)
    return fail("import_not_found", "There is no readable import.toml in that package.");
  if (!entry.record) return fail("import_unreadable", "Couldn't read import.toml.");
  if (here.held.get(entry.name) !== entry)
    return fail("duplicate_import", "Another folder already holds this import.");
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

function actualPaths(result: FileChanges, folder: string, planned: ReturnType<typeof planUpdate>) {
  const was = (path: string, outcome: string) => result[folder + path]?.outcome === outcome;
  return {
    replaced: planned.replaced.filter((path) => was(path, "merged")),
    created: planned.created.filter((path) => was(path, "created")),
    deleted: planned.deleted.filter((path) => was(path, "deleted")),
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
    }: Args<UpdateImportResponse> & { fetcher: PackageFetcher }): Promise<UpdateImportResponse> {
      const { folder, ...scope } = { ...request, userId };
      const budget = createFetchBudget();
      return writeImportLevel<UpdateImportResponse>(
        levelFiles,
        scope,
        runWrite,
        async (here) => {
          const target = requestedImport(here, folder);
          if (!target.ok) return { answer: target };
          const { record } = target;
          const source = sourceOf(record);
          if (!source)
            return {
              answer: fail("import_unreadable", "import.toml doesn't name an upstream source."),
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
                answer: fail(
                  "dependency_unresolved",
                  resolved.unresolved ?? "No chosen import reaches this dependency.",
                ),
              };
            // A graph error must not stop the chosen import's own files from updating.
            const fetched = await fetchForImport(fetcher, source, budget);
            if (!fetched.ok) return { answer: fetched };
            const translated = importSource(fetched.tree, source);
            if (record.plugin && translated.plugin?.name !== record.plugin)
              return {
                answer: fail(
                  "plugin_not_found",
                  "The selected plugin is no longer in this repository.",
                ),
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

          const update = randomUUID();
          const members: string[] = [];
          const occupied = new Set(here.occupied);
          async function plan(
            name: string,
            next: ImportTaken,
            upstream: Files,
            recordOnly = false,
          ) {
            const prior = here.held.get(name);
            const current = prior?.record;
            const baseline = await load(current?.taken.baseline);
            const moved =
              !current ||
              current.taken.commit !== next.commit ||
              !isDeepStrictEqual(current.taken.content, next.content) ||
              current.taken.translator !== next.translator ||
              current.taken.unresolved !== next.unresolved;
            if (!recordOnly && !moved && (!baseline || isDeepStrictEqual(baseline, upstream)))
              return;
            const edits = planUpdate({
              baseline: recordOnly ? upstream : current ? (baseline ?? null) : {},
              upstream,
              live: prior?.files ?? {},
            });
            const previous: ImportPrevious = {
              ...(current ? current.taken : { added: true as const }),
              update,
              members,
              replaced: edits.replaced,
              created: edits.created,
              deleted: edits.deleted,
            };
            const record: ImportRecord = {
              ...current,
              name,
              taken: {
                ...next,
                baseline: sourceDigest({ coordinate: UPSTREAM_COORDINATE, files: upstream }),
              },
              previous,
            };
            return {
              record,
              previous,
              edits,
              upstream,
              folder: folderOf(current && prior ? prior.folderName : destination(occupied, name)),
              newFolder: !current,
              base: current ? prior?.text : undefined,
            };
          }

          const plans = (
            await Promise.all([
              plan(record.name, taken, upstream),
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
          const reachable = resolved.reachable;
          if (reachable) {
            const manifests = new Map(
              plans.flatMap(({ record, edits }) =>
                Object.hasOwn(edits.applyFiles, MANIFEST_PATH)
                  ? [[record.name, edits.applyFiles[MANIFEST_PATH].target] as const]
                  : [],
              ),
            );
            const children = (name: string) => {
              const text = manifests.has(name)
                ? manifests.get(name)
                : here.held.get(name)?.files[MANIFEST_PATH];
              return text === undefined
                ? []
                : Object.keys(dependenciesOf({ [MANIFEST_PATH]: text }));
            };
            for (const { name, record } of here.held.values()) {
              if (!chosenImport(record)) continue;
              for (const used of reachableDependencies(name, children)) reachable.add(used);
            }
          }
          const removals = reachable
            ? await Promise.all(
                [...here.held.values()].flatMap((entry) => {
                  const record = entry.record;
                  if (!record || chosenImport(record) || reachable.has(record.name)) return [];
                  return [
                    load(record.taken.baseline).then((baseline) => ({
                      folder: folderOf(entry.folderName),
                      folderName: entry.folderName,
                      base: entry.text,
                      record,
                      edits: planUpdate({
                        baseline: baseline ?? null,
                        upstream: {},
                        live: entry.files,
                      }),
                    })),
                  ];
                }),
              )
            : [];
          // When only dependencies changed, the requested package still carries the group's Undo.
          if (
            !plans.some((plan) => plan.record.name === record.name) &&
            (plans.length || removals.length)
          ) {
            const metadata = await plan(record.name, taken, upstream, true);
            if (metadata) plans.unshift(metadata);
          }
          if (!plans.length) return { answer: { ok: true, status: "up-to-date", packages: [] } };

          members.push(...plans.map(({ record }) => record.name));
          const owner = plans.find((plan) => plan.record.name === record.name);
          if (owner && removals.length) {
            owner.previous.removed = removals.map(
              ({ folderName, record: { previous: _, ...record }, edits }) => ({
                folder: folderName,
                record,
                deleted: edits.deleted,
              }),
            );
          }

          const files: Edits = {};
          for (const change of [...plans, ...removals]) {
            Object.assign(files, inFolder(change.folder, change.edits.applyFiles));
            files[change.folder + IMPORT_RECORD_PATH] = {
              base: change.base,
              target: "previous" in change ? writeImportRecord(change.record) : undefined,
            };
          }
          return {
            files,
            pruneFolders: removals.map(({ folderName }) => `${PACKAGES_DIR}${folderName}`),
            recheck: (current) =>
              plans.every(
                ({ folder, newFolder }) => !newFolder || !current.occupied.has(folder.slice(0, -1)),
              ),
            finish: async (result) => {
              await Promise.all(
                plans.map(({ upstream }) => store.keepSource(UPSTREAM_COORDINATE, upstream)),
              );
              const packages = [...plans, ...removals].map(({ folder, edits }) => {
                const { applyFiles: _, ...lists } = edits;
                return {
                  folder,
                  ...lists,
                  ...actualPaths(result, folder, edits),
                  skipped: Object.keys(edits.applyFiles).filter((path) => {
                    const outcome = result[folder + path]?.outcome;
                    return outcome === "skipped" || outcome === "kept";
                  }),
                };
              });
              const corrections: Edits = {};
              for (const { record, previous, folder, edits } of plans) {
                const base = files[folder + IMPORT_RECORD_PATH].target;
                const target = writeImportRecord({
                  ...record,
                  previous: {
                    ...previous,
                    ...actualPaths(result, folder, edits),
                    removed: previous.removed?.map((item) => ({
                      ...item,
                      deleted: item.deleted.filter(
                        (path) => result[folderOf(item.folder) + path]?.outcome === "deleted",
                      ),
                    })),
                  },
                });
                if (base !== target) corrections[folder + IMPORT_RECORD_PATH] = { base, target };
              }
              if (Object.keys(corrections).length)
                await (
                  await levelFiles.prepareFiles({ ...scope, files: corrections })
                ).applyFiles();
              return { ok: true as const, status: "updated" as const, packages };
            },
          };
        },
        { dependencies: true },
      );
    },

    async undoImportUpdate({
      userId,
      request,
      runWrite,
    }: Args<UndoUpdateResponse>): Promise<UndoUpdateResponse> {
      const { folder, ...scope } = { ...request, userId };
      return writeImportLevel<UndoUpdateResponse>(levelFiles, scope, runWrite, async (here) => {
        const target = requestedImport(here, folder);
        if (!target.ok)
          return { answer: target.error.code === "import_not_found" ? noUndo() : target };
        if (!hasPrevious(target.record)) return { answer: noUndo() };
        const { previous } = target.record;
        const history = await updateHistory(here, load)(previous);
        if (history.status !== "ready")
          return { answer: history.status === "incomplete" ? noUndo() : unavailable() };
        const files: Edits = {};
        const packages: string[] = [];
        const pruneFolders: string[] = [];
        for (const { entry, record, oldBaseline, newBaseline, removed } of history.members) {
          if ("added" in record.previous) pruneFolders.push(`${PACKAGES_DIR}${entry.folderName}`);
          const folder = folderOf(entry.folderName);
          packages.push(folder);
          Object.assign(
            files,
            inFolder(
              folder,
              planUndoUpdate({
                previous: record.previous,
                oldBaseline,
                newBaseline,
                live: entry.files,
              }),
            ),
          );
          for (const item of removed) {
            const folder = folderOf(item.folder);
            packages.push(folder);
            files[folder + IMPORT_RECORD_PATH] = { target: writeImportRecord(item.record) };
            for (const path of item.deleted)
              files[folder + path] = { target: item.baseline?.[path] };
          }
        }
        return {
          files,
          pruneFolders,
          recheck: async (current) =>
            (await updateHistory(current, load)(previous)).status === "ready",
          finish: async () => ({ ok: true, packages }),
        };
      });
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
