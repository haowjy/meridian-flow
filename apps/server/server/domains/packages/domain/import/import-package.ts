import { isDeepStrictEqual } from "node:util";
import type {
  ImportFetchFailure,
  ImportPackageRequest,
  ImportPackageResponse,
  InspectImportRequest,
  InspectImportResponse,
} from "@meridian/contracts/agents";
import { normalEntryName } from "@meridian/contracts/context-entry-validation";
import type {
  AgentLevelFiles,
  ApplyFilesInput,
  LevelFiles,
} from "../../ports/agent-level-files.js";
import type { AgentRevisionStore } from "../../ports/agent-revision-store.js";
import {
  FetchBudgetError,
  type FetchedTree,
  PackageFetchError,
  type PackageFetcher,
} from "../../ports/package-fetcher.js";
import { sourceDigest } from "../compile-package.js";
import { createFetchBudget } from "../fetch-budget.js";
import { splitLevel } from "../level-packages.js";
import { MARS_VERSION, selectPackageVersion } from "../mars.js";
import { folderOf } from "../package-levels.js";
import type { createPackageSaver } from "../save-packages.js";
import { parseGithubUrl } from "./github-source.js";
import {
  IMPORT_RECORD_PATH,
  type ImportRecord,
  readPackageImport,
  writeImportRecord,
} from "./import-record.js";
import { importSource } from "./import-source.js";

export const UPSTREAM_COORDINATE = "upstream";
type RunWrite = <T>(operation: () => Promise<T>) => Promise<T>;
type Scope = Pick<ApplyFilesInput, "level" | "userId" | "projectId">;

async function fetchForImport(
  fetcher: PackageFetcher,
  request: InspectImportRequest & { pin?: ImportPackageRequest["pin"] },
): Promise<
  | ImportFetchFailure
  | { ok: true; tree: FetchedTree; used: ReturnType<ReturnType<typeof createFetchBudget>["used"]> }
> {
  const budget = createFetchBudget();
  const { url, pin } = request;
  try {
    let tag: string | undefined;
    if (!pin && parseGithubUrl(url).segments.length === 0) {
      const available = await fetcher.listTags(url, budget);
      const choice = selectPackageVersion({ available, constraints: [["import", null]] });
      if ("tag" in choice) tag = choice.tag;
    }
    const tree = await fetcher.fetchTree({ url, pin, tag }, budget);
    return { ok: true, tree, used: budget.used() };
  } catch (error) {
    if (error instanceof PackageFetchError)
      return { ok: false, error: { code: error.code, message: error.message } };
    if (error instanceof FetchBudgetError)
      return { ok: false, error: { code: error.budget, message: error.message } };
    throw error;
  }
}

function destination(scope: Scope, live: LevelFiles, name: string) {
  const split = splitLevel(scope.level, live);
  for (const item of split.imports) {
    const read = readPackageImport(item.source.files);
    if (read && "record" in read && read.record.name === name)
      return {
        folder: folderOf(item.name),
        record: read.record,
        text: item.source.files[IMPORT_RECORD_PATH],
      };
  }
  const occupied = new Set(live.directories);
  for (const item of split.imports) occupied.add(folderOf(item.name).slice(0, -1));
  for (const path of [...Object.keys(live.files), ...Object.keys(live.problems)])
    occupied.add(path);
  const stem = normalEntryName("folder", name);
  let folder = folderOf(stem);
  for (let n = 2; occupied.has(folder.slice(0, -1)); n++) {
    const suffix = ` (${n})`;
    const shortened = Array.from(stem.slice(0, 255 - suffix.length))
      .join("")
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimEnd();
    folder = folderOf(shortened + suffix);
  }
  return { folder };
}

function extendSelection(
  prior: ImportRecord | undefined,
  request: ImportPackageRequest["selection"],
) {
  if (request === undefined || (prior && prior.items === undefined)) return undefined;
  return [...new Set([...(prior?.items ?? []), ...request])].sort();
}

