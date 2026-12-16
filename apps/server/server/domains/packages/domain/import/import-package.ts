import type {
  ImportFetchFailure,
  ImportPackageRequest,
  ImportPackageResponse,
  InspectImportRequest,
  InspectImportResponse,
} from "@meridian/contracts/agents";
import type { AgentLevelFiles } from "../../ports/agent-level-files.js";
import type { AgentRevisionStore } from "../../ports/agent-revision-store.js";
import type { FetchBudget, FetchedTree, PackageFetcher } from "../../ports/package-fetcher.js";
import { losesRestriction } from "../compile-package.js";
import { createFetchBudget } from "../fetch-budget.js";
import { fileInverse, type PackageAction } from "../package-inverse.js";
import { folderOf } from "../package-levels.js";
import type { createPackageSaver } from "../save-packages.js";
import { fetchForImport } from "./fetch-import.js";
import type { BaselineLoader } from "./import-baseline.js";
import { IMPORT_TRANSLATOR } from "./import-files.js";
import type { ImportRecord } from "./import-record.js";
import { importSource } from "./import-source.js";
import { destination, levelImports } from "./level-imports.js";
import { planPackageVersion, planVersionWrites } from "./plan-package-version.js";
import { previewImport } from "./preview-import.js";
import { resolvedContent, resolveLevel } from "./resolve-level.js";

import {
  failImport,
  type ImportScope,
  type ImportLevel as Level,
  type RunWrite,
  writeImportLevel,
} from "./write-import-level.js";

type UploadedTree = (
  budget: FetchBudget,
) => Promise<ImportFetchFailure | { ok: true; tree: FetchedTree }>;

async function readTree(
  fetcher: PackageFetcher,
  request: InspectImportRequest,
  budget: FetchBudget,
  uploadedTree?: UploadedTree,
) {
  if ("url" in request) return fetchForImport(fetcher, request, budget);
  if (!uploadedTree) return failImport("bad-archive", "Expected an uploaded ZIP.");
  const fetched = await uploadedTree(budget);
  if (fetched.ok && request.pin && request.pin.commit !== fetched.tree.commit)
    return failImport("upload-changed", "The upload no longer matches the reviewed ZIP.");
  return fetched;
}

