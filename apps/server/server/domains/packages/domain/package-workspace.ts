import {
  type AgentFileStatus,
  type AgentFiles,
  type AgentsLevel,
  agentPackageOf,
} from "@meridian/contracts/agents";
import type { AgentLevelFiles, PackageFolderTrash } from "../ports/agent-level-files.js";
import type { AgentRevisionStore } from "../ports/agent-revision-store.js";
import { listingOf, reasonsOf } from "./agent-availability.js";
import { listedForChat } from "./agent-invocation.js";
import type { AgentModels } from "./agent-model.js";
import type { Layered } from "./combine-agents.js";
import type { CompiledAgent } from "./compile-package.js";
import { createPackageImporter } from "./import/import-package.js";
import { fileAt } from "./import/plan-update.js";
import { createVersionAction } from "./import/run-version-action.js";
import { createPackageUpdater } from "./import/update-package.js";
import { agentPath, skillPath } from "./mars.js";
import type { PackageAction, PackageInverse } from "./package-inverse.js";
import {
  type AgentEntry,
  agentsOf,
  type PackageLevels,
  type SkillEntry,
  skillsOf,
} from "./package-levels.js";
import { nameCatalog, resolveNode } from "./resolve-agent-names.js";
import { createPackageSaver } from "./save-packages.js";

export type PackageWorkspace = ReturnType<typeof createPackageWorkspace>;

