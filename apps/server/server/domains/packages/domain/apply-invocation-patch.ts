import type {
  InvocationPatch,
  ResolvedAgentConfiguration,
  ResolvedAgentNames,
  RetainedSkillReference,
} from "@meridian/contracts/agents";
import type { AgentRevision } from "../ports/agent-revision-store.js";
import {
  limitChildConfiguration,
  narrowBashPolicy,
  resolveAgentConfiguration,
} from "./agent-configuration.js";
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
}): Promise<Awaited<ReturnType<typeof applyInvocationPatch>> | undefined> {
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
  const result = patch
    ? await applyInvocationPatch({
        baseline: configuration,
        patch,
        caller,
        resolveSkills: input.resolveSkills,
      })
    : { configuration, warnings: [] };
  const limits = input.previous ? [caller, input.previous] : [caller];
  limitChildConfiguration(result.configuration, baseline, ...limits);
  return result;
}

export async function applyInvocationPatch(input: {
  baseline: ResolvedAgentConfiguration;
  patch: Omit<InvocationPatch, "model" | "effort">;
  caller: ResolvedAgentConfiguration;
  resolveSkills(names: string[]): Promise<Map<string, RetainedSkillReference | string>>;
}): Promise<{ configuration: ResolvedAgentConfiguration; warnings: string[] }> {
  const { baseline, patch, caller } = input;
  const warnings: string[] = [];
  const configuration = { ...baseline };
  const {
    tools: denied,
    bashDeny,
    skillDeny,
    skillProfileOnly,
  } = projectSpawnDenials(patch["disallowed-tools"] ?? []);
  if (patch.permission === "read") denied.push("write");
  if (denied.length) {
    configuration["disallowed-tools"] = [
      ...new Set([...(baseline["disallowed-tools"] ?? []), ...denied]),
    ];
  }

  narrowBashPolicy(configuration, bashDeny);

  if (patch.subagents !== undefined) {
    const roster = new Map(caller.namedTargets.map((target) => [target.name, target]));
    const child = new Map(baseline.namedTargets.map((target) => [target.name, target]));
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
      load: select(patch.skills.load, baseline.skills.load),
      available: select(patch.skills.available, baseline.skills.available),
    };
  }
  if (skillProfileOnly) configuration["skill-profile-only"] = true;
  if (skillDeny.length) {
    configuration["skill-deny"] = [...(baseline["skill-deny"] ?? []), ...skillDeny];
  }
  return { configuration, warnings };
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
