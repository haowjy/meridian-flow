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
import { type PackageAction, packageInverse } from "../package-inverse.js";
import { folderOf } from "../package-levels.js";
import type { createPackageSaver } from "../save-packages.js";
import { fetchForImport } from "./fetch-import.js";
import type { BaselineLoader } from "./import-baseline.js";
import { importSource } from "./import-source.js";
import { levelImports } from "./level-imports.js";
import { importSelection, planImport } from "./plan-import.js";
import { planVersionWrites } from "./plan-package-version.js";
import { previewImport } from "./preview-import.js";

import {
  failImport,
  type ImportScope,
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
  if (fetched.ok && request.digest && request.digest !== fetched.tree.commit)
    return failImport("upload-changed", "The upload no longer matches the reviewed ZIP.");
  return fetched;
}

type Files = Record<string, string>;
export function createPackageImporter(deps: {
  store: AgentRevisionStore;
  levelFiles: AgentLevelFiles;
  baseline: BaselineLoader;
  settlePackages: ReturnType<typeof createPackageSaver>["settlePackages"];
  preview: Parameters<typeof previewImport>[0];
}) {
  const { levelFiles, store, baseline: loadBaseline, settlePackages } = deps;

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
      const upload = "upload" in request ? request.upload : undefined;
      const planAt = async (target: typeof account) => {
        const { focus, dropped } = importSelection(tree, source, target.held, { upload });
        const { plans } = await planImport(fetcher, budget, target, focus, loadBaseline);
        const [root, ...dependencies] = plans;
        return {
          plans,
          root,
          dropped,
          dependencies,
          summary: {
            folder: folderOf(root.folderName),
            dependencies: dependencies
              .filter(({ record }) => !target.held.has(record.name))
              .map(({ record, title, items }) => ({
                name: record.name,
                title,
                ...(record.taken.url ? { url: record.taken.url } : {}),
                ...(record.taken.version ? { version: record.taken.version } : {}),
                items: (items ?? []).map(({ kind, name, description }) => ({
                  kind,
                  name,
                  description,
                })),
              })),
          },
        };
      };
      const primary = await planAt(live);
      const { plans, root, dropped, dependencies } = primary;
      const userSummary = level === "user" ? primary.summary : (await planAt(account)).summary;
      const projectSummary =
        level === "project"
          ? primary.summary
          : space && canEditSpace
            ? (await planAt(space)).summary
            : undefined;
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
      const { findings, taken } = await previewImport(deps.preview, userId, {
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
      const noted = new Set(source.leftOut.map(({ path }) => path));
      return {
        ok: true,
        revision: { commit: tree.commit, version: tree.version, path: tree.path },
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
        folder: primary.summary.folder,
        plugin: source.plugin?.name ?? null,
        plugins: source.plugins,
        items: source.items.filter(({ sourcePath }) => !absent.has(source.pathInTree(sourcePath))),
        leftOut: [...source.leftOut, ...dropped.filter(({ path }) => !noted.has(path))].sort(
          (a, b) => a.path.localeCompare(b.path),
        ),
        findings: [...source.translationFindings, ...findings].map((finding) =>
          losesRestriction(finding) ? { ...finding, restrictionLost: true } : finding,
        ),
        taken,
        dependencies: primary.summary.dependencies,
        levels: {
          user: userSummary,
          ...(projectSummary ? { project: projectSummary } : {}),
        },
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
          const { focus } = importSelection(fetched.tree, source, here.held, {
            ...request,
            upload: "upload" in request ? request.upload : undefined,
          });
          const planned = await planImport(fetcher, budget, here, focus, loadBaseline);
          const { plans, reachable } = planned;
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
              const affectedFolders = [root.folder, ...packages.map(({ folder }) => folder)];
              const outcomes = await group.publish(settlePackages, scope, written);
              const inverse = packageInverse(written, outcomes);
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