export function createPackageWorkspace(input: {
  store: AgentRevisionStore;
  levelFiles: AgentLevelFiles & PackageFolderTrash;
  levels: PackageLevels;
  models: AgentModels;
  modelsForUser: (userId: string) => Promise<AgentModels>;
}) {
  const { store, levelFiles, levels, modelsForUser: resolveModels } = input;
  const { statuses, keepLastGood, settlePackages, ...saver } = createPackageSaver(input);
  const versionActions = {
    levelFiles,
    baseline: levels.baseline,
    runVersionAction: createVersionAction({
      store,
      levelFiles,
      baseline: levels.baseline,
      settlePackages,
    }),
  };
  return {
    savePackage: saver.savePackage,
    prepareRevert: saver.prepareRevert,

    async deletePackage(
      userId: string,
      scope: { level: AgentsLevel; projectId?: string; folder: string },
    ): Promise<PackageAction<{ deleted: boolean; removed: string[] }>> {
      const deleted = await levelFiles.deleteFolder({ ...scope, userId });
      return {
        response: { deleted: deleted !== undefined, removed: deleted?.removed ?? [] },
        inverse: deleted ? { deleteId: deleted.deleteId } : undefined,
      };
    },

    async undoPackage(
      userId: string,
      scope: { level: AgentsLevel; projectId?: string },
      inverse: PackageInverse,
    ) {
      if (!("deleteId" in inverse)) return saver.undoPackage(userId, scope, inverse);
      return (await levelFiles.restoreFolder({ ...scope, userId, deleteId: inverse.deleteId }))
        ? { changed: 1, kept: 0 }
        : { changed: 0, kept: 0 };
    },

    ...createPackageUpdater(versionActions),
    ...createPackageImporter({
      ...versionActions,
      preview: { levels, keepLastGood, resolveModels },
    }),
    async files(userId: string, { projectId }: { projectId?: string }): Promise<AgentFiles> {
      const [live, saves, models] = await Promise.all([
        levels.fromFiles(userId, projectId),
        levels.readSaves(userId, projectId),
        resolveModels(userId),
      ]);
      const { packages, baselines } = await statuses(live, saves, models);

      const savedLevels = await levels.fromSaves(saves);
      const savedAgents = new Map<string, Layered<AgentEntry>>(
        agentsOf(savedLevels).flatMap((entry) =>
          entry.value
            ? [
                [
                  `${entry.level}:${entry.value.folder}${agentPath(entry.value.agent.slug)}`,
                  entry,
                ] as const,
              ]
            : [],
        ),
      );
      const savedSkills = new Map<string, Layered<SkillEntry>>(
        skillsOf(savedLevels).flatMap((entry) =>
          entry.value
            ? [
                [
                  `${entry.level}:${entry.value.folder}${skillPath(entry.value.slug)}`,
                  entry,
                ] as const,
              ]
            : [],
        ),
      );
      const changed = new Map<string, string>(
        packages.flatMap((item) =>
          item.changes.map((change): [string, string] => [
            `${item.level}:${change.path}`,
            change.change,
          ]),
        ),
      );
      const changeOf = (level: AgentsLevel, path: string): "added" | "changed" | null => {
        const change = changed.get(`${level}:${path}`);
        return change === "added" || change === "changed" ? change : null;
      };
      const upstreamOf = (
        level: AgentsLevel,
        folder: string,
        file: string,
        files: Record<string, string>,
        savedFiles: Record<string, string> | undefined,
      ): AgentFileStatus["upstream"] => {
        const baseline = baselines.get(`${level}:${folder}`);
        if (!baseline || !Object.hasOwn(files, file)) return;
        const upstream = fileAt(baseline, file);
        if (upstream === undefined) return "added";
        if (upstream === files[file]) return "same";
        return savedFiles && Object.hasOwn(savedFiles, file) && savedFiles[file] !== upstream
          ? "edited"
          : "same";
      };
      const currentNames = nameCatalog(live);
      const savedNames = nameCatalog(savedLevels);
      const agents = agentsOf(live).flatMap((entry) => {
        if (!entry.value) return [];
        const file = agentPath(entry.value.agent.slug);
        const path = `${entry.value.folder}${file}`;
        const saved = savedAgents.get(`${entry.level}:${path}`);
        const savedAgent = saved?.value?.agent;
        const runtimeOf = (agent: CompiledAgent | undefined) =>
          agent?.definition ? reasonsOf(agent, models, file, false) : null;
        return [
          {
            kind: "agent" as const,
            slug: entry.slug,
            level: entry.level,
            path,
            unavailableReasons: runtimeOf(entry.value.agent) ?? runtimeOf(savedAgent) ?? [],
            nameWarnings: resolveNode(currentNames, entry.value).warnings,
            savedNameWarnings: saved?.value ? resolveNode(savedNames, saved.value).warnings : [],
            saved: saved !== undefined,
            pickable: entry.value.agent.definition
              ? listedForChat(entry.value.agent.definition.metadata)
              : true,
            shadows: saved?.shadows ?? [],
            hiddenBy: saved?.hiddenBy ?? null,
            change: changeOf(entry.level, path),
            upstream: upstreamOf(
              entry.level,
              entry.value.folder,
              file,
              entry.value.package.files,
              saved?.value?.package.files,
            ),
          },
        ];
      });
      const skills = skillsOf(live).flatMap((entry) => {
        if (!entry.value) return [];
        const file = skillPath(entry.value.slug);
        const path = `${entry.value.folder}${file}`;
        const saved = savedSkills.get(`${entry.level}:${path}`);
        return [
          {
            kind: "skill" as const,
            slug: entry.slug,
            level: entry.level,
            path,
            unavailableReasons: [],
            nameWarnings: [],
            savedNameWarnings: [],
            saved: saved !== undefined,
            pickable: listingOf(entry)?.userInvocable ?? true,
            shadows: saved?.shadows ?? [],
            hiddenBy: saved?.hiddenBy ?? null,
            change: changeOf(entry.level, path),
            upstream: upstreamOf(
              entry.level,
              entry.value.folder,
              file,
              entry.value.package.files,
              saved?.value?.package.files,
            ),
          },
        ];
      });
      return { files: [...agents, ...skills], packages };
    },

    async savedFile(
      userId: string,
      { projectId, level, path }: { projectId?: string; level: AgentsLevel; path: string },
    ) {
      const { folder, file } = agentPackageOf(path) ?? { folder: "", file: path };
      const owner = levels.ownerOf(level, userId, projectId);
      const save = owner && (await store.readSaved(owner)).find((row) => row.folder === folder);
      const pkg = save?.packageRevisionId
        ? await levels.savedPackage(save.packageRevisionId)
        : undefined;
      return pkg && Object.hasOwn(pkg.files, file) ? pkg.files[file] : undefined;
    },
  };
}
