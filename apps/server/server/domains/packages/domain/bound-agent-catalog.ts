import {
  type AgentCatalog,
  type AgentCatalogItem,
  type AgentFileStatus,
  type AgentFiles,
  type AgentLevel,
  type AgentSelection,
  type AgentsLevel,
  DEFAULT_AGENT_SLUG,
  type ResolvedAgentConfiguration,
  type RetainedSkillReference,
  sameAgent,
  type ThreadAgent,
  type UpstreamFileResponse,
} from "@meridian/contracts/agents";
import {
  NO_OVERRIDES,
  type PromptBakeAgent,
  type Thread,
  type ThreadOverrides,
} from "@meridian/contracts/threads";
import type { ThreadAgentPreviewSetup } from "../../../shared/thread-agent-preview.js";
import type { AgentLevelFiles } from "../ports/agent-level-files.js";
import type {
  AgentRevision,
  AgentRevisionBinding,
  AgentRevisionStore,
  CatalogRevision,
} from "../ports/agent-revision-store.js";
import { bindAgentNames, runsDifferently } from "./agent-binding-names.js";
import { resolveAgentConfiguration } from "./agent-configuration.js";
import { canStartChat, listedForChat } from "./agent-invocation.js";
import {
  type AgentModels,
  chooseAgentModel,
  invocationEffort,
  modelSettings,
  pickerModelChoice,
  pickerModelDefaults,
} from "./agent-model.js";
import { resolveInvocationConfiguration } from "./apply-invocation-patch.js";
import type { Combined, Layered } from "./combine-agents.js";
import {
  type AgentSourceSnapshot,
  type CompiledAgent,
  type CompiledAgentDefinition,
  type CompiledPackage,
  isError,
} from "./compile-package.js";
import { agentRevisionId } from "./helpers.js";
import { createPackageImporter } from "./import/import-package.js";
import { fileAt } from "./import/plan-update.js";
import { createPackageUpdater } from "./import/update-package.js";
import { agentPath, GRAMMAR_VERSION, skillPath } from "./mars.js";
import {
  type AgentEntry,
  agentsOf,
  createPackageLevels,
  folderOf,
  type PackageLevel,
  type PackageLevels,
  type SkillEntry,
  skillsOf,
  winners,
} from "./package-levels.js";
import {
  nameCatalog,
  resolveAgentNames,
  resolveNode,
  resolveSkillName,
  skillReference,
} from "./resolve-agent-names.js";
import { createPackageSaver, type PackageSaver } from "./save-packages.js";
import { type SkillListing, skillListingFromMarkdown } from "./skill-listing.js";

export type {
  AgentCatalogItem as BoundAgentCatalogItem,
  AgentSelection,
  AgentsLevel,
} from "@meridian/contracts/agents";

type BoundThread = { id: string; parentThreadId: string | null; overrides?: ThreadOverrides };
type SavedLevels = Awaited<ReturnType<PackageLevels["saved"]>>;

export class AgentSelectionError extends Error {
  constructor(public readonly agentRef: string) {
    super(`Agent not found or unavailable: ${agentRef}`);
    this.name = "AgentSelectionError";
  }
}

export function boundAgentIdentity(binding: AgentRevisionBinding): PromptBakeAgent | null {
  const { revision, configuration } = binding;
  return revision
    ? {
        slug: configuration.catalogSlug ?? revision.slug,
        definitionRevisionId: revision.id,
        name: revision.definition.metadata.name ?? revision.slug,
      }
    : null;
}

export interface CatalogSkill extends SkillListing {
  level: AgentLevel;
}

