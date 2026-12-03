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
  type FetchBudget,
  FetchBudgetError,
  type FetchedTree,
  PackageFetchError,
  type PackageFetcher,
} from "../../ports/package-fetcher.js";
import { sourceDigest } from "../compile-package.js";
import { createFetchBudget } from "../fetch-budget.js";
import { MARS_VERSION, selectVersion } from "../mars.js";
import { folderOf } from "../package-levels.js";
import type { PackageSaver } from "../save-packages.js";
import { parseGithubUrl } from "./github-source.js";
import { IMPORT_RECORD_PATH, type ImportRecord, writeImportRecord } from "./import-record.js";
import { importSource } from "./import-source.js";
import { levelImports } from "./level-imports.js";
import { previewImport } from "./preview-import.js";
import { resolveLevel } from "./resolve-level.js";

type RunWrite = <T>(operation: () => Promise<T>) => Promise<T>;
type Scope = Pick<ApplyFilesInput, "level" | "userId" | "projectId">;
type Files = Record<string, string>;
type Level = ReturnType<typeof levelImports>;
const UPSTREAM_COORDINATE = "upstream";
const MAX_IMPORT_ATTEMPTS = 5;
type ImportPlan = {
  record: ImportRecord;
  title: string;
  baseline: Files;
  creates: Files;
  root?: true;
};

async function fetchForImport(
  fetcher: PackageFetcher,
  request: InspectImportRequest & { pin?: ImportPackageRequest["pin"] },
  budget: FetchBudget,
): Promise<ImportFetchFailure | { ok: true; tree: FetchedTree }> {
  const { url } = request;
  let { pin } = request;
  try {
    if (!pin && parseGithubUrl(url).segments.length === 0) {
      const available = await fetcher.listTags(url, budget);
      const choice = selectVersion({
        available: available.map(({ tag }) => tag),
        constraints: [["import", null]],
      });
      if ("tag" in choice) {
        const tag = available.find(({ tag }) => tag === choice.tag);
        if (tag) pin = { commit: tag.commit, ref: tag.tag, path: "" };
      }
    }
    return { ok: true, tree: await fetcher.fetchTree({ url, pin }, budget) };
  } catch (error) {
    if (error instanceof PackageFetchError)
      return { ok: false, error: { code: error.code, message: error.message } };
    if (error instanceof FetchBudgetError)
      return { ok: false, error: { code: error.budget, message: error.message } };
    throw error;
  }
}

function destination(occupied: Set<string>, label: string) {
  const stem = normalEntryName("folder", label);
  let name = stem;
  for (let n = 2; occupied.has(folderOf(name).slice(0, -1)); n++) {
    const suffix = ` (${n})`;
    const shortened = stem
      .slice(0, 255 - suffix.length)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimEnd();
    name = shortened + suffix;
  }
  occupied.add(folderOf(name).slice(0, -1));
  return name;
}

function extendSelection(prior: ImportRecord | undefined, request?: readonly string[]) {
  if (request === undefined || (prior?.url && prior.items === undefined)) return undefined;
  return [...new Set([...(prior?.items ?? []), ...request])].sort();
}

const graphOf = ({ held }: Level) =>
  [...held.values()].map(({ name, folderName, text }) => ({ name, folderName, text }));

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
  saver: Pick<PackageSaver, "savePackages">;
  preview: Parameters<typeof previewImport>[0];
}) {
  const { levelFiles, store, saver } = deps;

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
      plugin: source.plugin,
      dialect: source.plugin ? undefined : source.dialect,
      items,
      taken: {
        url: source.upstream,
        version: tree.ref ?? undefined,
        commit: tree.commit,
        subpath: source.subpath,
        translator: MARS_VERSION,
      },
    };
    const baselines = new Map<string, Promise<Files | undefined>>();
    function loadBaseline({ taken }: ImportRecord) {
      if (!taken.baseline) return Promise.resolve(undefined);
      const cached = baselines.get(taken.baseline);
      if (cached) return cached;
      const loaded = store
        .readSourceByDigest(UPSTREAM_COORDINATE, taken.baseline)
        .then((source) => source?.files);
      baselines.set(taken.baseline, loaded);
      return loaded;
    }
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
          ? await loadBaseline(prior)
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
      baseline: loadBaseline,
      held,
      added: { record, files: built.files },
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
            taken: prior?.taken ?? {
              url: row.url,
              version: row.version,
              commit,
              subpath: row.subpath,
              translator: MARS_VERSION,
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
        plugin: source.plugin ?? null,
        plugins: source.plugins,
        items: source.items.filter(({ sourcePath }) => !absent.has(source.pathInTree(sourcePath))),
        leftOut: [...source.leftOut, ...dropped].sort((a, b) => a.path.localeCompare(b.path)),
        findings: [...source.translationFindings, ...findings],
        taken,
        dependencies: dependencies
          .filter(({ record }) => !live.held.has(record.name))
          .map(({ record, title }) => ({ name: record.name, title })),
        tree: {
          repo: tree.repo,
          used: budget.used(),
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
      const budget = createFetchBudget();
      const fetched = await fetchForImport(fetcher, request, budget);
      if (!fetched.ok) return fetched;
      const source = importSource(fetched.tree, request);
      const { level, projectId } = request;
      const scope: Scope = { level, userId, projectId };
      for (let attempt = 0; attempt < MAX_IMPORT_ATTEMPTS; attempt++) {
        const snapshot = await levelFiles.read(scope);
        const here = levelImports(level, snapshot);
        const { plans } = await planImport(
          fetcher,
          budget,
          fetched.tree,
          source,
          here,
          request.selection,
        );
        const { changes, writes } = writesFor(here, snapshot, plans);
        const prepared = await levelFiles.prepareFiles({ ...scope, files: changes });
        const outcome = await runWrite(async () => {
          // Preparing rooms and fetching dependencies run outside the write lock.
          const live = await levelFiles.read(scope);
          const current = levelImports(level, live);
          if (!isDeepStrictEqual(graphOf(here), graphOf(current))) return;
          const rechecked = writesFor(current, live, plans);
          if (!isDeepStrictEqual({ changes, writes }, rechecked)) return;
          await Promise.all(
            writes.map(({ files }) => store.keepSource(UPSTREAM_COORDINATE, files)),
          );
          const written = await prepared.applyFiles();
          const outcomes = await saver.savePackages(userId, {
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
          return outcomes;
        });
        if (outcome)
          return {
            ok: true,
            packages: outcome.map((saved) => ({ level, folder: saved.folder, outcome: saved })),
          };
      }
      return {
        ok: false,
        error: {
          code: "level-changed",
          message: "Agent files kept changing. Try the import again.",
        },
      };
    },
  };
}
