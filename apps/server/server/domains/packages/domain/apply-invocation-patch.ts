import type {
  InvocationPatch,
  ResolvedAgentConfiguration,
  ResolvedAgentNames,
  RetainedSkillReference,
} from "@meridian/contracts/agents";
import type { AgentRevision } from "../ports/agent-revision-store.js";
import { limitChildConfiguration, resolveAgentConfiguration } from "./agent-configuration.js";
import {
  type AgentModels,
  chooseAgentModel,
  invocationEffort,
  modelSettings,
} from "./agent-model.js";
import { projectSpawnDenials } from "./tool-rules.js";

export async function resolveInvocationConfiguration(input: {
  revision: AgentRevision | null;
  names: ResolvedAgentConfiguration["agents"];
  caller: ResolvedAgentConfiguration;
  patch?: InvocationPatch;
  previous?: ResolvedAgentConfiguration;
  models: Pick<AgentModels, "modelFor" | "modelUnavailable">;
  resolveSkills(names: string[]): Promise<Map<string, RetainedSkillReference | string>>;
}): Promise<{ configuration: ResolvedAgentConfiguration; warnings: string[] } | undefined> {
  const { caller, models, patch, revision, names } = input;
  const metadata = revision?.definition.metadata ?? caller;
  const inherited = revision ? undefined : { model: caller.model, modelName: caller.modelName };
  const choice = chooseAgentModel(metadata, models, patch?.model, inherited);
  if (!choice) return undefined;
  const baseline = revision
    ? resolveAgentConfiguration({ revision, names, model: choice.model })
    : caller;
  const { effort: _effort, modelName: _modelName, ...base } = baseline;
  const configuration = {
    ...base,
    ...modelSettings(metadata, choice, invocationEffort(patch?.effort)),
  };
  const warnings = patch
    ? await applyInvocationPatch({
        configuration,
        patch,
        caller,
        resolveSkills: input.resolveSkills,
      })
    : [];
  const limits = input.previous ? [caller, input.previous] : [caller];
  limitChildConfiguration(
    configuration,
    baseline,
    projectSpawnDenials(patch, baseline.skills),
    ...limits,
  );
  return { configuration, warnings };
}

async function applyInvocationPatch(input: {
  configuration: ResolvedAgentConfiguration;
  patch: Omit<InvocationPatch, "model" | "effort">;
  caller: ResolvedAgentConfiguration;
  resolveSkills(names: string[]): Promise<Map<string, RetainedSkillReference | string>>;
}): Promise<string[]> {
  const { configuration, patch, caller } = input;
  const warnings: string[] = [];
  if (patch.subagents !== undefined) {
    const roster = new Map(caller.namedTargets.map((target) => [target.name, target]));
    const child = new Map(configuration.namedTargets.map((target) => [target.name, target]));
    configuration.namedTargets = patch.subagents.flatMap((name) => {
      const target = roster.get(name);
      if (target) return [child.get(name) ?? target];
      warnings.push(`Subagent "${name}" was left out: not in the caller's roster.`);
      return [];
    });
  }

  if (patch.skills !== undefined) {
    const requested = new Set([...(patch.skills.load ?? []), ...(patch.skills.available ?? [])]);
    const pinned = pinnedSkills(caller, requested);
    const missing = [...requested].filter((name) => !pinned.has(name));
    const current = missing.length ? await input.resolveSkills(missing) : undefined;
    for (const name of missing) {
      const match = current?.get(name);
      if (match && typeof match !== "string") pinned.set(name, match);
      else warnings.push(`Skill "${name}" was left out. ${match ?? "No usable match."}`);
    }
    const select = (names: string[] | undefined, fallback: RetainedSkillReference[]) =>
      names === undefined
        ? fallback
        : names.flatMap((name) => {
            const reference = pinned.get(name);
            return reference ? [reference] : [];
          });
    configuration.skills = {
      load: select(patch.skills.load, configuration.skills.load),
      available: select(patch.skills.available, configuration.skills.available),
    };
  }
  return warnings;
}

function pinnedSkills(caller: ResolvedAgentConfiguration, names: Set<string>) {
  const pinned = new Map<string, RetainedSkillReference>();
  const visited = new Set<string>();
  const queue: ResolvedAgentNames[] = [caller];
  for (const node of queue) {
    if (pinned.size === names.size) break;
    for (const reference of [...node.skills.load, ...node.skills.available]) {
      if (names.has(reference.name) && !pinned.has(reference.name))
        pinned.set(reference.name, reference);
    }
    for (const target of node.namedTargets) {
      if (visited.has(target.definitionRevisionId)) continue;
      visited.add(target.definitionRevisionId);
      queue.push(caller.agents[target.definitionRevisionId]);
    }
  }
  return pinned;
}