export interface BoundAgentCatalog extends PackageSaver {
  list(userId: string, input: { projectId?: string }): Promise<AgentCatalog>;
  resolvePrimary(
    userId: string,
    selection: AgentSelection | undefined,
    projectId?: string,
    revision?: "selected",
  ): Promise<
    | { ok: true; revision: AgentRevision; configuration: ResolvedAgentConfiguration }
    | { ok: false; reason: "not-found" | "unavailable"; details: string[] }
  >;
  selectThreadAgent(
    thread: Thread,
    selection?: AgentSelection | null,
    actorId?: string,
  ): Promise<AgentRevisionBinding>;
  previewThreadAgent(
    thread: Thread,
    selection: AgentSelection | null | undefined,
    actorId: string,
  ): Promise<ThreadAgentPreviewSetup>;
  files(userId: string, input: { projectId?: string }): Promise<AgentFiles>;
  refreshBinding(
    userId: string,
    projectId: string | undefined,
    thread: BoundThread,
  ): Promise<AgentRevisionBinding | undefined>;
  followRemovedModel(
    userId: string,
    projectId: string | undefined,
    thread: BoundThread,
    bound: AgentRevisionBinding,
    options?: { persist: boolean },
  ): Promise<AgentRevisionBinding>;
  boundAgent(
    userId: string,
    projectId: string | undefined,
    thread: BoundThread,
  ): Promise<ThreadAgent | undefined>;
  savedFile(
    userId: string,
    input: { projectId?: string; level: AgentLevel; path: string },
  ): Promise<string | undefined>;
  upstreamFile(
    userId: string,
    input: { projectId?: string; level: AgentsLevel; path: string },
  ): Promise<UpstreamFileResponse>;
  userSkills(userId: string, input: { projectId?: string }): Promise<CatalogSkill[]>;
  resolveAgentSkills(
    userId: string,
    input: { projectId?: string; names: string[] },
  ): Promise<Map<string, RetainedSkillReference | string>>;
  resolveSkill(
    userId: string,
    input: { projectId?: string; slug: string },
  ): Promise<{ skill: CatalogSkill; reference: RetainedSkillReference } | undefined>;
  resolveSubagent(
    userId: string,
    input: { projectId?: string; slug: string },
  ): Promise<
    | { ok: true; revision: AgentRevision; names: ResolvedAgentConfiguration["agents"] }
    | { ok: false; reason: string }
  >;
}