export function createPackageImporter(deps: {
  store: AgentRevisionStore;
  levelFiles: AgentLevelFiles;
  saver: Pick<ReturnType<typeof createPackageSaver>, "previewImport" | "savePackages">;
}) {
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
      const fetched = await fetchForImport(fetcher, request);
      if (!fetched.ok) return fetched;
      const { tree, used } = fetched;
      const source = importSource(tree, request);
      const { files, dropped } = source.build();
      const { findings, taken } = await deps.saver.previewImport(userId, {
        projectId: request.projectId,
        name: source.name,
        files,
        items: source.items,
      });
      const absent = new Set(dropped.map(({ path }) => path));
      return {
        ok: true,
        pin: { commit: tree.commit, ref: tree.ref, path: tree.path },
        title: source.name,
        suggestedName: source.name,
        plugin: source.plugin ?? null,
        plugins: source.plugins,
        items: source.items.filter(({ sourcePath }) => !absent.has(source.pathInTree(sourcePath))),
        leftOut: [...source.leftOut, ...dropped].sort((a, b) => a.path.localeCompare(b.path)),
        findings: [...source.translationFindings, ...findings],
        taken,
        tree: {
          repo: tree.repo,
          used,
          files: Object.entries(tree.files).map(([path, bytes]) => ({
            path,
            bytes: bytes.byteLength,
          })),
        },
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
      const fetched = await fetchForImport(fetcher, request);
      if (!fetched.ok) return fetched;
      const source = importSource(fetched.tree, request);
      const { level, projectId } = request;
      const scope = { level, userId, projectId };
      const creationPaths = (live: LevelFiles, folder: string, files: Record<string, string>) =>
        Object.keys(files).filter(
          (path) =>
            !Object.hasOwn(live.files, folder + path) &&
            !Object.hasOwn(live.problems, folder + path),
        );
      const plan = (live: LevelFiles) => {
        const dest = destination(scope, live, source.name);
        const items = extendSelection(dest.record, request.selection);
        const { files } = source.build(items);
        const baseline = sourceDigest({ coordinate: UPSTREAM_COORDINATE, files });
        const record: ImportRecord = {
          name: source.name,
          url: `https://${source.upstream}`,
          version: source.explicitRef,
          subpath: source.plugin ? undefined : source.subpath,
          plugin: source.plugin,
          dialect: source.plugin ? undefined : source.dialect,
          items,
          taken: {
            url: source.upstream,
            version: fetched.tree.ref ?? undefined,
            commit: fetched.tree.commit,
            subpath: source.subpath,
            translator: MARS_VERSION,
            baseline,
          },
        };
        const target = writeImportRecord(record);
        const paths = creationPaths(live, dest.folder, files);
        const changes: ApplyFilesInput["files"] = Object.fromEntries(
          paths.map((path) => [dest.folder + path, { target: files[path] }]),
        );
        if (dest.text !== target)
          changes[dest.folder + IMPORT_RECORD_PATH] = { base: dest.text, target };
        return { dest, files, changes, paths };
      };

      const { levelFiles, store, saver } = deps;
      for (;;) {
        const { dest, files, changes, paths } = plan(await levelFiles.read(scope));
        const { folder } = dest;
        const prepared = await levelFiles.prepareFiles({ ...scope, files: changes });
        const outcome = await runWrite(async () => {
          // Preparing new rooms does I/O outside the lock. Another import may claim the folder meanwhile.
          const live = await levelFiles.read(scope);
          const current = destination(scope, live, source.name);
          if (
            current.folder !== folder ||
            current.text !== dest.text ||
            !isDeepStrictEqual(creationPaths(live, folder, files), paths)
          )
            return;
          await store.keepSource(UPSTREAM_COORDINATE, files);
          const written = await prepared.applyFiles();
          const outcomes = await saver.savePackages(userId, {
            projectId,
            packages: [{ level, folder }],
          });
          for (const saved of outcomes) {
            for (const [path, change] of Object.entries(written)) {
              if (change.outcome !== "skipped") continue;
              const file = path.slice(folder.length);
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
          return outcomes;
        });
        if (outcome)
          return {
            ok: true,
            packages: outcome.map((saved) => ({ level, folder, outcome: saved })),
          };
      }
    },
  };
}
