import {
  type AgentCatalog,
  type AgentCatalogItem,
  type AgentSelection,
  type AgentsLevel,
  type ResolvedAgentConfiguration,
  type RetainedSkillReference,
  sameAgent,
  type ThreadAgent,
} from "@meridian/contracts/agents";
import {
  NO_OVERRIDES,
  type PromptBakeAgent,
  type Thread,
  type ThreadOverrides,
} from "@meridian/contracts/threads";
import type { ThreadAgentPreviewSetup } from "../../../shared/thread-agent-preview.js";
import type {
  AgentRevision,
  AgentRevisionBinding,
  AgentRevisionStore,
  CatalogRevision,
} from "../ports/agent-revision-store.js";
import { listingOf, reasonsOf } from "./agent-availability.js";
import { bindAgentNames, runsDifferently } from "./agent-binding-names.js";
import { resolveAgentConfiguration } from "./agent-configuration.js";
import { listedForChat } from "./agent-invocation.js";
import {
  type AgentModels,
  chooseAgentModel,
  invocationEffort,
  modelSettings,
  pickerModelChoice,
  pickerModelDefaults,
} from "./agent-model.js";
import { resolveInvocationConfiguration } from "./apply-invocation-patch.js";
import type { Combined } from "./combine-agents.js";
import type { CompiledAgentDefinition, CompiledPackage } from "./compile-package.js";
import { agentRevisionId } from "./helpers.js";
import { agentPath, GRAMMAR_VERSION } from "./mars.js";
import {
  type AgentEntry,
  agentsOf,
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
import type { SkillListing } from "./skill-listing.js";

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
  level: AgentsLevel;
}

type PrimaryResolution<R extends AgentRevision | null> =
  | { ok: true; revision: R; configuration: ResolvedAgentConfiguration }
  | { ok: false; reason: "not-found" | "unavailable"; details: string[] };

export interface BoundAgentCatalog {
  list(userId: string, input: { projectId?: string }): Promise<AgentCatalog>;
  resolvePrimary(
    userId: string,
    selection: AgentSelection | null | undefined,
    projectId?: string,
    revision?: "selected",
  ): Promise<PrimaryResolution<AgentRevision | null>>;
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
  userSkills(userId: string, input: { projectId?: string }): Promise<CatalogSkill[]>;
  modelSkills(
    userId: string,
    input: { projectId?: string },
  ): Promise<{ skill: CatalogSkill; reference: RetainedSkillReference }[]>;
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
    levels: Pick<PackageLevels, "saved" | "install" | "savedPackage">;
  },
) {
  const { store, levels } = input;
  const resolveModels = (userId: string) =>
    input.modelsForUser ? input.modelsForUser(userId) : Promise.resolve(input);
  const { install } = levels;
  const rowOf = async (pkg: CompiledPackage, slug: string) =>
    (await install(pkg)).definitions.find((definition) => definition.slug === slug);

  const modelOf = (definition: CompiledAgentDefinition, models: AgentModels) =>
    chooseAgentModel(definition.metadata, models);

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

  const winnerIn = (saved: SavedLevels, slug: string) =>
    winners(agentsOf(saved)).find((entry) => entry.slug === slug)?.value;

  const primaryIn = async (
    saved: SavedLevels,
    userId: string,
    selection: AgentSelection,
    projectId: string | undefined,
    models: AgentModels,
    previous?: AgentRevisionBinding,
    exact?: "selected",
  ): Promise<PrimaryResolution<AgentRevision>> => {
    const { slug, definitionRevisionId } = selection;
    const current = winnerIn(saved, slug);
    const newest = current ? await rowOf(current.package, current.agent.slug) : undefined;
    const shown = () => store.readSavedRevision(userId, projectId, definitionRevisionId);
    const runs = (candidate: CatalogRevision | undefined) =>
      Boolean(candidate?.definition) &&
      reasonsOf(candidate as CatalogRevision, models).length === 0;
    let row = exact ? await shown() : newest;
    if (exact && row?.slug !== slug && newest?.id !== row?.id) {
      return { ok: false, reason: "not-found", details: [] };
    }
    if (!exact && !runs(row)) {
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

  const pinnedSkill = async (winner: Combined<SkillEntry>) => {
    const skill = listingOf(winner);
    if (!winner.value || !skill) return undefined;
    const { packageRevisionId } = await install(winner.value.package);
    return {
      skill,
      reference: skillReference(packageRevisionId, { name: winner.slug, skill: winner.value }),
    };
  };

  const skillIn = async (saved: SavedLevels, slug: string) => {
    const winner = winners(skillsOf(saved)).find((entry) => entry.slug === slug);
    const found = winner && (await pinnedSkill(winner));
    return found?.skill.userInvocable ? found : undefined;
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
      if (!selection) {
        const model = (await resolveModels(userId)).modelFor();
        return model
          ? {
              ok: true,
              revision: null,
              configuration: {
                model,
                permission: "edit",
                skills: { load: [], available: [] },
                namedTargets: [],
                agents: {},
              },
            }
          : {
              ok: false,
              reason: "unavailable",
              details: ["No configured default model is available."],
            };
      }
      const [saved, models] = await Promise.all([
        levels.saved(userId, projectId),
        resolveModels(userId),
      ]);
      return primaryIn(saved, userId, selection, projectId, models, undefined, exact);
    },

    async selectThreadAgent(thread, selection, actorId = thread.userId) {
      const retained = await store.readThreadBinding(thread.id);
      if (!retained) throw new Error("Conversation has no retained Agent binding");
      if (selection === undefined || sameAgent(selection, boundAgentIdentity(retained)))
        return retained;

      if (thread.kind !== "primary")
        throw new AgentSelectionError(selection?.definitionRevisionId ?? "No Agent");
      const next = await catalog.resolvePrimary(actorId, selection, thread.projectId, "selected");
      if (!next.ok) throw new AgentSelectionError(selection?.definitionRevisionId ?? "No Agent");
      return {
        revision: next.revision,
        configuration: next.configuration,
        invocationOverlay: null,
        invokedSkills: {},
      };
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

    async userSkills(userId, { projectId }) {
      return winners(skillsOf(await levels.saved(userId, projectId)))
        .map(listingOf)
        .filter((skill): skill is CatalogSkill => skill?.userInvocable === true);
    },

    async modelSkills(userId, { projectId }) {
      const found = await Promise.all(
        winners(skillsOf(await levels.saved(userId, projectId)))
          .filter((winner) => listingOf(winner)?.modelInvocable)
          .map(pinnedSkill),
      );
      return found.filter((skill) => skill !== undefined);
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
    if (!revision) {
      const model = models.modelFor();
      return model && model !== bound.configuration.model
        ? { ...bound, configuration: { ...bound.configuration, model } }
        : undefined;
    }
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
