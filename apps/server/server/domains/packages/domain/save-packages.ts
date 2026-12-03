import {
  type AgentFileChange,
  type AgentPackageStatus,
  type AgentsLevel,
  type SaveOutcome,
  shownFindings,
  type UndoSaveResponse,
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
import { readPackageImport } from "./import/import-record.js";
import { dependenciesOf, reachableDependencies } from "./import/level-imports.js";
import { defaultManifest } from "./level-packages.js";
import { agentPath, MANIFEST_PATH, skillSlugOf } from "./mars.js";
import {
  agentsOf,
  folderOf,
  type LivePackageLevel,
  type PackageLevel,
  type PackageLevels,
  skillsOf,
  winners,
} from "./package-levels.js";
import { nameCatalog, resolveNode } from "./resolve-agent-names.js";

export interface PackageSaver {
  savePackages(
    userId: string,
    input: {
      by?: "writer" | "ai";
      projectId?: string;
      packages: "all" | Array<{ level: AgentsLevel; folder: string }>;
    },
  ): Promise<SaveOutcome[]>;
  undoSave(
    userId: string,
    input: { projectId?: string; level: AgentsLevel; saveId: string },
  ): Promise<UndoSaveResponse>;
}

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

export function createPackageSaver(input: {
  store: AgentRevisionStore;
  levels: PackageLevels;
  levelFiles: AgentLevelFiles;
  models: AgentModels;
  onSaved?: (userId: string, projectId: string | undefined, level: AgentsLevel) => void;
}) {
  const { store, levels, levelFiles, models } = input;
  type Saves = Awaited<ReturnType<PackageLevels["readSaves"]>>;

  const savedPackageOf = async (save: PackageSave | null | undefined) =>
    save?.packageRevisionId ? levels.savedPackage(save.packageRevisionId) : undefined;
  const savedFiles = async (save: PackageSave | null | undefined) =>
    (await savedPackageOf(save))?.files;

  function findingsOf(
    pkg: CompiledPackage | undefined,
    held: ReadonlySet<string>,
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
  ) {
    const kept: string[] = [];
    const leftOut: string[] = [];
    const held: PackageDiagnostic[] = [];
    if (!pkg) return { effective: undefined, kept, leftOut, findings: held };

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

    let findings = findingsOf(effective, dependencyNames);
    const errors = findings.filter(isError);
    if (errors.length) {
      hold(errors);
      findings = findingsOf(effective, dependencyNames);
    }
    const rejected = new Set([...kept, ...leftOut]);
    return {
      effective,
      kept,
      leftOut,
      findings: orderedFindings([...held, ...findings.filter((item) => !rejected.has(item.file))]),
    };
  }

  async function statuses(all: LivePackageLevel[], saves: Saves): Promise<AgentPackageStatus[]> {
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
        if (!item.record?.url) continue;
        for (const dep of reachableDependencies(name, (entry) => edges.get(entry) ?? [])) {
          const roots = requiredBy.get(dep) ?? [];
          roots.push(name);
          requiredBy.set(dep, roots);
        }
      }
      const folders = new Set([...here.keys(), ...saves[level].map((save) => save.folder)]);
      for (const folder of [...folders].sort(byFolder)) {
        const pkg = here.get(folder);
        const save = saves[level].find((item) => item.folder === folder);
        const saved = save?.packageRevisionId ? save : undefined;
        const savedPackage = await savedPackageOf(saved);
        const findings = orderedFindings(findingsOf(pkg, held));
        const changes = changesOf(savedPackage?.files, pkg, level, folder);
        const files = (pkg ?? savedPackage)?.files;
        const read = files && readPackageImport(files);
        const record = read && "record" in read ? read.record : undefined;
        const unsaved = changes.length > 0 || findings.some(isError);
        const state = !pkg && saved ? "removed" : unsaved ? "unsaved" : "saved";
        result.push({
          level,
          folder,
          state,
          savedAt: saved ? saved.createdAt.toISOString() : null,
          saveId: save?.id ?? null,
          undoneSaveIds: save?.undoneSaveIds ?? [],
          undoable:
            save?.hasPrevious && !save.undoneSaveId
              ? { saveId: save.id, at: save.createdAt.toISOString(), by: save.savedBy }
              : null,
          changes,
          findings,
          editDigest: pkg?.contentDigest ?? null,
          import: record
            ? {
                title: record.name,
                url: record.url ?? record.taken.url ?? null,
                version: record.taken.version ?? null,
                commit: record.taken.commit,
                chosen: Boolean(record.url),
                requiredBy: requiredBy.get(record.name) ?? [],
              }
            : null,
        });
      }
    }
    return result;
  }

  const nameFindings = (catalog: ReturnType<typeof nameCatalog>, pkg: CompiledPackage) =>
    pkg.agents.flatMap((agent) => resolveNode(catalog, { package: pkg, agent }).warnings);

  async function previewImport(
    userId: string,
    input: {
      projectId?: string;
      name: string;
      files: Record<string, string>;
      items: { kind: "agent" | "skill"; name: string }[];
      held: ReadonlySet<string>;
      dependencies: Array<{ name: string; files: Record<string, string> }>;
    },
  ) {
    const level = input.projectId ? "project" : "user";
    const [builtin, user, project] = await levels.saved(userId, input.projectId);
    const target = level === "project" ? project : user;
    const existing = target.imports.find(({ package: pkg }) => {
      const read = readPackageImport(pkg.files);
      return read && "record" in read && read.record.name === input.name;
    });
    const folder = folderOf(existing?.name ?? input.name);
    const pkg = levels.compile({
      coordinate: `${level}/${folder.slice(0, -1)}`,
      files: input.files,
    });
    const { effective, findings } = keepLastGood(pkg, existing?.package, level, folder, input.held);
    const others = [builtin, user, project].map((entry) =>
      entry === target
        ? { ...entry, imports: entry.imports.filter((item) => item !== existing) }
        : entry,
    );
    const names = {
      agent: new Set(
        agentsOf(others).flatMap(({ value, contenders }) =>
          (value ? [value] : (contenders ?? []))
            .filter(({ agent }) => agent.definition)
            .map(({ agent }) => agent.slug),
        ),
      ),
      skill: new Set(
        skillsOf(others).flatMap(({ value, contenders }) =>
          (value ? [value] : (contenders ?? []))
            .filter(({ diagnostics }) => !diagnostics.some(isError))
            .map(({ slug }) => slug),
        ),
      ),
    };
    const taken = input.items
      .filter(({ kind, name }) => names[kind].has(name))
      .map(({ kind, name }) => ({ kind, name }));
    if (effective) {
      const after = others.map((entry) =>
        entry.level === level
          ? {
              ...entry,
              imports: [
                ...entry.imports.filter(
                  (item) =>
                    !input.dependencies.some(({ name }) => {
                      const imported = readPackageImport(item.package.files);
                      return imported && "record" in imported && imported.record.name === name;
                    }),
                ),
                ...input.dependencies.map(({ name, files }) => ({
                  name,
                  package: levels.compile({
                    coordinate: `${level}/${folderOf(name).slice(0, -1)}`,
                    files,
                  }),
                })),
                { name: existing?.name ?? input.name, package: effective },
              ],
            }
          : entry,
      );
      findings.push(...nameFindings(nameCatalog(after), effective));
    }
    return { taken, findings: shownFindings(findings) };
  }

  const saver: PackageSaver = {
    async savePackages(userId, { projectId, packages, by = "writer" }) {
      const [all, saves] = await Promise.all([
        levels.fromFiles(userId, projectId),
        levels.readSaves(userId, projectId),
      ]);
      const targets =
        packages === "all"
          ? WRITER_LEVELS.flatMap((level) => {
              const folders = new Set([
                ...packagesOf(all.find((item) => item.level === level)).keys(),
                ...saves[level].map((save) => save.folder),
              ]);
              return [...folders].sort(byFolder).map((folder) => ({ level, folder }));
            })
          : packages;

      const namesOf = (all: PackageLevel[]) =>
        new Map(winners(agentsOf(all)).map((entry) => [entry.slug, entry.value !== null]));

      const dependencyNames = new Map(
        all.map((level) => [level.level, new Set(level.held.keys())]),
      );
      const outcomes: SaveOutcome[] = [];
      let savedLevels = await levels.fromSaves(saves);
      let before = namesOf(savedLevels);
      for (const { level, folder } of targets) {
        const owner = levels.ownerOf(level, userId, projectId);
        if (!owner) continue;
        const current = all.find((item) => item.level === level);
        const pkg = packagesOf(current).get(folder);
        const { value: outcome, row } = await store.settleSave<SaveOutcome | undefined>(
          owner,
          folder,
          async (latest) => {
            const saved = latest?.packageRevisionId ? latest : undefined;
            if (!pkg && !saved) return { value: undefined };
            const savedPackage = await savedPackageOf(saved);
            const { effective, kept, leftOut, findings } = keepLastGood(
              pkg,
              savedPackage,
              level,
              folder,
              dependencyNames.get(level) ?? new Set(),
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
            if (changes.length === 0 && pkg) {
              return { value: { ...base, outcome: "unchanged" as const } };
            }
            const revision = effective
              ? await store.installSource({
                  coordinate: effective.coordinate,
                  files: effective.files,
                })
              : undefined;
            return {
              value: { ...base, outcome: "saved" as const },
              publish: { packageRevisionId: revision?.packageRevisionId ?? null, savedBy: by },
            };
          },
        );
        if (!outcome) continue;
        if (!row) {
          outcomes.push(outcome);
          continue;
        }
        input.onSaved?.(userId, projectId, level);
        const undone = saves[level].find((item) => item.folder === folder)?.undoneSaveIds ?? [];
        saves[level] = [
          ...saves[level].filter((item) => item.folder !== folder),
          { ...row, undoneSaveIds: undone },
        ];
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

    async undoSave(userId, { projectId, level, saveId }) {
      const owner = levels.ownerOf(level, userId, projectId);
      const result =
        owner &&
        (await store.undoSave(owner, saveId, async (undone, target) => {
          const folder = undone.folder;
          const was = writtenFiles(await savedFiles(undone), level, folder);
          const to = writtenFiles(await savedFiles(target), level, folder);
          const files = Object.fromEntries(
            Object.keys(was)
              .filter((path) => Object.hasOwn(to, path) && was[path] !== to[path])
              .map((path) => [`${folder}${path}`, { base: was[path], target: to[path] }]),
          );
          if (Object.keys(files).length > 0) {
            const prepared = await levelFiles.prepareFiles({
              level,
              userId,
              projectId,
              files,
            });
            await prepared.applyFiles();
          }
        }));
      if (result?.undone) input.onSaved?.(userId, projectId, level);
      return {
        undone: Boolean(result?.undone),
        reason: result?.undone ? null : (result?.reason ?? "not-found"),
      };
    },
  };
  return { ...saver, previewImport, statuses };
}
