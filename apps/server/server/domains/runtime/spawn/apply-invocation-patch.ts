import type {
  InvocationPatch,
  ResolvedAgentConfiguration,
  ResolvedAgentNames,
  RetainedSkillReference,
} from "@meridian/contracts/agents";
import { effortLevels } from "@meridian-flow/mars-schema";
import { projectSpawnDenials } from "../../packages/index.js";

const efforts = new Set<string>(effortLevels());

export async function applyInvocationPatch(input: {
  baseline: ResolvedAgentConfiguration;
  patch: InvocationPatch;
  caller: ResolvedAgentConfiguration;
  resolveSkills(names: string[]): Promise<Map<string, RetainedSkillReference | string>>;
}): Promise<{ configuration: ResolvedAgentConfiguration; warnings: string[] }> {
  const { baseline, patch, caller } = input;
  const warnings: string[] = [];
  const configuration = { ...baseline };
  if (patch.model !== undefined) configuration.model = patch.model;
  if (patch.effort !== undefined && efforts.has(patch.effort)) configuration.effort = patch.effort;
  if (patch.permission !== undefined) configuration.permission = patch.permission;
  const denied = projectSpawnDenials(patch["disallowed-tools"] ?? []);
  if (denied.length) {
    configuration["disallowed-tools"] = [
      ...new Set([...(baseline["disallowed-tools"] ?? []), ...denied]),
    ];
  }

  if (patch.subagents !== undefined) {
    const roster = new Map(caller.namedTargets.map((target) => [target.name, target]));
    const allowed = new Map(
      baseline.namedTargets.map((target) => [target.name, target.definitionRevisionId]),
    );
    configuration.namedTargets = patch.subagents.flatMap((name) => {
      const target = roster.get(name);
      if (target && target.definitionRevisionId === allowed.get(name)) return [target];
      warnings.push(
        target
          ? `Subagent "${name}" was left out: not in the child's roster.`
          : `Subagent "${name}" was left out: not in the caller's roster.`,
      );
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
