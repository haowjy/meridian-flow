import type {
  AgentCatalog,
  AgentCatalogItem,
  AgentFiles,
  AgentLevel,
  AgentSelection,
  AgentsLevel,
  ResolvedAgentConfiguration,
  RetainedSkillReference,
  ThreadAgent,
} from "@meridian/contracts/agents";
import { NO_OVERRIDES, type ThreadOverrides } from "@meridian/contracts/threads";
import type { AgentLevelFiles } from "../ports/agent-level-files.js";
import type {
  AgentRevision,
  AgentRevisionBinding,
  AgentRevisionStore,
  CatalogRevision,
} from "../ports/agent-revision-store.js";
import { bindAgentNames, runsDifferently } from "./agent-binding-names.js";
import { resolveAgentConfiguration } from "./agent-configuration.js";
import {
  type AgentModels,
  chooseAgentModel,
  invocationEffort,
  type ModelChoice,
  type ModelMetadata,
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

export interface CatalogSkill extends SkillListing {
  level: AgentLevel;
}

export interface BoundAgentCatalog extends PackageSaver {
  list(userId: string, input: { projectId?: string }): Promise<AgentCatalog>;
  resolvePrimary(
    userId: string,
    selection: AgentSelection,
    projectId?: string,
  ): Promise<
    | { ok: true; revision: AgentRevision; configuration: ResolvedAgentConfiguration }
    | { ok: false; reason: "not-found" | "unavailable"; details: string[] }
  >;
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
  userSkills(userId: string, input: { projectId?: string }): Promise<CatalogSkill[]>;
  resolveAgentSkills(
    userId: string,
    input: { projectId?: string; names: string[] },
  ): Promise<Map<string, RetainedSkillReference | string>>;
  resolveSkill(
    userId: string,
    input: { projectId?: string; slug: string },
  ): Promise<{ skill: CatalogSkill; reference: RetainedSkillReference } | undefined>;
}

export function createBoundAgentCatalog(
  input: AgentModels & {
    store: AgentRevisionStore;
    onSaved?: (userId: string, projectId: string | undefined, level: AgentsLevel) => void;
    levelFiles: AgentLevelFiles;
    builtins: AgentSourceSnapshot[];
  },
): BoundAgentCatalog {
  const { store } = input;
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

  const modelOf = (definition: CompiledAgentDefinition) =>
    chooseAgentModel(definition.metadata, input);

  const reasonsOf = (
    agent: Pick<CompiledAgent, "definition" | "diagnostics">,
    ownFile?: string,
    asPrimary = true,
  ): string[] => {
    const { definition } = agent;
    if (!definition) {
      return agent.diagnostics
        .filter(isError)
        .map((item) => (item.file === ownFile ? item.message : `${item.file}: ${item.message}`));
    }
    if (asPrimary && !isPrimary(definition)) {
      return ["This Agent is unavailable for primary conversations"];
    }
    const model = modelOf(definition);
    if (!model) return ["No configured default model is available."];
    return input.modelUnavailable(model.model);
  };

  const itemOf = (entry: Combined<AgentEntry>): AgentCatalogItem => {
    const found = entry.value?.agent;
    const id =
      entry.value && found
        ? agentRevisionId(entry.value.package, found.slug, GRAMMAR_VERSION)
        : undefined;
    const metadata = found?.definition?.metadata;
    const choice = found?.definition ? modelOf(found.definition) : undefined;
    return {
      selection: id ? { slug: entry.slug, definitionRevisionId: id } : null,
      slug: entry.slug,
      path: id && entry.value && found ? `${entry.value.folder}${agentPath(found.slug)}` : null,
      name: found?.name ?? entry.slug,
      description: found?.description ?? "",
      model: choice?.model ?? null,
      effort: metadata?.effort ?? null,
      modelDefaults: metadata && pickerModelDefaults(metadata, choice, input.offeredModels),
      primary: found?.definition ? isPrimary(found.definition) : true,
      level: entry.level,
      shadows: entry.shadows,
      unavailableReasons: found ? reasonsOf(found) : [entry.clash ?? "Unavailable"],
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

  const { statuses, ...saver } = createPackageSaver({
    store,
    levels,
    levelFiles: input.levelFiles,
    onSaved: input.onSaved,
    offeredModels: input.offeredModels,
  });

  const winnerIn = (saved: SavedLevels, slug: string) =>
    winners(agentsOf(saved)).find((entry) => entry.slug === slug)?.value;

  const primaryIn = async (
    saved: SavedLevels,
    userId: string,
    selection: AgentSelection,
    projectId: string | undefined,
    previous?: AgentRevisionBinding,
  ): ReturnType<BoundAgentCatalog["resolvePrimary"]> => {
    const current = winnerIn(saved, selection.slug);
    const newest = current ? await rowOf(current.package, current.agent.slug) : undefined;
    const builtin = builtinShown.get(selection.definitionRevisionId);
    const shown = async () =>
      builtin
        ? rowOf(builtin.package, builtin.slug)
        : store.readSavedRevision(userId, projectId, selection.definitionRevisionId);
    const runs = (candidate: CatalogRevision | undefined) =>
      Boolean(candidate?.definition) && reasonsOf(candidate as CatalogRevision).length === 0;
    let row = newest;
    if (!runs(row)) {
      const fallback = await shown();
      row = runs(fallback) ? fallback : (row ?? fallback);
    }
    if (!row) return { ok: false, reason: "not-found", details: [] };
    const reasons = reasonsOf(row);
    if (!row.definition || reasons.length) {
      return { ok: false, reason: "unavailable", details: reasons };
    }
    const revision = availableRevision(row);
    if (!revision) return { ok: false, reason: "not-found", details: [] };
    const model = modelOf(revision.definition);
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
        catalogSlug: selection.slug,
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

  const catalog: BoundAgentCatalog = {
    ...saver,

    async list(userId, { projectId }) {
      const items = winners(agentsOf(await levels.saved(userId, projectId))).map(itemOf);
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

    async resolvePrimary(userId, selection, projectId) {
      return primaryIn(await levels.saved(userId, projectId), userId, selection, projectId);
    },

    async files(userId, { projectId }) {
      const [all, saves] = await Promise.all([
        levels.fromFiles(userId, projectId),
        levels.readSaves(userId, projectId),
      ]);
      const packages = await statuses(all, saves);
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
      const currentNames = nameCatalog(all);
      const savedNames = nameCatalog(savedLevels);
      const agents = agentsOf(all).flatMap((entry) => {
        if (!entry.value) return [];
        const file = agentPath(entry.value.agent.slug);
        const path = `${entry.value.folder}${file}`;
        const saved = savedAgents.get(`${entry.level}:${path}`);
        const savedAgent = saved?.value?.agent;
        const runtimeOf = (agent: CompiledAgent | undefined) =>
          agent?.definition ? reasonsOf(agent, file, false) : null;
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
            savedVersionInUse: savedAgent ? reasonsOf(savedAgent, file, false).length === 0 : false,
            pickable: entry.value.agent.definition ? isPrimary(entry.value.agent.definition) : true,
            shadows: saved?.shadows ?? [],
            hiddenBy: saved?.hiddenBy ?? null,
            change: changeOf(entry.level, path),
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
            savedVersionInUse: saved?.value ? !saved.value.diagnostics.some(isError) : false,
            pickable: listingOf(entry)?.userInvocable ?? true,
            shadows: saved?.shadows ?? [],
            hiddenBy: saved?.hiddenBy ?? null,
            change: changeOf(entry.level, path),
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

    async boundAgent(userId, projectId, thread) {
      const bound = await store.readThreadBinding(thread.id);
      if (!bound?.revision) return undefined;
      const { revision } = bound;
      const saved = await levels.saved(userId, projectId);
      const refreshed = await refreshFrom(userId, projectId, thread, bound, saved);
      const { retained, settings, choice, metadata } = await effectiveBinding(
        userId,
        projectId,
        thread,
        bound,
        { saved, refreshed },
      );
      const agent = retained.revision ?? revision;
      const source = await store.readSource(agent.packageRevisionId);
      const text = source?.files[agentPath(agent.slug)];
      if (text === undefined) return undefined;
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
        defaultModel: choice.model,
        defaultEffort: metadata.effort ?? null,
        modelDefaults: pickerModelDefaults(metadata, choice, input.offeredModels),
        unavailableReasons: input.modelUnavailable(settings.model),
      };
    },

    async followRemovedModel(userId, projectId, thread, bound) {
      const { retained, settings } = await effectiveBinding(userId, projectId, thread, bound);
      if (retained !== bound) {
        await store.replaceThreadBinding(
          thread.id,
          retained.revision?.id ?? null,
          retained.configuration,
          retained.invokedSkills,
        );
      }
      return { ...retained, configuration: settings };
    },

    async refreshBinding(userId, projectId, thread) {
      const bound = await store.readThreadBinding(thread.id);
      if (!bound) return undefined;
      return refreshFrom(userId, projectId, thread, bound);
    },
  };
  async function effectiveBinding(
    userId: string,
    projectId: string | undefined,
    thread: BoundThread,
    bound: AgentRevisionBinding,
    known?: { saved: SavedLevels; refreshed: Awaited<ReturnType<typeof refreshFrom>> },
  ) {
    const removed = !modelStillOffered(bound);
    // A Save can add the first entry or shadow the Agent at another level.
    const needsSaves = bound.revision && thread.parentThreadId === null;
    const saved = known?.saved ?? (needsSaves ? await levels.saved(userId, projectId) : undefined);
    const retained =
      (removed &&
        (known ? known.refreshed : await refreshFrom(userId, projectId, thread, bound, saved))) ||
      bound;
    const { revision, configuration, invocationOverlay } = retained;
    const meta: ModelMetadata = revision?.definition.metadata ?? configuration;
    const winner =
      saved && revision && thread.parentThreadId === null
        ? winnerIn(saved, configuration.catalogSlug ?? revision.slug)?.agent
        : undefined;
    const invocation = invocationOverlay?.overrides;
    const metadata = {
      ...meta,
      models:
        winner?.definition && !reasonsOf(winner).length
          ? winner.definition.metadata.models
          : meta.models,
    };
    const choice = { model: configuration.model, modelName: configuration.modelName };
    const override = thread.overrides?.model;
    const selected =
      override != null && override !== choice.model && input.modelUnavailable(override).length === 0
        ? pickerModelChoice(
            metadata,
            input.offeredModels.find(({ id }) => id === override) ?? {
              id: override,
              displayName: override,
            },
          )
        : choice;
    const { effort: _effort, modelName: _modelName, ...base } = configuration;
    return {
      retained,
      metadata,
      choice,
      settings: {
        ...base,
        ...modelSettings(
          metadata,
          selected,
          thread.overrides?.effort ?? invocationEffort(invocation?.effort),
        ),
      },
    };
  }
  const modelStillOffered = (bound: AgentRevisionBinding) =>
    input.modelUnavailable(bound.configuration.model).length === 0;

  async function refreshFrom(
    userId: string,
    projectId: string | undefined,
    thread: BoundThread,
    bound: AgentRevisionBinding,
    saved?: SavedLevels,
  ): ReturnType<BoundAgentCatalog["refreshBinding"]> {
    const { revision } = bound;
    if (thread.parentThreadId !== null) {
      if (modelStillOffered(bound)) return undefined;
      return refreshChild(userId, projectId, thread.parentThreadId, bound);
    }
    if (!revision) return undefined;
    saved ??= await levels.saved(userId, projectId);
    const newest = await primaryIn(
      saved,
      userId,
      { slug: bound.configuration.catalogSlug ?? revision.slug, definitionRevisionId: revision.id },
      projectId,
      bound,
    );
    const pinned: ModelChoice = {
      model: bound.configuration.model,
      modelName: bound.configuration.modelName,
    };
    const next = newest.ok
      ? newest
      : {
          revision,
          configuration: {
            ...resolveAgentConfiguration({
              revision,
              names: await namesIn(saved, revision, bound),
              model: pinned.model,
            }),
            ...modelSettings(
              revision.definition.metadata,
              modelStillOffered(bound) ? pinned : (modelOf(revision.definition) ?? pinned),
            ),
            catalogSlug: bound.configuration.catalogSlug,
          },
        };
    const named = next.configuration.modelName;
    const holds = named !== undefined && named === pinned.modelName && modelStillOffered(bound);
    const { effort: _effort, ...configurationWithoutEffort } = next.configuration;
    const configuration = holds
      ? {
          ...configurationWithoutEffort,
          ...modelSettings(next.revision.definition.metadata, pinned),
        }
      : next.configuration;
    const moved = await runsDifferently(store, bound, { ...next, configuration });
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
      configuration: moved ? configuration : bound.configuration,
      invocationOverlay: bound.invocationOverlay,
      invokedSkills: { ...bound.invokedSkills, ...pins },
    };
  }
  async function refreshChild(
    userId: string,
    projectId: string | undefined,
    parentThreadId: string,
    bound: AgentRevisionBinding,
  ): Promise<AgentRevisionBinding | undefined> {
    const { revision } = bound;
    const [parent, saved] = await Promise.all([
      store.readThreadBinding(parentThreadId),
      levels.saved(userId, projectId),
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
      models: input,
      resolveSkills: (requested) => resolveSkillsIn(saved, requested, retained),
    });
    if (!resolved || input.modelUnavailable(resolved.configuration.model).length > 0)
      return undefined;
    return { ...bound, configuration: resolved.configuration };
  }
  return catalog;
}

export function isPrimary(definition: CompiledAgentDefinition): boolean {
  return definition.metadata.mode === "primary" && definition.metadata["user-invocable"] !== false;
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