type Files = Record<string, string>;
function extendSelection(prior: ImportRecord | undefined, request?: readonly string[]) {
  if (request === undefined || ((prior?.url || prior?.upload) && prior.items === undefined))
    return undefined;
  return [...new Set([...(prior?.items ?? []), ...request])].sort();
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
    { held, occupied }: Level,
    request: InspectImportRequest | ImportPackageRequest,
  ) {
    const prior = held.get(source.name)?.record;
    const items = extendSelection(prior, "selection" in request ? request.selection : undefined);
    const built = source.build(items);
    const record: ImportRecord = {
      name: source.name,
      url: source.upstream ? `https://${source.upstream}` : undefined,
      upload:
        "upload" in request
          ? prior?.upload?.digest === tree.commit
            ? prior.upload
            : { name: request.upload, digest: tree.commit, importedAt: new Date().toISOString() }
          : undefined,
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
    const used = new Set(occupied);
    async function plan(record: ImportRecord, title: string, upstream: Files) {
      const prior = held.get(record.name);
      const folderName = prior?.record ? prior.folderName : destination(used, record.name);
      const baseline = await loadBaseline(prior?.record?.taken.baseline);
      return {
        ...planPackageVersion({
          prior: prior?.record ? prior : undefined,
          record,
          baseline: prior?.record ? (baseline ?? null) : {},
          upstream,
          folder: folderOf(folderName),
        }),
        folderName,
        title,
      };
    }
    const { dependencies, root, unresolved, reachable } = await resolveLevel({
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
            ...(root &&
              !record.upload && {
                url: root.url,
                version: root.version,
                subpath: root.subpath,
                content: resolvedContent(root),
              }),
            unresolved,
          },
        },
        source.name,
        built.files,
      ),
      ...dependencies.map(({ name, row, commit, title, files }) => {
        const prior = held.get(name)?.record;
        return plan(
          {
            ...prior,
            name,
            plugin: prior?.plugin ?? row.plugin,
            taken: {
              url: row.url,
              version: row.version,
              commit,
              subpath: row.subpath,
              content: resolvedContent(row),
              translator: IMPORT_TRANSLATOR,
              unresolved: prior?.taken.unresolved,
            },
          },
          title,
          files,
        );
      }),
    ]);
    return { plans, dropped: built.dropped, reachable };
  }

  return {
    async inspectImport({
      fetcher,
      userId,
      request,
      uploadedTree,
      canEditSpace = true,
    }: {
      fetcher: PackageFetcher;
      userId: string;
      request: InspectImportRequest;
      uploadedTree?: UploadedTree;
      canEditSpace?: boolean;
    }): Promise<InspectImportResponse> {
      const budget = createFetchBudget();
      const fetched = await readTree(fetcher, request, budget, uploadedTree);
      if (!fetched.ok) return fetched;
      const { tree } = fetched;
      const source = importSource(tree, {
        hint: request.hint,
        ...("url" in request && { url: request.url }),
      });
      const { projectId } = request;
      const preferred = request.level === "project" && !canEditSpace ? "user" : request.level;
      const [account, space] = await Promise.all([
        levelFiles.read({ level: "user", userId }).then((files) => levelImports("user", files)),
        projectId
          ? levelFiles
              .read({ level: "project", userId, projectId })
              .then((files) => levelImports("project", files))
          : undefined,
      ]);
      const inAccount = account.held.get(source.name)?.record;
      const inSpace = space?.held.get(source.name)?.record;
      const level = request.keepLevel
        ? preferred
        : preferred === "project" && !inSpace && inAccount
          ? "user"
          : preferred === "user" && !inAccount && inSpace && canEditSpace
            ? "project"
            : preferred;
      const live = level === "project" && space ? space : account;
      const { plans, dropped } = await planImport(fetcher, budget, tree, source, live, request);
      const [root, ...dependencies] = plans;
      const changes = Object.assign({}, ...plans.map(({ files }) => files)) as typeof root.files;
      const predicted = new Map<string, Files>();
      for (const [path, { target }] of Object.entries(changes)) {
        const slash = path.indexOf("/", "packages/".length);
        const folder = path.slice(0, slash + 1);
        const name = folder.slice("packages/".length, -1);
        let files = predicted.get(name);
        if (!files) {
          files = { ...live.byFolder.get(name)?.files };
          predicted.set(name, files);
        }
        if (target !== undefined) files[path.slice(slash + 1)] = target;
        else delete files[path.slice(slash + 1)];
      }
      const filesAt = (name: string) => predicted.get(name) ?? live.byFolder.get(name)?.files ?? {};
      const { findings, taken, capabilities } = await previewImport(deps.preview, userId, {
        projectId,
        level,
        folderName: root.folderName,
        files: filesAt(root.folderName),
        items: source.items,
        held: new Set([...live.held.keys(), ...dependencies.map(({ record }) => record.name)]),
        dependencies: dependencies.map(({ folderName }) => ({
          folderName,
          files: filesAt(folderName),
        })),
      });
      const absent = new Set(dropped.map(({ path }) => path));
      return {
        ok: true,
        pin: { commit: tree.commit, ref: tree.ref, path: tree.path },
        title: source.name,
        level,
        existing: [
          ...(inAccount
            ? [{ level: "user" as const, version: inAccount.taken.version ?? null }]
            : []),
          ...(inSpace
            ? [{ level: "project" as const, version: inSpace.taken.version ?? null }]
            : []),
        ],
        folder: folderOf(root.folderName),
        plugin: source.plugin?.name ?? null,
        plugins: source.plugins,
        items: source.items
          .filter(({ sourcePath }) => !absent.has(source.pathInTree(sourcePath)))
          .map((item) => ({
            ...item,
            capability: item.kind === "agent" ? capabilities.get(item.name) : undefined,
          })),
        leftOut: [...source.leftOut, ...dropped].sort((a, b) => a.path.localeCompare(b.path)),
        findings: [...source.translationFindings, ...findings].map((finding) =>
          losesRestriction(finding) ? { ...finding, restrictionLost: true } : finding,
        ),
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
      uploadedTree,
      runWrite,
    }: {
      fetcher: PackageFetcher;
      userId: string;
      request: ImportPackageRequest;
      uploadedTree?: UploadedTree;
      runWrite: RunWrite<PackageAction<ImportPackageResponse>>;
    }): Promise<PackageAction<ImportPackageResponse>> {
      const { level, projectId } = request;
      const scope: ImportScope = { level, userId, projectId };
      const budget = createFetchBudget();
      const fetched = await readTree(fetcher, request, budget, uploadedTree);
      if (!fetched.ok) return { response: fetched };
      const source = importSource(fetched.tree, {
        hint: request.hint,
        ...("url" in request && { url: request.url }),
      });
      return writeImportLevel<PackageAction<ImportPackageResponse>>(
        levelFiles,
        scope,
        runWrite,
        async (here) => {
          const { plans, reachable } = await planImport(
            fetcher,
            budget,
            fetched.tree,
            source,
            here,
            request,
          );
          const [root] = plans;
          const group = await planVersionWrites(
            here,
            plans,
            loadBaseline,
            root.newFolder ? undefined : reachable,
          );
          return {
            ...group,
            finish: async (written) => {
              const packages = await group.finish(store, written);
              const inverse = fileInverse(written);
              const affectedFolders = [root.folder, ...packages.map(({ folder }) => folder)];
              if (!root.newFolder) {
                return {
                  response: {
                    ok: true,
                    status: packages.length ? "updated" : "up-to-date",
                    folder: root.folder,
                    packages,
                  },
                  inverse,
                  affectedFolders,
                };
              }
              const outcomes = await settlePackages(userId, {
                projectId,
                packages: plans.flatMap(({ folder, newFolder, files }) => {
                  if (newFolder) return [{ level, folder }];
                  const paths = Object.keys(files).filter(
                    (path) =>
                      written[path]?.outcome === "created" || written[path]?.outcome === "merged",
                  );
                  return paths.length ? [{ level, folder, paths }] : [];
                }),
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
              const writesByFolder = new Map(
                plans.map(({ folder, upstream }) => [folder, upstream]),
              );
              const response: Extract<ImportPackageResponse, { status: "imported" }> = {
                ok: true,
                status: "imported",
                folder: root.folder,
                packages: outcomes.map(
                  ({ textFiles: liveText, beforePublication: _, ...saved }) => {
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
                  },
                ),
              };
              return { response, inverse, affectedFolders };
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
  };
}
