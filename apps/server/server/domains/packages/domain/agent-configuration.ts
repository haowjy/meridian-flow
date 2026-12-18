import {
  permissionForTools,
  projectToolPolicy,
  type ResolvedAgentConfiguration,
  type ResolvedAgentNames,
  type RetainedSkillReference,
  toolsBeyond,
} from "@meridian/contracts/agents";
import type { AgentRevision } from "../ports/agent-revision-store.js";
import { matchToolPattern } from "./mars.js";
import type { ToolLimit, ToolMetadata } from "./tool-rules.js";

export function resolveAgentConfiguration(input: {
  revision: AgentRevision;
  names: ResolvedAgentConfiguration["agents"];
  model: string;
}): ResolvedAgentConfiguration {
  const { revision, names, model } = input;
  const meta = revision.definition.metadata;
  const { skills, namedTargets } = names[revision.id];
  return {
    skills,
    namedTargets,
    agents: names,
    model,
    ...(meta.tools !== undefined ? { tools: meta.tools } : {}),
    ...(meta["disallowed-tools"] !== undefined
      ? { "disallowed-tools": meta["disallowed-tools"] }
      : {}),
    ...(meta["bash-policy"] ? { "bash-policy": meta["bash-policy"] } : {}),
    ...(meta["skill-profile-only"] ? { "skill-profile-only": true } : {}),
    ...(meta["skill-deny"] ? { "skill-deny": meta["skill-deny"] } : {}),
    permission: permissionForTools(meta),
  };
}

export function limitChildConfiguration(
  configuration: ResolvedAgentConfiguration,
  baseline: ResolvedAgentConfiguration,
  spawn: ToolLimit,
  ...inherited: ToolLimit[]
): void {
  const explicit = spawn["disallowed-tools"];
  const patchedTools = explicit
    ? [...new Set([...(configuration["disallowed-tools"] ?? []), ...explicit])]
    : configuration["disallowed-tools"];
  // Spawn names explicit denials; inherited policies only remove tools the child would still have.
  const patched = { ...configuration, "disallowed-tools": patchedTools };
  const denied = new Set(inherited.flatMap((limit) => toolsBeyond(limit, patched)));
  if (explicit || denied.size) {
    configuration["disallowed-tools"] = [...(patchedTools ?? []), ...denied];
  }
  const limits = [spawn, ...inherited];
  const bashDenies = limits.flatMap((limit) => limit["bash-policy"]?.deny ?? []);
  if (!projectToolPolicy(configuration, "subagent").has("bash")) {
    delete configuration["bash-policy"];
  } else if (bashDenies.length) {
    configuration["bash-policy"] = {
      deny: [...new Set([...(configuration["bash-policy"]?.deny ?? []), ...bashDenies])],
    };
  }
  const skillDenies = [
    ...(configuration["skill-deny"] ?? []),
    ...limits.flatMap((limit) => limit["skill-deny"] ?? []),
  ];
  if (skillDenies.length) configuration["skill-deny"] = [...new Set(skillDenies)];
  const profileLimits = [
    ...(configuration["skill-profile-only"] ? [baseline.skills] : []),
    ...limits.filter((limit) => limit["skill-profile-only"]).map((limit) => limit.skills),
  ];
  if (profileLimits.length) configuration["skill-profile-only"] = true;
  configuration.skills = skillsForPolicy(configuration.skills, configuration, ...profileLimits);
  configuration.permission = permissionForTools(configuration);
}

export function skillsForPolicy(
  skills: ResolvedAgentConfiguration["skills"],
  policy: ToolMetadata,
  ...profileLimits: ResolvedAgentNames["skills"][]
): ResolvedAgentConfiguration["skills"] {
  const names = profileLimits.map(
    ({ load, available }) => new Set([...load, ...available].map(({ name }) => name)),
  );
  const filter = (references: RetainedSkillReference[]) =>
    policy["skill-deny"]?.length || names.length
      ? references.filter(
          ({ name }) => names.every((limit) => limit.has(name)) && !skillDenied(policy, name),
        )
      : references;
  return {
    load: filter(skills.load),
    available: projectToolPolicy(policy, "subagent").has("skill") ? filter(skills.available) : [],
  };
}

export function skillDenied(policy: Pick<ToolMetadata, "skill-deny">, name: string): boolean {
  return (policy["skill-deny"] ?? []).some((pattern) => matchToolPattern("skill", pattern, name));
}
