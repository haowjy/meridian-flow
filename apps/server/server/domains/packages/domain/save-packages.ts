import {
  type AgentFileChange,
  type AgentPackageStatus,
  type AgentsLevel,
  type RevertPackageRequest,
  type RevertPackageResponse,
  type SaveOutcome,
  shownFindings,
} from "@meridian/contracts/agents";
import type { AgentLevelFiles } from "../ports/agent-level-files.js";
import type { AgentRevisionStore, PackageSave } from "../ports/agent-revision-store.js";
import {
  type AgentModels,
  modelListFallsBackToFlowDefault,
  unofferedEntries,
} from "./agent-model.js";
import {
  type CompiledPackage,
  isError,
  losesRestriction,
  manifestFindings,
  type PackageDiagnostic,
} from "./compile-package.js";
import { chosenImport, IMPORT_RECORD_PATH } from "./import/import-record.js";
import { dependenciesOf, reachableDependencies } from "./import/level-imports.js";
import { defaultManifest, splitLevel } from "./level-packages.js";
import { agentPath, MANIFEST_PATH, skillSlugOf } from "./mars.js";
import { fileInverse, type PackageAction, type PackageInverse } from "./package-inverse.js";
import {
  agentsOf,
  folderOf,
  type LivePackageLevel,
  type PackageLevel,
  type PackageLevels,
  winners,
} from "./package-levels.js";
import { nameCatalog, nameFindings } from "./resolve-agent-names.js";

type RevertScope = Pick<RevertPackageRequest, "level" | "projectId">;

export interface PackageSaver {
  prepareRevert(
    userId: string,
    request: Omit<RevertPackageRequest, "commandId">,
  ): Promise<() => Promise<PackageAction<RevertPackageResponse>>>;
  undoPackage(
    userId: string,
    scope: RevertScope,
    inverse: PackageInverse,
  ): Promise<{ kept: number }>;
  savePackage(
    userId: string,
    input: {
      projectId?: string;
      level: AgentsLevel;
      folder: string;
      path?: string;
      by?: "writer" | "ai";
    },
  ): Promise<PackageAction<{ outcomes: SaveOutcome[] }>>;
  savePackages(
    userId: string,
    input: {
      by?: "writer" | "ai";
      projectId?: string;
      packages: "all" | Array<{ level: AgentsLevel; folder: string; paths?: readonly string[] }>;
    },
  ): Promise<SaveOutcome[]>;
}
type PackageSaveOutcome = SaveOutcome & {
  textFiles?: string[];
  beforePublication?: string | null;
};

const WRITER_LEVELS = ["user", "project"] as const;

function writtenFiles(
  files: Record<string, string> | undefined,
  level: AgentsLevel,
  folder: string,
): Record<string, string> {
  const { [MANIFEST_PATH]: manifest, ...rest } = files ?? {};
  return folder === "" && manifest === defaultManifest(level)
    ? rest
    : { ...rest, ...(manifest === undefined ? {} : { [MANIFEST_PATH]: manifest }) };
}

function changesOf(
  before: Record<string, string> | undefined,
  after: CompiledPackage | undefined,
  level: AgentsLevel,
  folder: string,
): AgentFileChange[] {
  const was = writtenFiles(before, level, folder);
  const now = writtenFiles(after?.files, level, folder);
  return [...new Set([...Object.keys(was), ...Object.keys(now)])].sort().flatMap((path) => {
    if (after && Object.hasOwn(after.problems, path)) return [];
    const change = !Object.hasOwn(was, path)
      ? "added"
      : !Object.hasOwn(now, path)
        ? "deleted"
        : was[path] !== now[path]
          ? "changed"
          : null;
    return change ? [{ path: `${folder}${path}`, change }] : [];
  });
}

function orderedFindings(findings: readonly PackageDiagnostic[]): PackageDiagnostic[] {
  const warnings = findings.filter((item) => item.severity === "warning");
  return [
    ...findings.filter(isError),
    ...warnings.filter(losesRestriction),
    ...warnings.filter((item) => !losesRestriction(item)),
    ...findings.filter((item) => item.severity === "info"),
  ];
}