export function createBoundAgentCatalog(
  input: AgentModels & {
    modelsForUser?: (userId: string) => Promise<AgentModels>;
    store: AgentRevisionStore;
    onSaved?: (userId: string, projectId: string | undefined, level: AgentsLevel) => void;
    levelFiles: AgentLevelFiles;
    builtins: AgentSourceSnapshot[];
  },
) {
  const { store } = input;
  const resolveModels = (userId: string) =>
    input.modelsForUser ? input.modelsForUser(userId) : Promise.resolve(input);
  const levels: PackageLevels = createPackageLevels(input);
  const { builtinPackages, install } = levels;
  const builtinShown = new Map(
    builtinPackages.flatMap(({ package: pkg }) =>
      pkg.agents.map((agent) => [
        agentRevisionId(pkg, agent.slug, GRAMMAR_VERSION),
        { package: pkg, slug: agent.slug },
      ]),
    ),
  );
  const rowOf = async (pkg: CompiledPackage, slug: string) =>
    (await install(pkg)).definitions.find((definition) => definition.slug === slug);

  const modelOf = (definition: CompiledAgentDefinition, models: AgentModels) =>
    chooseAgentModel(definition.metadata, models);

  const reasonsOf = (
    agent: Pick<CompiledAgent, "definition" | "diagnostics">,
    models: AgentModels,
    ownFile?: string,
    asPrimary = true,
  ): string[] => {
    const { definition } = agent;
    if (!definition) {
      return agent.diagnostics
        .filter(isError)
        .map((item) => (item.file === ownFile ? item.message : `${item.file}: ${item.message}`));
    }
    if (asPrimary && !canStartChat(definition.metadata)) {
      return ["You can't start a chat with this Agent."];
    }
    const model = modelOf(definition, models);
    if (!model) return ["No configured default model is available."];
    return models.modelUnavailable(model.model);
  };

  const itemOf = (
    entry: Combined<AgentEntry>,
    names: ReturnType<typeof nameCatalog>,
    models: AgentModels,
  ): AgentCatalogItem => {
    const found = entry.value?.agent;
    const id =
      entry.value && found
        ? agentRevisionId(entry.value.package, found.slug, GRAMMAR_VERSION)
        : undefined;
    const metadata = found?.definition?.metadata;
    const choice = found?.definition ? modelOf(found.definition, models) : undefined;
    return {
      selection: id ? { slug: entry.slug, definitionRevisionId: id } : null,
      slug: entry.slug,
      path: id && entry.value && found ? `${entry.value.folder}${agentPath(found.slug)}` : null,
      name: found?.name ?? entry.slug,
      description: found?.description ?? "",
      model: choice?.model ?? null,
      effort: metadata?.effort ?? null,
      modelDefaults: metadata && pickerModelDefaults(metadata, choice, models.offeredModels),
      nameWarnings: entry.value ? resolveNode(names, entry.value).warnings : [],
      primary: found?.definition ? listedForChat(found.definition.metadata) : true,
      level: entry.level,
      shadows: entry.shadows,
      unavailableReasons: found ? reasonsOf(found, models) : [entry.clash ?? "Unavailable"],
    };
  };

  const listingOf = (entry: Combined<SkillEntry>): CatalogSkill | null =>
    entry.value && !entry.value.diagnostics.some(isError)
      ? {
          ...skillListingFromMarkdown(
            entry.value.package.files[skillPath(entry.value.slug)],
            entry.value.slug,
          ),
          slug: entry.slug,
          level: entry.level,
        }
      : null;

  const { statuses, keepLastGood, settlePackages, ...saver } = createPackageSaver({
    store,
    levels,
    levelFiles: input.levelFiles,
    onSaved: input.onSaved,
    models: input,
    modelsForUser: input.modelsForUser,
  });

  const winnerIn = (saved: SavedLevels, slug: string) =>
    winners(agentsOf(saved)).find((entry) => entry.slug === slug)?.value;

  const primaryIn = async (
    saved: SavedLevels,
    userId: string,
    selection: AgentSelection | undefined,
    projectId: string | undefined,
    models: AgentModels,
    previous?: AgentRevisionBinding,
    exact?: "selected",
  ): ReturnType<BoundAgentCatalog["resolvePrimary"]> => {
    const slug = selection?.slug ?? DEFAULT_AGENT_SLUG;
    const current = winnerIn(saved, slug);
    const newest = current ? await rowOf(current.package, current.agent.slug) : undefined;
    const shown = async () => {
      if (!selection) return;
      const builtin = builtinShown.get(selection.definitionRevisionId);
      return builtin
        ? rowOf(builtin.package, builtin.slug)
        : store.readSavedRevision(userId, projectId, selection.definitionRevisionId);
    };
    const runs = (candidate: CatalogRevision | undefined) =>
      Boolean(candidate?.definition) &&
      reasonsOf(candidate as CatalogRevision, models).length === 0;
    let row = exact ? await shown() : newest;
    if (exact && row?.slug !== slug && newest?.id !== row?.id) {
      return { ok: false, reason: "not-found", details: [] };
    }
    if (selection && !exact && !runs(row)) {
      const fallback = await shown();
      row = runs(fallback) ? fallback : (row ?? fallback);
    }
    if (!row) return { ok: false, reason: "not-found", details: [] };
    const reasons = reasonsOf(row, models);
    if (!row.definition || reasons.length) {
      return { ok: false, reason: "unavailable", details: reasons };
    }
    const revision = availableRevision(row);
    if (!revision) return { ok: false, reason: "not-found", details: [] };
    const model = modelOf(revision.definition, models);
    if (!model)
      return {
        ok: false,
        reason: "unavailable",
        details: ["No configured default model is available."],
      };
    return {
      ok: true,
      revision,
      configuration: {
        ...resolveAgentConfiguration({
          revision,
          model: model.model,
          names: await namesIn(saved, revision, previous),
        }),
        ...modelSettings(revision.definition.metadata, model),
        catalogSlug: slug,
      },
    };
  };

  async function namesIn(
    saved: PackageLevel[],
    revision: AgentRevision,
    previous?: AgentRevisionBinding,
  ): Promise<ResolvedAgentConfiguration["agents"]> {
    const pkg = await levels.savedPackage(revision.packageRevisionId);
    if (!pkg) throw new Error(`Missing retained package for Agent ${revision.id}`);
    const { agents } = resolveAgentNames(nameCatalog(saved), {
      package: pkg,
      agent: { slug: revision.slug, definition: revision.definition },
    });
    return bindAgentNames(revision.id, agents, install, previous);
  }

  const skillIn = async (saved: SavedLevels, slug: string) => {
    const winner = winners(skillsOf(saved)).find((entry) => entry.slug === slug);
    const skill = winner && listingOf(winner);
    if (!winner?.value || !skill?.userInvocable) return undefined;
    const { packageRevisionId } = await install(winner.value.package);
    return {
      skill,
      reference: skillReference(packageRevisionId, { name: slug, skill: winner.value }),
    };
  };

  async function resolveSkillsIn(
    saved: SavedLevels,
    names: string[],
    retained?: ReadonlyMap<string, RetainedSkillReference>,
  ) {
    const catalog = nameCatalog(saved);
    const result = new Map<string, RetainedSkillReference | string>();
    await Promise.all(
      names.map(async (name) => {
        const { skill, clash } = resolveSkillName(catalog, name);
        if (skill) {
          const { packageRevisionId } = await install(skill.package);
          result.set(name, skillReference(packageRevisionId, { name, skill }));
        } else {
          result.set(
            name,
            retained?.get(name) ?? clash ?? `No usable skill "${name}" in this project's catalog.`,
          );
        }
      }),
    );
    return result;
  }

  const catalog: BoundAgentCatalog &
    ReturnType<typeof createPackageImporter> &
    ReturnType<typeof createPackageUpdater> = {
    ...saver,
    ...createPackageUpdater({ ...input, baseline: levels.baseline }),
    ...createPackageImporter({
      store,
      levelFiles: input.levelFiles,
      baseline: levels.baseline,
      settlePackages,
      onSaved: input.onSaved,
      preview: { levels, keepLastGood, resolveModels },
    }),

    async list(userId, { projectId }) {
      const [saved, models] = await Promise.all([
        levels.saved(userId, projectId),
        resolveModels(userId),
      ]);
      const names = nameCatalog(saved);
      const items = Array.from(names.agents.values(), (entry) => itemOf(entry, names, models));
      const key = (item: AgentCatalogItem) => item.name.normalize("NFC").toLowerCase();
      return {
        agents: items.sort((a, b) =>
          key(a) < key(b)
            ? -1
            : key(a) > key(b)
              ? 1
              : a.slug < b.slug
                ? -1
                : a.slug > b.slug
                  ? 1
                  : 0,
        ),
      };
    },

    async resolvePrimary(userId, selection, projectId, exact) {
      const [saved, models] = await Promise.all([
        levels.saved(userId, projectId),
        resolveModels(userId),
      ]);
      return primaryIn(saved, userId, selection, projectId, models, undefined, exact);
    },

    async selectThreadAgent(thread, selection, actorId = thread.userId) {
      const retained = await store.readThreadBinding(thread.id);
      if (!retained) throw new Error("Conversation has no retained Agent binding");
      if (!selection || sameAgent(selection, boundAgentIdentity(retained))) return retained;

      if (thread.kind !== "primary") throw new AgentSelectionError(selection.definitionRevisionId);
      const next = await catalog.resolvePrimary(actorId, selection, thread.projectId, "selected");
      if (!next.ok) throw new AgentSelectionError(selection.definitionRevisionId);
      return { ...retained, revision: next.revision, configuration: next.configuration };
    },

    async previewThreadAgent(thread, selection, actorId) {
      const selected = await catalog.selectThreadAgent(thread, selection, actorId);
      const binding = await catalog.followRemovedModel(
        thread.userId,
        thread.projectId,
        thread,
        selected,
        { persist: false },
      );
      const { model, effort } = binding.configuration;
      return { agent: boundAgentIdentity(binding), model, effort };
    },

    async files(userId, { projectId }) {
      const [live, saves, models] = await Promise.all([
        levels.fromFiles(userId, projectId),
        levels.readSaves(userId, projectId),
        resolveModels(userId),
      ]);
      const { packages, baselines } = await statuses(live, saves, models);
      const all: PackageLevel[] = [
        { level: "builtin", root: null, imports: builtinPackages },
        ...live,
      ];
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
      const changeOf = (level: AgentLevel, path: string): "added" | "changed" | null => {
        const change = changed.get(`${level}:${path}`);
        return change === "added" || change === "changed" ? change : null;
      };
      const upstreamOf = (
        level: AgentLevel,
        folder: string,
        file: string,
        files: Record<string, string>,
      ): AgentFileStatus["upstream"] => {
        const baseline = baselines.get(`${level}:${folder}`);
        if (!baseline || !Object.hasOwn(files, file)) return;
        const upstream = fileAt(baseline, file);
        return upstream === undefined ? "added" : upstream === files[file] ? "same" : "edited";
      };
      const currentNames = nameCatalog(all);
      const savedNames = nameCatalog(savedLevels);
      const agents = agentsOf(all).flatMap((entry) => {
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
            upstream: upstreamOf(entry.level, entry.value.folder, file, entry.value.package.files),
          },
        ];
      });
      const skills = skillsOf(all).flatMap((entry) => {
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
            upstream: upstreamOf(entry.level, entry.value.folder, file, entry.value.package.files),
          },
        ];
      });
      return { files: [...agents, ...skills], packages };
    },

    async savedFile(userId, { projectId, level, path }) {
      const folder = /^packages\/[^/]+\//.exec(path)?.[0] ?? "";
      const owner = level === "builtin" ? null : levels.ownerOf(level, userId, projectId);
      const save = owner && (await store.readSaved(owner)).find((row) => row.folder === folder);
      const pkg =
        level === "builtin"
          ? builtinPackages.find((item) => folderOf(item.name) === folder)?.package
          : save?.packageRevisionId
            ? await levels.savedPackage(save.packageRevisionId)
            : undefined;
      const file = path.slice(folder.length);
      return pkg && Object.hasOwn(pkg.files, file) ? pkg.files[file] : undefined;
    },

    async userSkills(userId, { projectId }) {
      return winners(skillsOf(await levels.saved(userId, projectId)))
        .map(listingOf)
        .filter((skill): skill is CatalogSkill => skill?.userInvocable === true);
    },

    async resolveAgentSkills(userId, { projectId, names }) {
      return resolveSkillsIn(await levels.saved(userId, projectId), names);
    },

    async resolveSkill(userId, { projectId, slug }) {
      return skillIn(await levels.saved(userId, projectId), slug);
    },

    async resolveSubagent(userId, { projectId, slug }) {
      const saved = await levels.saved(userId, projectId);
      const entry = winners(agentsOf(saved)).find((item) => item.slug === slug);
      const found = entry?.value;
      if (!found) {
        return { ok: false, reason: entry?.clash ?? `No saved Agent is named "${slug}".` };
      }
      if (!found.agent.definition) {
        const models = await resolveModels(userId);
        return {
          ok: false,
          reason: reasonsOf(found.agent, models, agentPath(found.agent.slug), false).join(" "),
        };
      }
      const row = await rowOf(found.package, found.agent.slug);
      const revision = row && availableRevision(row);
      if (!revision) return { ok: false, reason: `No saved Agent is named "${slug}".` };
      return { ok: true, revision, names: await namesIn(saved, revision) };
    },

    async boundAgent(userId, projectId, thread) {
      const bound = await store.readThreadBinding(thread.id);
      if (!bound?.revision) return undefined;
      const { revision } = bound;
      const [saved, models] = await Promise.all([
        levels.saved(userId, projectId),
        resolveModels(userId),
      ]);
      const refreshed = await refreshFrom(userId, projectId, thread, bound, models, saved);
      const retained = modelStillOffered(bound, models) ? bound : (refreshed ?? bound);
      const settings = effectiveConfiguration(thread, retained, models);
      const agent = retained.revision ?? revision;
      const metadata = agent.definition.metadata;
      const pkg = await levels.savedPackage(agent.packageRevisionId);
      const text = pkg?.files[agentPath(agent.slug)];
      if (!pkg || text === undefined) return undefined;
      return {
        selection: {
          slug: retained.configuration.catalogSlug ?? agent.slug,
          definitionRevisionId: agent.id,
        },
        name: agent.definition.metadata.name ?? agent.slug,
        description: agent.definition.metadata.description ?? "",
        text,
        stale: refreshed !== undefined && refreshed !== retained,
        model: settings.model,
        effort: settings.effort ?? null,
        overrides: thread.overrides ?? NO_OVERRIDES,
        defaultModel: retained.configuration.model,
        defaultEffort: metadata.effort ?? null,
        modelDefaults: pickerModelDefaults(metadata, retained.configuration, models.offeredModels),
        nameWarnings: resolveNode(nameCatalog(saved), {
          package: pkg,
          agent: {
            slug: agent.slug,
            definition: agent.definition,
          },
        }).warnings,
        unavailableReasons: models.modelUnavailable(settings.model),
      };
    },

    async followRemovedModel(userId, projectId, thread, bound, options) {
      const models = await resolveModels(userId);
      const retained = modelStillOffered(bound, models)
        ? bound
        : ((await refreshFrom(userId, projectId, thread, bound, models)) ?? bound);
      if (retained !== bound && options?.persist !== false) {
        await store.replaceThreadBinding(
          thread.id,
          retained.revision?.id ?? null,
          retained.configuration,
          retained.invokedSkills,
        );
      }
      return { ...retained, configuration: effectiveConfiguration(thread, retained, models) };
    },

    async refreshBinding(userId, projectId, thread) {
      const [bound, models] = await Promise.all([
        store.readThreadBinding(thread.id),
        resolveModels(userId),
      ]);
      if (!bound) return undefined;
      return refreshFrom(userId, projectId, thread, bound, models);
    },
  };
  function effectiveConfiguration(
    thread: BoundThread,
    binding: AgentRevisionBinding,
    models: AgentModels,
  ): ResolvedAgentConfiguration {
    const { revision, configuration, invocationOverlay } = binding;
    const metadata = revision?.definition.metadata ?? configuration;
    const override = thread.overrides?.model;
    const effort = thread.overrides?.effort;
    const changedModel =
      override != null &&
      override !== configuration.model &&
      models.modelUnavailable(override).length === 0;
    if (!changedModel && effort == null) return configuration;

    const choice = changedModel
      ? pickerModelChoice(
          metadata,
          models.offeredModels.find(({ id }) => id === override) ?? {
            id: override,
            displayName: override,
          },
        )
      : configuration;
    const { effort: _effort, modelName: _modelName, ...base } = configuration;
    return {
      ...base,
      ...modelSettings(
        changedModel ? metadata : { effort: configuration.effort },
        choice,
        effort ?? invocationEffort(invocationOverlay?.overrides?.effort),
      ),
    };
  }

  const modelStillOffered = (bound: AgentRevisionBinding, models: AgentModels) =>
    models.modelUnavailable(bound.configuration.model).length === 0;

  async function refreshFrom(
    userId: string,
    projectId: string | undefined,
    thread: BoundThread,
    bound: AgentRevisionBinding,
    models: AgentModels,
    saved?: SavedLevels,
  ): ReturnType<BoundAgentCatalog["refreshBinding"]> {
    const { revision } = bound;
    if (thread.parentThreadId !== null) {
      if (modelStillOffered(bound, models)) return undefined;
      return refreshChild(
        thread.parentThreadId,
        bound,
        models,
        saved ?? levels.saved(userId, projectId),
      );
    }
    if (!revision) return undefined;
    saved ??= await levels.saved(userId, projectId);
    const newest = await primaryIn(
      saved,
      userId,
      { slug: bound.configuration.catalogSlug ?? revision.slug, definitionRevisionId: revision.id },
      projectId,
      models,
      bound,
    );
    const next = newest.ok ? newest : await refreshPinned(saved, revision, bound, models);
    const moved = await runsDifferently(store, bound, next);
    const pins: Record<string, RetainedSkillReference> = {};
    for (const slug of Object.keys(bound.invokedSkills)) {
      const skill = await skillIn(saved, slug);
      if (skill && skill.reference.contentDigest !== bound.invokedSkills[slug]?.contentDigest) {
        pins[slug] = skill.reference;
      }
    }
    if (!moved && Object.keys(pins).length === 0) return undefined;
    return {
      revision: moved ? next.revision : revision,
      configuration: moved ? next.configuration : bound.configuration,
      invocationOverlay: bound.invocationOverlay,
      invokedSkills: { ...bound.invokedSkills, ...pins },
    };
  }
  async function refreshPinned(
    saved: SavedLevels,
    revision: AgentRevision,
    bound: AgentRevisionBinding,
    models: AgentModels,
  ) {
    const names = await namesIn(saved, revision, bound);
    const fallback = modelStillOffered(bound, models)
      ? undefined
      : modelOf(revision.definition, models);
    const { effort: _effort, modelName: _modelName, ...base } = bound.configuration;
    return {
      revision,
      configuration: {
        ...(fallback
          ? { ...base, ...modelSettings(revision.definition.metadata, fallback) }
          : bound.configuration),
        ...names[revision.id],
        agents: names,
      },
    };
  }

  async function refreshChild(
    parentThreadId: string,
    bound: AgentRevisionBinding,
    models: AgentModels,
    savedLevels: SavedLevels | Promise<SavedLevels>,
  ): Promise<AgentRevisionBinding | undefined> {
    const { revision } = bound;
    const [parent, saved] = await Promise.all([
      store.readThreadBinding(parentThreadId),
      savedLevels,
    ]);
    if (!parent) throw new Error(`Caller ${parentThreadId} has no retained Agent binding`);
    const caller = parent.configuration;
    let names = caller.agents;
    if (revision) {
      // Refresh the file's pins, not the lists replaced by the invocation patch.
      const previous = {
        ...bound,
        configuration: { ...bound.configuration, ...bound.configuration.agents[revision.id] },
      };
      names = { ...caller.agents, ...(await namesIn(saved, revision, previous)) };
    }
    const { load, available } = bound.configuration.skills;
    const retained = new Map(
      [...load, ...available].map((reference) => [reference.name, reference]),
    );
    const resolved = await resolveInvocationConfiguration({
      revision,
      names,
      caller,
      patch: bound.invocationOverlay?.overrides,
      previous: bound.configuration,
      models,
      resolveSkills: (requested) => resolveSkillsIn(saved, requested, retained),
    });
    if (!resolved || models.modelUnavailable(resolved.configuration.model).length > 0)
      return undefined;
    return { ...bound, configuration: resolved.configuration };
  }
  return catalog;
}

function availableRevision(row: CatalogRevision): AgentRevision | null {
  return row.definition
    ? {
        id: row.id,
        packageRevisionId: row.packageRevisionId,
        slug: row.slug,
        grammarVersion: row.grammarVersion,
        definition: row.definition,
      }
    : null;
}