function packagesOf(level: PackageLevel | undefined): Map<string, CompiledPackage> {
  const packages = new Map<string, CompiledPackage>();
  if (level?.root) packages.set("", level.root);
  for (const item of level?.imports ?? []) packages.set(folderOf(item.name), item.package);
  return packages;
}

const byFolder = (a: string, b: string) =>
  a === b ? 0 : a === "" ? -1 : b === "" ? 1 : a < b ? -1 : 1;

function isTextOnlyPackage(
  pkg: CompiledPackage | undefined,
  saved: CompiledPackage | undefined,
): boolean {
  return (
    pkg?.importRecord !== undefined &&
    saved === undefined &&
    !Object.hasOwn(pkg.files, MANIFEST_PATH) &&
    !Object.hasOwn(pkg.problems, MANIFEST_PATH) &&
    pkg.agents.length === 0 &&
    pkg.skills.length === 0
  );
}

export function createPackageSaver(input: {
  store: AgentRevisionStore;
  levels: PackageLevels;
  levelFiles: AgentLevelFiles;
  models: AgentModels;
  modelsForUser?: (userId: string) => Promise<AgentModels>;
  onSaved?: (userId: string, projectId: string | undefined, level: AgentsLevel) => void;
}) {
  const { store, levels, levelFiles } = input;
  const resolveModels = (userId: string) =>
    input.modelsForUser ? input.modelsForUser(userId) : Promise.resolve(input.models);
  type Saves = Awaited<ReturnType<PackageLevels["readSaves"]>>;

  const savedPackageOf = async (save: PackageSave | null | undefined) =>
    save?.packageRevisionId ? levels.savedPackage(save.packageRevisionId) : undefined;

  function findingsOf(
    pkg: CompiledPackage | undefined,
    held: ReadonlySet<string>,
    models: AgentModels = input.models,
  ): PackageDiagnostic[] {
    if (!pkg) return [];
    return [
      ...pkg.findings,
      ...manifestFindings(pkg, held),
      ...Object.entries(pkg.problems).flatMap(([file, message]): PackageDiagnostic[] =>
        pkg.findings.some((item) => item.file === file && isError(item))
          ? []
          : [{ file, severity: "error", code: "flow.file-unreadable", path: [], message }],
      ),
      ...pkg.agents.flatMap(({ slug, definition }): PackageDiagnostic[] => {
        if (!definition) return [];
        const { metadata } = definition;
        const finding = { file: agentPath(slug), code: "flow.model-unoffered", path: ["models"] };
        if (modelListFallsBackToFlowDefault(metadata, models)) {
          return [
            {
              ...finding,
              severity: "warning",
              message:
                "This Agent's model list has no usable default, so it runs on Flow's default.",
            },
          ];
        }
        return unofferedEntries(metadata, models.offeredModels).map((name) => ({
          ...finding,
          severity: "info",
          message: `Model ${name} isn't offered.`,
        }));
      }),
    ];
  }

  function keepLastGood(
    pkg: CompiledPackage | undefined,
    saved: CompiledPackage | undefined,
    level: AgentsLevel,
    folder: string,
    dependencyNames: ReadonlySet<string>,
    models: AgentModels = input.models,
  ) {
    const kept: string[] = [];
    const leftOut: string[] = [];
    const held: PackageDiagnostic[] = [];
    if (!pkg) return { effective: undefined, kept, leftOut, findings: held };
    if (isTextOnlyPackage(pkg, saved)) {
      const findings = findingsOf(pkg, dependencyNames, models).filter(
        (item) => item.code !== "flow.manifest-missing",
      );
      return {
        effective: undefined,
        kept,
        leftOut,
        findings: orderedFindings(findings),
        textFiles: Object.keys(pkg.files).filter((path) => path !== IMPORT_RECORD_PATH),
      };
    }

    let effective = pkg;
    const hold = (findings: PackageDiagnostic[]) => {
      const files = { ...effective.files };
      const problems = { ...effective.problems };
      for (const path of new Set(findings.map((finding) => finding.file))) {
        const slug = skillSlugOf(path);
        const owns = slug
          ? (file: string) => file.startsWith(`skills/${slug}/`)
          : (file: string) => file === path;
        for (const file of Object.keys(files)) if (owns(file)) delete files[file];
        for (const file of Object.keys(problems)) if (owns(file)) delete problems[file];
        if (
          saved &&
          Object.hasOwn(saved.files, path) &&
          !saved.findings.some((item) => item.file === path && isError(item))
        ) {
          for (const [file, text] of Object.entries(saved.files)) {
            if (owns(file)) files[file] = text;
          }
          kept.push(path);
        } else {
          leftOut.push(path);
          if (path === MANIFEST_PATH && folder === "") files[path] = defaultManifest(level);
        }
        if (slug) {
          const companions = new Set([...Object.keys(effective.files), ...Object.keys(files)]);
          for (const file of companions) {
            if (file === path || !owns(file) || files[file] === effective.files[file]) continue;
            (Object.hasOwn(files, file) ? kept : leftOut).push(file);
            held.push({
              file,
              severity: "error",
              code: "flow.skill-required",
              path: [],
              message: `Fix ${path} to save this skill's files.`,
            });
          }
        }
      }
      held.push(...findings);
      effective = levels.compile({ coordinate: pkg.coordinate, files, problems });
    };

    // Check siblings under the manifest that will actually run, not the rejected edit.
    const manifestErrors = (source: CompiledPackage) =>
      source.findings.filter((item) => item.file === MANIFEST_PATH && isError(item));
    const manifest = manifestErrors(effective);
    if (manifest.length) hold(manifest);
    if (manifestErrors(effective).length) {
      const dependent = [
        ...changesOf(saved?.files, pkg, level, folder).map(({ path }) => path.slice(folder.length)),
        ...Object.keys(pkg.problems),
      ]
        .filter((path) => path !== MANIFEST_PATH)
        .sort();
      return {
        effective: saved,
        kept,
        leftOut: [...leftOut, ...dependent],
        findings: orderedFindings([
          ...held,
          ...dependent.map(
            (file): PackageDiagnostic => ({
              file,
              severity: "error",
              code: "flow.manifest-required",
              path: [],
              message: "Save a valid mars.toml to save this file.",
            }),
          ),
        ]),
      };
    }

    let findings = findingsOf(effective, dependencyNames, models);
    const errors = findings.filter(isError);
    if (errors.length) {
      hold(errors);
      findings = findingsOf(effective, dependencyNames, models);
    }
    const rejected = new Set([...kept, ...leftOut]);
    return {
      effective,
      kept,
      leftOut,
      findings: orderedFindings([...held, ...findings.filter((item) => !rejected.has(item.file))]),
    };
  }

  async function statuses(
    all: LivePackageLevel[],
    saves: Saves,
    models: AgentModels = input.models,
  ) {
    const load = levels.baseline;
    const baselines = new Map<string, Record<string, string>>();
    const result: AgentPackageStatus[] = [];
    for (const current of all) {
      const { level, held: imports } = current;
      const here = packagesOf(current);
      const held = new Set<string>(imports.keys());
      const edges = new Map(
        [...imports].map(([name, item]) => [name, Object.keys(dependenciesOf(item.files))]),
      );
      const requiredBy = new Map<string, string[]>();
      for (const [name, item] of imports) {
        if (!chosenImport(item.record)) continue;
        for (const dep of reachableDependencies(name, (entry) => edges.get(entry) ?? [])) {
          const roots = requiredBy.get(dep) ?? [];
          roots.push(name);
          requiredBy.set(dep, roots);
        }
      }
      const folders = new Set([
        ...here.keys(),
        ...saves[level].flatMap((save) => (save.packageRevisionId ? [save.folder] : [])),
      ]);
      const rows = await Promise.all(
        [...folders].sort(byFolder).map(async (folder): Promise<AgentPackageStatus> => {
          const pkg = here.get(folder);
          const save = saves[level].find((item) => item.folder === folder);
          const saved = save?.packageRevisionId ? save : undefined;
          const liveRecord = pkg?.importRecord;
          const owner = liveRecord && imports.get(liveRecord.name);
          const owns = owner && folderOf(owner.folderName) === folder;
          const [savedPackage, baseline] = await Promise.all([
            savedPackageOf(saved),
            load(liveRecord?.taken.baseline),
          ]);
          if (baseline) baselines.set(`${level}:${folder}`, baseline);
          const textOnly = isTextOnlyPackage(pkg, savedPackage);
          const findings = findingsOf(pkg, held, models).filter(
            ({ file, code }) =>
              !current.unwritten?.has(`${folder}${file}`) &&
              (!textOnly || code !== "flow.manifest-missing"),
          );
          if (owner && !owns)
            findings.push({
              file: IMPORT_RECORD_PATH,
              code: "flow.import-duplicate",
              severity: "warning",
              path: [],
              message: `Another folder already holds the "${liveRecord?.name}" import.`,
            });
          const changes = textOnly ? [] : changesOf(savedPackage?.files, pkg, level, folder);
          const record = (pkg ?? savedPackage)?.importRecord;
          const unsaved = changes.length > 0 || findings.some(isError);
          const state = !pkg && saved ? "removed" : unsaved ? "unsaved" : "saved";
          return {
            level,
            folder,
            state,
            savedAt: saved ? saved.createdAt.toISOString() : null,
            saveId: save?.id ?? null,
            changes,
            findings: orderedFindings(findings),
            import: record
              ? {
                  title: record.name,
                  url: record.url ?? record.taken.url ?? null,
                  version: record.taken.version ?? null,
                  commit: record.taken.commit,
                  chosen: chosenImport(record),
                  ...(record.upload ? { uploadName: record.upload.name } : {}),
                  requiredBy: requiredBy.get(record.name) ?? [],
                  deleted: baseline
                    ? Object.keys(baseline)
                        .filter(
                          (path) =>
                            path !== IMPORT_RECORD_PATH &&
                            pkg &&
                            !Object.hasOwn(pkg.files, path) &&
                            !Object.hasOwn(pkg.problems ?? {}, path),
                        )
                        .sort()
                    : [],
                }
              : null,
          };
        }),
      );
      result.push(...rows);
    }
    return { packages: result, baselines };
  }

  const saver = {
    async settlePackages(
      userId: string,
      { projectId, packages, by = "writer" }: Parameters<PackageSaver["savePackages"]>[1],
    ): Promise<PackageSaveOutcome[]> {
      const targetLevels: readonly AgentsLevel[] =
        packages === "all" ? WRITER_LEVELS : [...new Set(packages.map(({ level }) => level))];
      const [all, saves, writerModels] = await Promise.all([
        levels.fromFiles(userId, projectId, targetLevels),
        levels.readSaves(userId, projectId),
        resolveModels(userId),
      ]);
      const targets =
        packages === "all"
          ? WRITER_LEVELS.flatMap((level) => {
              const folders = new Set([
                ...packagesOf(all.find((item) => item.level === level)).keys(),
                ...saves[level].map((save) => save.folder),
              ]);
              return [...folders]
                .sort(byFolder)
                .map((folder) => ({ level, folder, paths: undefined }));
            })
          : packages;

      const namesOf = (all: PackageLevel[]) =>
        new Map(winners(agentsOf(all)).map((entry) => [entry.slug, entry.value !== null]));

      const dependencyNames = new Map(
        all.map((level) => [level.level, new Set(level.held.keys())]),
      );
      const outcomes: PackageSaveOutcome[] = [];
      let savedLevels = await levels.fromSaves(saves);
      let before = namesOf(savedLevels);
      for (const { level, folder, paths } of targets) {
        const owner = levels.ownerOf(level, userId, projectId);
        if (!owner) continue;
        const current = all.find((item) => item.level === level);
        const pkg = packagesOf(current).get(folder);
        const { value: outcome, row } = await store.settleSave<PackageSaveOutcome | undefined>(
          owner,
          folder,
          async (latest) => {
            const saved = latest?.packageRevisionId ? latest : undefined;
            if (!pkg && !saved) return { value: undefined };
            const savedPackage = await savedPackageOf(saved);
            const whole = pkg ?? savedPackage;
            let candidate = pkg;
            if (whole && paths) {
              const files = { ...savedPackage?.files };
              const problems: Record<string, string> = {};
              for (const path of paths) {
                const local = path.slice(folder.length);
                if (pkg && Object.hasOwn(pkg.files, local)) files[local] = pkg.files[local];
                else delete files[local];
                if (pkg && Object.hasOwn(pkg.problems, local))
                  problems[local] = pkg.problems[local];
              }
              if (folder === "" && !Object.hasOwn(files, MANIFEST_PATH))
                files[MANIFEST_PATH] = defaultManifest(level);
              candidate = levels.compile({ coordinate: whole.coordinate, files, problems });
            }
            const { effective, kept, leftOut, findings, textFiles } = keepLastGood(
              candidate,
              savedPackage,
              level,
              folder,
              dependencyNames.get(level) ?? new Set(),
              writerModels,
            );
            const held = new Set([...kept, ...leftOut].map((path) => `${folder}${path}`));
            const changes = changesOf(savedPackage?.files, effective, level, folder).filter(
              ({ path }) => !held.has(path),
            );
            const base = {
              level,
              folder,
              changes,
              kept,
              leftOut,
              renamed: [] as string[],
              findings: shownFindings(findings),
            };
            if (changes.length === 0 && candidate) {
              return {
                value: {
                  ...base,
                  outcome: "unchanged" as const,
                  ...(textFiles ? { textFiles } : {}),
                },
              };
            }
            // The install must not be cached before this transaction commits.
            const revision = effective ? await store.installSource(effective) : undefined;
            return {
              value: {
                ...base,
                outcome: "saved" as const,
                beforePublication: latest?.packageRevisionId ?? null,
              },
              publish: {
                packageRevisionId: revision?.packageRevisionId ?? null,
                contentDigest: effective?.contentDigest ?? null,
                savedBy: by,
              },
            };
          },
        );
        if (!outcome) continue;
        if (!row) {
          outcomes.push(outcome);
          continue;
        }
        input.onSaved?.(userId, projectId, level);
        saves[level] = [...saves[level].filter((item) => item.folder !== folder), row];
        savedLevels = await levels.fromSaves(saves);
        const after = namesOf(savedLevels);
        outcomes.push({
          ...outcome,
          outcome: "saved",
          saveId: row.id,
          renamed: [...before].flatMap(([slug, usable]) => {
            const names = [...after.keys()].filter(
              (name) => name.startsWith(`${slug}__`) && !before.has(name),
            );
            return usable && after.get(slug) === false && names.length > 0
              ? [`${slug} is now ${names.join(", ")}`]
              : [];
          }),
        });
        before = after;
      }
      if (outcomes.length) {
        const catalog = nameCatalog(savedLevels);
        for (const outcome of outcomes) {
          const pkg = packagesOf(savedLevels.find((level) => level.level === outcome.level)).get(
            outcome.folder,
          );
          if (!pkg) continue;
          outcome.findings.push(...nameFindings(catalog, pkg));
        }
      }
      return outcomes;
    },

    async prepareRevert(
      userId: string,
      { projectId, level, folder, to, paths }: Omit<RevertPackageRequest, "commandId">,
    ) {
      const scope = { userId, projectId, level };
      const owner = levels.ownerOf(level, userId, projectId);
      const [live, saves] = await Promise.all([
        levelFiles.read(scope),
        owner && to === "saved" ? store.readSaved(owner) : [],
      ]);
      const split = splitLevel(level, live);
      const source =
        folder === ""
          ? split.root
          : split.imports.find(({ name }) => folderOf(name) === folder)?.source;
      const pkg = source ? levels.compile(source) : undefined;
      const saved = await savedPackageOf(saves.find((save) => save.folder === folder));
      const target =
        to === "saved" ? saved?.files : await levels.baseline(pkg?.importRecord?.taken.baseline);
      const selected = paths && new Set(paths);
      const inScope = ({ path }: AgentFileChange) =>
        (!selected || selected.has(path)) &&
        (to !== "upstream" || path !== folder + IMPORT_RECORD_PATH);
      const changes =
        (to === "upstream" && !target) || (to === "saved" && isTextOnlyPackage(pkg, saved))
          ? []
          : changesOf(target, pkg, level, folder).filter(inScope);
      const unreadable: RevertPackageResponse["reverted"] = Object.keys(pkg?.problems ?? {})
        .map(
          (file): AgentFileChange => ({
            path: folder + file,
            change: target && Object.hasOwn(target, file) ? "changed" : "added",
          }),
        )
        .filter(inScope)
        .map((change) => ({ ...change, outcome: "kept" }));
      const targetFiles = writtenFiles(target, level, folder);
      const edits = changes.map(({ path, change }) => ({
        path,
        change,
        base: Object.hasOwn(live.files, path) ? live.files[path] : undefined,
        target: change === "added" ? undefined : targetFiles[path.slice(folder.length)],
        documentId: live.documentIds?.get(path),
      }));
      const prepared = await levelFiles.prepareFiles({
        ...scope,
        files: Object.fromEntries(edits.map(({ path, ...edit }) => [path, edit])),
        keepFolders: true,
      });
      return async (): Promise<PackageAction<RevertPackageResponse>> => {
        const applied = await prepared.applyFiles();
        const reverted = edits.map(
          ({ path, change, target }): RevertPackageResponse["reverted"][number] => {
            const { outcome, text } = applied[path];
            return {
              path,
              change,
              outcome:
                outcome === "deleted" ||
                (text === target &&
                  (outcome === "merged" || outcome === "unchanged" || outcome === "created"))
                  ? "reverted"
                  : "kept",
            };
          },
        );
        const inverse = fileInverse(applied, true);
        if (inverse) input.onSaved?.(userId, projectId, level);
        return { response: { reverted: [...reverted, ...unreadable] }, inverse };
      };
    },

    async undoPackage(
      userId: string,
      scope: RevertScope,
      { publication, ...inverse }: PackageInverse,
    ) {
      const prepared = await levelFiles.prepareFiles({ userId, ...scope, ...inverse });
      const results = await prepared.applyFiles();
      let kept = Object.values(results).filter(
        ({ outcome, clashes }) => outcome === "skipped" || outcome === "kept" || clashes > 0,
      ).length;
      if (publication) {
        const owner = levels.ownerOf(scope.level, userId, scope.projectId);
        if (owner) {
          const { row } = await store.settleSave(owner, publication.folder, async (latest) => ({
            value: undefined,
            publish:
              latest?.id === publication.after
                ? { packageRevisionId: publication.before, savedBy: "writer" }
                : undefined,
          }));
          if (!row) kept++;
        }
      }
      input.onSaved?.(userId, scope.projectId, scope.level);
      return { kept };
    },
  };
  return {
    ...saver,
    async savePackage(
      userId: string,
      { projectId, path, by, ...ref }: Parameters<PackageSaver["savePackage"]>[1],
    ) {
      const [saved] = await saver.settlePackages(userId, {
        projectId,
        by,
        packages: [{ ...ref, paths: path ? [path] : undefined }],
      });
      if (!saved) return { response: { outcomes: [] } };
      const { beforePublication, textFiles: _, ...outcome } = saved;
      return {
        response: { outcomes: [outcome] },
        inverse: outcome.saveId
          ? {
              files: {},
              publication: {
                folder: ref.folder,
                before: beforePublication ?? null,
                after: outcome.saveId,
              },
            }
          : undefined,
      };
    },
    async savePackages(...args: Parameters<PackageSaver["savePackages"]>): Promise<SaveOutcome[]> {
      return (await saver.settlePackages(...args)).map(
        ({ textFiles: _textFiles, beforePublication: _before, ...outcome }) => outcome,
      );
    },
    keepLastGood,
    statuses,
  };
}

export type KeepLastGood = ReturnType<typeof createPackageSaver>["keepLastGood"];
